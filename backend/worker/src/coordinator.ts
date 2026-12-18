import { DurableObject } from "cloudflare:workers";
import { AccountPoolManager, QuarantineReason } from "./account-pool";
import { CacheManager } from "./cache";
import { getMarketState } from "./market-calendar";
import {
  ProviderAuthError,
  ProviderForbiddenError,
  ProviderQuotaExhaustedError,
  ProviderRateLimitedError,
  ProviderServerError,
  ProviderValidationError,
  TickerLayerProvider,
} from "./provider";
import {
  Env,
  HawklyxHistoryResponse,
  HawklyxPriceResponse,
  HealthStatusResponse,
  HistoricalDataPoint,
  HistorySummary,
  MarketStateInfo,
  OperatorFetchOnceResult,
  QuotaDiagnosticsResponse,
  ValidatedObservation,
} from "./types";

// Exposed through the authenticated operator diagnostic and safe structured
// telemetry when Cloudflare reports an unavailable source revision.
export const DIAGNOSTIC_BUILD_ID = "tickerlayer-5m-20261218-01";

export class HawklyxCoordinator extends DurableObject<Env> {
  private accountPool!: AccountPoolManager;
  private cacheManager: CacheManager;
  private provider: TickerLayerProvider;
  private inFlightFetchPromise: Promise<{ body: HawklyxPriceResponse; status: number }> | null = null;
  private operatorFetchInFlight = false;
  private initialized: Promise<void> | null = null;
  private nowProvider: (() => number) | null = null;

  constructor(ctx: DurableObjectState, env: Env, config: { now?: () => number } = {}) {
    super(ctx, env);
    this.nowProvider = config.now || null;

    const freshnessMin = parseInt(env.DEFAULT_UPSTREAM_INTERVAL_MINUTES || "5", 10);
    const cooldownSec = parseInt(env.MANUAL_REFRESH_COOLDOWN_SECONDS || "180", 10);
    this.cacheManager = new CacheManager({
      freshnessIntervalMinutes: freshnessMin,
      cooldownSeconds: cooldownSec,
    });

    const sanityMin = parseFloat(env.PRICE_SANITY_MIN || "10");
    const sanityMax = parseFloat(env.PRICE_SANITY_MAX || "250");
    const parsedSkew = parseInt(env.PRICE_CLOCK_SKEW_MS || "60000", 10);
    const maxFutureSkewMs = Number.isSafeInteger(parsedSkew) && parsedSkew >= 0 && parsedSkew <= 5 * 60_000
      ? parsedSkew
      : 60_000;
    this.provider = new TickerLayerProvider({
      sanityMinPrice: sanityMin,
      sanityMaxPrice: sanityMax,
      timeoutMs: 8000,
      maxFutureSkewMs,
    });

    // Initialization can reset quota state and perform maintenance. Keep it
    // lazy so the operator diagnostic RPC can inspect a cold DO without writes.
  }

  private ensureInitialized(): Promise<void> {
    if (!this.initialized) {
      // initStorage is synchronous (SQLite only), and this assignment occurs
      // before yielding, so concurrent RPCs share one initialization promise.
      this.initialized = Promise.resolve().then(() => {
        this.accountPool = new AccountPoolManager(this.env);
        this.accountPool.setNowProvider(() => new Date(this.getNow()));
        this.initStorage();
      });
    }
    return this.initialized;
  }

  public setNowProvider(fn: (() => number) | null): void {
    this.nowProvider = fn;
  }

  public getNow(): number {
    return this.nowProvider ? this.nowProvider() : Date.now();
  }

  private initStorage(): void {
    if (!this.ctx?.storage?.sql) {
      return;
    }
    const sql = this.ctx.storage.sql;
    sql.exec(`
      CREATE TABLE IF NOT EXISTS system_state (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      )
    `);
    sql.exec(`
      CREATE TABLE IF NOT EXISTS account_usage (
        slot INTEGER PRIMARY KEY,
        used_today INTEGER NOT NULL,
        last_used_at INTEGER,
        quarantined_until INTEGER,
        quarantine_reason TEXT
      )
    `);
    sql.exec(`
      CREATE TABLE IF NOT EXISTS observations (
        key TEXT PRIMARY KEY,
        data TEXT NOT NULL,
        updated_at INTEGER NOT NULL
      )
    `);
    sql.exec(`
      CREATE TABLE IF NOT EXISTS operator_fetch_attempts (
        operation_id TEXT PRIMARY KEY,
        slot INTEGER NOT NULL,
        status TEXT NOT NULL,
        provider_outcome TEXT NOT NULL,
        provider_contacted INTEGER,
        observation_timestamp TEXT,
        created_at INTEGER NOT NULL
      )
    `);
    sql.exec(`
      CREATE TABLE IF NOT EXISTS price_observations (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        instrument TEXT NOT NULL,
        bucket_hour_utc TEXT NOT NULL,
        price REAL NOT NULL,
        currency TEXT NOT NULL,
        unit TEXT NOT NULL,
        as_of TEXT NOT NULL,
        fetched_at TEXT NOT NULL,
        source TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        UNIQUE(instrument, bucket_hour_utc)
      )
    `);
    sql.exec(`
      CREATE INDEX IF NOT EXISTS idx_price_obs_range 
      ON price_observations (instrument, bucket_hour_utc ASC)
    `);
    sql.exec(`
      CREATE TABLE IF NOT EXISTS price_daily_rollups (
        instrument TEXT NOT NULL,
        trading_date_utc TEXT NOT NULL,
        open REAL NOT NULL,
        high REAL NOT NULL,
        low REAL NOT NULL,
        close REAL NOT NULL,
        first_as_of TEXT NOT NULL,
        last_as_of TEXT NOT NULL,
        sample_count INTEGER NOT NULL,
        is_complete INTEGER NOT NULL DEFAULT 1,
        updated_at INTEGER NOT NULL,
        PRIMARY KEY(instrument, trading_date_utc)
      )
    `);
    sql.exec(`
      CREATE INDEX IF NOT EXISTS idx_price_rollups_date 
      ON price_daily_rollups (instrument, trading_date_utc ASC)
    `);

    this.loadPersistedState();
  }

  private loadPersistedState(): void {
    if (!this.ctx?.storage?.sql) return;
    const sql = this.ctx.storage.sql;

    // 1. Read system_state
    const systemRows = sql.exec<{ key: string; value: string }>(
      "SELECT key, value FROM system_state"
    ).toArray();
    const systemMap = new Map<string, string>();
    for (const row of systemRows) {
      systemMap.set(row.key, row.value);
    }

    const lastResetDay = systemMap.get("last_reset_day") || "";
    const lastResetHour = systemMap.get("hourly_reset_key");
    const lastResetMonth = systemMap.get("monthly_reset_key");
    const parseUsageMap = (raw: string | undefined): Record<string, number> | undefined => {
      if (!raw) return undefined;
      try {
        const parsed = JSON.parse(raw) as unknown;
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return undefined;
        return parsed as Record<string, number>;
      } catch {
        return undefined;
      }
    };
    const hourlyUsageBySlot = parseUsageMap(systemMap.get("hourly_usage_json"));
    const monthlyUsageBySlot = parseUsageMap(systemMap.get("monthly_usage_json"));
    const parsedTotalUsedThisMonth = Number(systemMap.get("monthly_total_used") || 0);
    const totalUsedThisMonth = Number.isSafeInteger(parsedTotalUsedThisMonth) && parsedTotalUsedThisMonth >= 0
      ? parsedTotalUsedThisMonth
      : 0;
    const automaticUsedToday = systemMap.get("automatic_used_today")
      ? parseInt(systemMap.get("automatic_used_today")!, 10)
      : 0;
    const manualUsedToday = systemMap.get("manual_used_today")
      ? parseInt(systemMap.get("manual_used_today")!, 10)
      : 0;
    const parsedProviderCooldown = Number(systemMap.get("provider_rate_limited_until") || 0);
    const providerRateLimitedUntil = Number.isSafeInteger(parsedProviderCooldown) && parsedProviderCooldown > 0 &&
      parsedProviderCooldown <= this.getNow() + 40 * 24 * 60 * 60 * 1000
      ? parsedProviderCooldown
      : 0;
    const lastSuccessfulFetchMs = systemMap.get("last_successful_fetch_ms")
      ? parseInt(systemMap.get("last_successful_fetch_ms")!, 10)
      : null;
    const lastUpstreamAttemptMs = systemMap.get("last_upstream_attempt_ms")
      ? parseInt(systemMap.get("last_upstream_attempt_ms")!, 10)
      : 0;

    // 2. Read observations
    const obsRows = sql.exec<{ key: string; data: string; updated_at: number }>(
      "SELECT key, data, updated_at FROM observations"
    ).toArray();
    let lastObs: ValidatedObservation | null = null;
    let lastGood: ValidatedObservation | null = null;
    for (const row of obsRows) {
      try {
        const parsed = JSON.parse(row.data) as ValidatedObservation;
        if (row.key === "last_observation") lastObs = parsed;
        if (row.key === "last_known_good") lastGood = parsed;
      } catch {
        // Discard corrupt record
      }
    }

    this.cacheManager.hydrate({
      lastObservation: lastObs,
      lastKnownGood: lastGood,
      lastSuccessfulFetchMs,
      lastUpstreamAttemptMs,
    });

    // 3. Read account_usage
    const accountRows = sql.exec<{
      slot: number;
      used_today: number;
      last_used_at: number | null;
      quarantined_until: number | null;
      quarantine_reason: string | null;
    }>("SELECT slot, used_today, last_used_at, quarantined_until, quarantine_reason FROM account_usage").toArray();

    this.accountPool.hydrate(
      accountRows.map((r) => ({
        slot: r.slot,
        usedToday: r.used_today,
        lastUsedAt: r.last_used_at,
        quarantinedUntil: r.quarantined_until,
        quarantineReason: r.quarantine_reason as QuarantineReason | undefined,
      })),
      lastResetDay,
      {
        automaticUsedToday,
        manualUsedToday,
        providerRateLimitedUntil,
        lastResetHour,
        lastResetMonth,
        hourlyUsageBySlot,
        monthlyUsageBySlot,
        totalUsedThisMonth,
      }
    );

    this.checkAndPersistDayReset(this.getNow());
    this.generateDailyRollups(this.getNow());
    this.cleanupOldObservations(this.getNow());
    this.scheduleNextMidnightAlarm(this.getNow());
  }

  /**
   * Cloudflare Durable Objects Alarm handler.
   * Runs daily maintenance (day reset, rollup generation, bounded cleanup)
   * even if zero external HTTP requests are received around midnight UTC.
   */
  public async alarm(): Promise<void> {
    await this.ensureInitialized();
    const nowMs = this.getNow();
    this.checkAndPersistDayReset(nowMs);
    this.generateDailyRollups(nowMs);
    this.cleanupOldObservations(nowMs);
    this.scheduleNextMidnightAlarm(nowMs);
  }

  private scheduleNextMidnightAlarm(nowMs: number = this.getNow()): void {
    if (!this.ctx?.storage || typeof (this.ctx.storage as any).setAlarm !== "function") return;
    const tomorrow = new Date(nowMs);
    tomorrow.setUTCHours(24, 0, 5, 0); // 5 seconds past next UTC midnight
    (this.ctx.storage as any).setAlarm(tomorrow.getTime()).catch(() => {});
  }

  private checkAndPersistDayReset(nowMs: number = this.getNow()): void {
    const currentDay = new Date(nowMs).toISOString().slice(0, 10);
    const storedResetDay = this.ctx?.storage?.sql
      ? this.ctx.storage.sql.exec<{ value: string }>("SELECT value FROM system_state WHERE key = ?", "last_reset_day").toArray()[0]?.value
      : undefined;
    // When durable storage exists, its marker is authoritative. In particular,
    // a missing row is an uninitialized persisted day and must trigger a reset;
    // falling back to the newly constructed pool's current-day marker skips it.
    const previousDay = this.ctx?.storage?.sql
      ? (storedResetDay ?? "")
      : this.accountPool.getLastResetDay();

    if (previousDay !== currentDay) {
      console.info(JSON.stringify({
        event: "quota_day_reset_started",
        build_id: DIAGNOSTIC_BUILD_ID,
        from_day: storedResetDay ?? null,
        to_day: currentDay,
      }));
      if (this.ctx?.storage?.sql) {
        const reset = () => {
          const sql = this.ctx.storage.sql;
          sql.exec("UPDATE account_usage SET used_today = 0, quarantined_until = CASE WHEN quarantine_reason = 'ACCOUNT_LIMIT' OR (quarantine_reason = 'EXHAUSTED' AND used_today >= ?) THEN NULL ELSE quarantined_until END, quarantine_reason = CASE WHEN quarantine_reason = 'ACCOUNT_LIMIT' OR (quarantine_reason = 'EXHAUSTED' AND used_today >= ?) THEN NULL ELSE quarantine_reason END", this.accountPool.dump().accounts[0]?.maxQuota || 300, this.accountPool.dump().accounts[0]?.maxQuota || 300);
          sql.exec("INSERT OR REPLACE INTO system_state (key, value) VALUES (?, ?)", "automatic_used_today", "0");
          sql.exec("INSERT OR REPLACE INTO system_state (key, value) VALUES (?, ?)", "manual_used_today", "0");
          sql.exec("INSERT OR REPLACE INTO system_state (key, value) VALUES (?, ?)", "last_reset_day", currentDay);
        };
        try {
          this.ctx.storage.transactionSync(reset);
        } catch {
          console.error(JSON.stringify({
            event: "quota_day_reset_failed",
            build_id: DIAGNOSTIC_BUILD_ID,
            to_day: currentDay,
          }));
          throw new Error("Atomic quota day reset failed");
        }
        const committedDay = this.ctx.storage.sql.exec<{ value: string }>(
          "SELECT value FROM system_state WHERE key = ?", "last_reset_day"
        ).toArray()[0]?.value;
        if (committedDay !== currentDay) {
          console.error(JSON.stringify({
            event: "quota_day_reset_commit_unverified",
            build_id: DIAGNOSTIC_BUILD_ID,
            to_day: currentDay,
          }));
          throw new Error("Atomic quota day reset commit could not be verified");
        }
        console.info(JSON.stringify({
          event: "quota_day_reset_committed",
          build_id: DIAGNOSTIC_BUILD_ID,
          to_day: currentDay,
        }));
      }
      this.accountPool.checkDayReset(new Date(nowMs));
      this.accountPool.setLastResetDay(currentDay);

      if (this.ctx?.storage?.sql) {
        this.generateDailyRollups(nowMs);
        this.cleanupOldObservations(nowMs);
      }
      this.scheduleNextMidnightAlarm(nowMs);
    }
  }

  private persistUsageStats(): void {
    if (!this.ctx?.storage?.sql) return;
    const sql = this.ctx.storage.sql;
    const usage = this.accountPool.dump();
    sql.exec(
      "INSERT OR REPLACE INTO system_state (key, value) VALUES (?, ?)",
      "automatic_used_today",
      String(usage.automaticUsedToday)
    );
    sql.exec(
      "INSERT OR REPLACE INTO system_state (key, value) VALUES (?, ?)",
      "manual_used_today",
      String(usage.manualUsedToday)
    );
    sql.exec(
      "INSERT OR REPLACE INTO system_state (key, value) VALUES (?, ?)",
      "provider_rate_limited_until",
      String(usage.providerRateLimitedUntil)
    );
    sql.exec("INSERT OR REPLACE INTO system_state (key, value) VALUES (?, ?)", "hourly_reset_key", usage.lastResetHour);
    sql.exec("INSERT OR REPLACE INTO system_state (key, value) VALUES (?, ?)", "hourly_usage_json", JSON.stringify(usage.hourlyUsageBySlot));
    sql.exec("INSERT OR REPLACE INTO system_state (key, value) VALUES (?, ?)", "monthly_reset_key", usage.lastResetMonth);
    sql.exec("INSERT OR REPLACE INTO system_state (key, value) VALUES (?, ?)", "monthly_usage_json", JSON.stringify(usage.monthlyUsageBySlot));
    sql.exec("INSERT OR REPLACE INTO system_state (key, value) VALUES (?, ?)", "monthly_total_used", String(usage.totalUsedThisMonth));
  }

  private persistAccountUpdate(slot: number): void {
    if (!this.ctx?.storage?.sql) return;
    const accounts = this.accountPool.dump().accounts;
    const acc = accounts.find((a) => a.slot === slot);
    if (!acc) return;

    this.ctx.storage.sql.exec(
      "INSERT OR REPLACE INTO account_usage (slot, used_today, last_used_at, quarantined_until, quarantine_reason) VALUES (?, ?, ?, ?, ?)",
      acc.slot,
      acc.usedToday,
      acc.lastUsedAt,
      acc.quarantinedUntil,
      acc.quarantineReason || null
    );
  }

  private persistRequestAccounting(slot: number): void {
    if (!this.ctx?.storage?.sql) return;
    const acc = this.accountPool.dump().accounts.find((account) => account.slot === slot);
    if (!acc) return;
    const write = () => {
      const usage = this.accountPool.dump();
      this.ctx.storage.sql.exec(
        "INSERT OR REPLACE INTO account_usage (slot, used_today, last_used_at, quarantined_until, quarantine_reason) VALUES (?, ?, ?, ?, ?)",
        acc.slot, acc.usedToday, acc.lastUsedAt, acc.quarantinedUntil, acc.quarantineReason || null
      );
      this.ctx.storage.sql.exec("INSERT OR REPLACE INTO system_state (key, value) VALUES (?, ?)", "automatic_used_today", String(usage.automaticUsedToday));
      this.ctx.storage.sql.exec("INSERT OR REPLACE INTO system_state (key, value) VALUES (?, ?)", "manual_used_today", String(usage.manualUsedToday));
      this.ctx.storage.sql.exec("INSERT OR REPLACE INTO system_state (key, value) VALUES (?, ?)", "provider_rate_limited_until", String(usage.providerRateLimitedUntil));
      this.ctx.storage.sql.exec("INSERT OR REPLACE INTO system_state (key, value) VALUES (?, ?)", "hourly_reset_key", usage.lastResetHour);
      this.ctx.storage.sql.exec("INSERT OR REPLACE INTO system_state (key, value) VALUES (?, ?)", "hourly_usage_json", JSON.stringify(usage.hourlyUsageBySlot));
      this.ctx.storage.sql.exec("INSERT OR REPLACE INTO system_state (key, value) VALUES (?, ?)", "monthly_reset_key", usage.lastResetMonth);
      this.ctx.storage.sql.exec("INSERT OR REPLACE INTO system_state (key, value) VALUES (?, ?)", "monthly_usage_json", JSON.stringify(usage.monthlyUsageBySlot));
      this.ctx.storage.sql.exec("INSERT OR REPLACE INTO system_state (key, value) VALUES (?, ?)", "monthly_total_used", String(usage.totalUsedThisMonth));
    };
    this.ctx.storage.transactionSync(write);
  }

  /**
   * Performs one operator-authorized upstream attempt against exactly one
   * selected slot. The operation ID is durably claimed before network I/O so a
   * replay or DO restart can never repeat an ambiguous provider request.
   */
  public async handleOperatorPriceFetchOnce(slot: number, operationId: string): Promise<OperatorFetchOnceResult> {
    if (!Number.isInteger(slot) || slot < 1 || slot > 5 ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(operationId) ||
      !this.ctx?.storage?.sql) {
      return {
        operation_id: operationId, status: "rejected", reset_committed: false, persisted_utc_day: null, slot: null,
        provider_contacted: false, provider_outcome: "not_attempted", rejection_reason: "invalid_request_or_storage_unavailable",
        observation_timestamp: null,
      };
    }

    const sql = this.ctx.storage.sql;
    const beforeDay = this.readPersistedResetDay();
    await this.ensureInitialized();
    const nowMs = this.getNow();
    this.checkAndPersistDayReset(nowMs);
    const currentDay = new Date(nowMs).toISOString().slice(0, 10);
    const persistedDay = this.readPersistedResetDay();
    const resetCommitted = beforeDay !== currentDay && persistedDay === currentDay;

    if (this.inFlightFetchPromise || this.operatorFetchInFlight) {
      return {
        operation_id: operationId, status: "rejected", reset_committed: resetCommitted, persisted_utc_day: persistedDay,
        slot, provider_contacted: false, provider_outcome: "not_attempted",
        rejection_reason: "upstream_fetch_already_in_progress", observation_timestamp: null,
      };
    }

    const prior = sql.exec<{
      status: string;
      provider_outcome: string;
      provider_contacted: number | null;
      observation_timestamp: string | null;
    }>("SELECT status, provider_outcome, provider_contacted, observation_timestamp FROM operator_fetch_attempts WHERE operation_id = ?", operationId).toArray()[0];
    if (prior) {
      return {
        operation_id: operationId, status: "already_used", reset_committed: resetCommitted, persisted_utc_day: persistedDay,
        slot, provider_contacted: prior.provider_contacted === null ? null : Boolean(prior.provider_contacted),
        provider_outcome: prior.status === "in_progress" ? "in_progress" : "already_completed",
        rejection_reason: "operation_id_already_claimed", observation_timestamp: prior.observation_timestamp,
      };
    }

    const account = this.accountPool.selectEligibleAccount(nowMs, "manual", slot);
    const marketOpen = getMarketState(nowMs).is_open;
    let rejectionReason: string | null = null;
    if (!this.getCredentialForSlot(slot)?.trim()) rejectionReason = "slot_not_configured";
    else if (!marketOpen) rejectionReason = "market_closed";
    else if (this.cacheManager.isInCooldown(nowMs)) rejectionReason = "upstream_cooldown_active";
    else if (!account) rejectionReason = "slot_not_eligible";

    if (!account || rejectionReason) {
      this.ctx.storage.transactionSync(() => {
        sql.exec(
          "INSERT INTO operator_fetch_attempts (operation_id, slot, status, provider_outcome, provider_contacted, observation_timestamp, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
          operationId, slot, "rejected", "not_attempted", 0, null, nowMs
        );
      });
      console.info(JSON.stringify({
        event: "operator_fetch_once_rejected", build_id: DIAGNOSTIC_BUILD_ID, operation_id: operationId, slot, reason: rejectionReason,
      }));
      return {
        operation_id: operationId, status: "rejected", reset_committed: resetCommitted, persisted_utc_day: persistedDay,
        slot, provider_contacted: false, provider_outcome: "not_attempted", rejection_reason: rejectionReason,
        observation_timestamp: null,
      };
    }

    // No await occurs between eligibility, operation claim, and accounting, so
    // the DO cannot interleave another request into the one-shot reservation.
    this.accountPool.recordRequest(slot, "manual", nowMs);
    this.cacheManager.recordUpstreamAttempt(nowMs);
    const accountState = this.accountPool.dump().accounts.find((item) => item.slot === slot)!;
    const usage = this.accountPool.dump();
    this.ctx.storage.transactionSync(() => {
      sql.exec(
        "INSERT INTO operator_fetch_attempts (operation_id, slot, status, provider_outcome, provider_contacted, observation_timestamp, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
        operationId, slot, "in_progress", "in_progress", null, null, nowMs
      );
      sql.exec(
        "INSERT OR REPLACE INTO account_usage (slot, used_today, last_used_at, quarantined_until, quarantine_reason) VALUES (?, ?, ?, ?, ?)",
        slot, accountState.usedToday, accountState.lastUsedAt, accountState.quarantinedUntil, accountState.quarantineReason || null
      );
      sql.exec("INSERT OR REPLACE INTO system_state (key, value) VALUES (?, ?)", "automatic_used_today", String(usage.automaticUsedToday));
      sql.exec("INSERT OR REPLACE INTO system_state (key, value) VALUES (?, ?)", "manual_used_today", String(usage.manualUsedToday));
      sql.exec("INSERT OR REPLACE INTO system_state (key, value) VALUES (?, ?)", "provider_rate_limited_until", String(usage.providerRateLimitedUntil));
      sql.exec("INSERT OR REPLACE INTO system_state (key, value) VALUES (?, ?)", "last_upstream_attempt_ms", String(nowMs));
    });
    this.persistCacheState();

    console.info(JSON.stringify({
      event: "operator_fetch_once_selected", build_id: DIAGNOSTIC_BUILD_ID, operation_id: operationId, slot, reset_committed: resetCommitted,
    }));
    console.info(JSON.stringify({
      event: "operator_provider_contact_started", build_id: DIAGNOSTIC_BUILD_ID, operation_id: operationId, slot,
    }));

    this.operatorFetchInFlight = true;
    let outcome: OperatorFetchOnceResult["provider_outcome"];
    let observation: OperatorFetchOnceResult["observation"];
    let observationTimestamp: string | null = null;
    try {
      const providerRequest = this.provider.fetchLatestBrentPrice(account.key, { redirect: "error", nowMs });
      // The provider method has now invoked fetch() synchronously. Persist this
      // before awaiting the network so a DO restart can report contact status.
      sql.exec(
        "UPDATE operator_fetch_attempts SET provider_contacted = ? WHERE operation_id = ?",
        1, operationId
      );
      const fetched = await providerRequest;
      const completedAt = this.getNow();
      const stored = this.cacheManager.storeObservation(fetched, completedAt);
      this.persistCacheState();
      if (stored && !fetched.is_stale && !fetched.is_synthetic) this.recordHourlyObservation(fetched, completedAt);
      outcome = !stored || fetched.is_stale || fetched.is_synthetic ? "stale_observation" : "success";
      observationTimestamp = fetched.fetched_at;
      observation = {
        price: fetched.price, as_of: fetched.as_of, fetched_at: fetched.fetched_at,
        is_stale: fetched.is_stale, is_synthetic: fetched.is_synthetic,
      };
    } catch (error: unknown) {
      const failedAt = this.getNow();
      if (error instanceof ProviderAuthError) {
        outcome = "invalid_auth";
        this.accountPool.markInvalidAuth(slot);
        this.persistAccountUpdate(slot);
      } else if (error instanceof ProviderForbiddenError) {
        // HTTP 403 does not establish an invalid key; do not quarantine as INVALID_AUTH.
        outcome = "provider_error";
      } else if (error instanceof ProviderQuotaExhaustedError) {
        outcome = "provider_quota";
        this.accountPool.markExhausted(slot, error.resetTimeMs, failedAt);
        this.persistAccountUpdate(slot);
      } else if (error instanceof ProviderRateLimitedError) {
        outcome = "rate_limited";
        this.accountPool.markRateLimited(slot, error.retryAfterSeconds, failedAt, error.resetTimeMs);
        this.accountPool.markProviderRateLimited(Math.max(failedAt + error.retryAfterSeconds * 1000, error.resetTimeMs || 0));
        this.persistAccountUpdate(slot);
        this.persistUsageStats();
      } else if (error instanceof ProviderServerError) {
        outcome = "provider_unavailable";
      } else if (error instanceof ProviderValidationError) {
        outcome = "invalid_response";
      } else {
        outcome = "provider_error";
      }
      this.cacheManager.recordUpstreamAttempt(failedAt);
      this.persistCacheState();
    } finally {
      this.operatorFetchInFlight = false;
    }

    sql.exec(
      "UPDATE operator_fetch_attempts SET status = ?, provider_outcome = ?, provider_contacted = ?, observation_timestamp = ? WHERE operation_id = ?",
      "complete", outcome!, 1, observationTimestamp, operationId
    );
    console.info(JSON.stringify({
      event: "operator_fetch_once_completed", build_id: DIAGNOSTIC_BUILD_ID, operation_id: operationId, slot, outcome: outcome!,
      observation_timestamp: observationTimestamp,
    }));
    return {
      operation_id: operationId, status: "attempted", reset_committed: resetCommitted, persisted_utc_day: this.readPersistedResetDay(),
      slot, provider_contacted: true, provider_outcome: outcome!, rejection_reason: null,
      observation_timestamp: observationTimestamp, ...(observation ? { observation } : {}),
    };
  }

  private readPersistedResetDay(): string | null {
    try {
      return this.ctx?.storage?.sql?.exec<{ value: string }>(
        "SELECT value FROM system_state WHERE key = ?", "last_reset_day"
      ).toArray()[0]?.value || null;
    } catch {
      return null;
    }
  }

  private persistCacheState(): void {
    if (!this.ctx?.storage?.sql) return;
    const sql = this.ctx.storage.sql;
    const dump = this.cacheManager.dump();

    sql.exec(
      "INSERT OR REPLACE INTO system_state (key, value) VALUES (?, ?)",
      "last_upstream_attempt_ms",
      String(dump.lastUpstreamAttemptMs)
    );
    if (dump.lastSuccessfulFetchMs !== null) {
      sql.exec(
        "INSERT OR REPLACE INTO system_state (key, value) VALUES (?, ?)",
        "last_successful_fetch_ms",
        String(dump.lastSuccessfulFetchMs)
      );
    }
    if (dump.lastObservation) {
      sql.exec(
        "INSERT OR REPLACE INTO observations (key, data, updated_at) VALUES (?, ?, ?)",
        "last_observation",
        JSON.stringify(dump.lastObservation),
        dump.lastUpstreamAttemptMs
      );
    }
    if (dump.lastKnownGood) {
      sql.exec(
        "INSERT OR REPLACE INTO observations (key, data, updated_at) VALUES (?, ?, ?)",
        "last_known_good",
        JSON.stringify(dump.lastKnownGood),
        dump.lastSuccessfulFetchMs || dump.lastUpstreamAttemptMs
      );
    }
  }

  /**
   * Reads only existing quota rows. This method intentionally does not await
   * initialization or call AccountPool helpers: those may reset counters,
   * expire cooldowns, or schedule maintenance as a side effect.
   */
  public async getQuotaDiagnostics(): Promise<QuotaDiagnosticsResponse> {
    const nowMs = this.getNow();
    const nowIso = new Date(nowMs).toISOString();
    const currentUtcDay = nowIso.slice(0, 10);
    const empty: QuotaDiagnosticsResponse = {
      diagnostic_version: 1,
      build_id: DIAGNOSTIC_BUILD_ID,
      read_only: true,
      observed_at: nowIso,
      storage_status: "unavailable",
      code_capabilities: {
        persisted_reset_day_authority: true,
        atomic_daily_reset: true,
        atomic_request_accounting: true,
      },
      reset: {
        persisted_utc_day: null,
        current_utc_day: currentUtcDay,
        reset_would_run_before_next_request: true,
      },
      counters: { automatic: 0, manual: 0, global_total: 0 },
      provider_cooldown: { expires_at: null, active: false, stored_timestamp_valid: false },
      accounts: [],
      request_assessment: {
        automatic: { rejected_before_upstream: true, rejection_reason: "persisted_state_unavailable", eligible_account_count: 0, selected_slot: null },
        manual: { rejected_before_upstream: true, rejection_reason: "persisted_state_unavailable", eligible_account_count: 0, selected_slot: null },
      },
      default_price_request: {
        request_class: "automatic",
        forced: false,
        cached_observation_present: false,
        cache_is_fresh: false,
        outcome: "state_unavailable",
        upstream_call_would_be_attempted: false,
        rejected_by_quota_before_upstream: true,
        rejection_reason: "persisted_state_unavailable",
      },
    };

    const sql = this.ctx?.storage?.sql;
    if (!sql) return empty;

    try {
      const systemRows = sql.exec<{ key: string; value: string }>("SELECT key, value FROM system_state").toArray();
      const system = new Map(systemRows.map((row) => [row.key, row.value]));
      const persistedDay = system.get("last_reset_day") || null;
      const resetPending = persistedDay !== currentUtcDay;
      const storedAutomatic = Number(system.get("automatic_used_today") || 0);
      const storedManual = Number(system.get("manual_used_today") || 0);
      const automatic = Number.isSafeInteger(storedAutomatic) && storedAutomatic >= 0 ? storedAutomatic : 0;
      const manual = Number.isSafeInteger(storedManual) && storedManual >= 0 ? storedManual : 0;

      const rawCooldown = system.get("provider_rate_limited_until");
      const parsedCooldown = rawCooldown ? Number(rawCooldown) : 0;
      const cooldownValid = !rawCooldown || (
        Number.isSafeInteger(parsedCooldown) && (parsedCooldown === 0 || (
          parsedCooldown > 0 && parsedCooldown <= nowMs + 40 * 24 * 60 * 60 * 1000
        ))
      );
      const providerCooldownUntil = cooldownValid ? parsedCooldown : 0;
      const providerCooldownActive = providerCooldownUntil > nowMs;
      const toIso = (timestamp: number | null): string | null =>
        timestamp !== null && Number.isFinite(timestamp) && Math.abs(timestamp) <= 8.64e15
          ? new Date(timestamp).toISOString()
          : null;

      const usageRows = sql.exec<{
        slot: number;
        used_today: number;
        last_used_at: number | null;
        quarantined_until: number | null;
        quarantine_reason: string | null;
      }>("SELECT slot, used_today, last_used_at, quarantined_until, quarantine_reason FROM account_usage").toArray();
      const persistedAccounts = new Map(usageRows.map((row) => [row.slot, row]));
      const observationRows = sql.exec<{ key: string; data: string; updated_at: number }>(
        "SELECT key, data, updated_at FROM observations"
      ).toArray();
      const observationByKey = new Map(observationRows.map((row) => [row.key, row.data]));
      const hasCachedObservation = [observationByKey.get("last_known_good"), observationByKey.get("last_observation")]
        .some((serialized) => {
          if (!serialized) return false;
          try {
            return Boolean(JSON.parse(serialized));
          } catch {
            return false;
          }
        });
      let lastKnownGoodIsFresh = false;
      const lastKnownGoodJson = observationByKey.get("last_known_good");
      if (lastKnownGoodJson) {
        try {
          const observation = JSON.parse(lastKnownGoodJson) as Pick<ValidatedObservation, "is_stale" | "is_synthetic">;
          const lastSuccessMs = Number(system.get("last_successful_fetch_ms") || 0);
          const freshnessMs = this.safePositiveInt(this.env.DEFAULT_UPSTREAM_INTERVAL_MINUTES, 5) * 60 * 1000;
          lastKnownGoodIsFresh = Boolean(lastSuccessMs) && !observation.is_stale && !observation.is_synthetic &&
            nowMs - lastSuccessMs <= freshnessMs;
        } catch {
          lastKnownGoodIsFresh = false;
        }
      }
      const lastAttemptMs = Number(system.get("last_upstream_attempt_ms") || 0);
      const recentUpstreamCooldown = Number.isFinite(lastAttemptMs) &&
        nowMs - lastAttemptMs < this.safePositiveInt(this.env.MANUAL_REFRESH_COOLDOWN_SECONDS, 180) * 1000;
      const marketIsClosed = !getMarketState(nowMs).is_open;
      const dailyAccountLimit = this.safePositiveInt(this.env.MAX_DAILY_QUOTA_PER_ACCOUNT, 300);
      const globalBudget = this.safePositiveInt(this.env.GLOBAL_DAILY_BUDGET, 300);
      const manualBudgetCap = this.safePositiveInt(this.env.MANUAL_BUDGET_CAP, 10);
      const configuredSlots = [1, 2, 3, 4, 5].map((slot) => ({
        slot,
        configured: Boolean(this.getCredentialForSlot(slot)?.trim()),
      }));
      const knownReasons = new Set(["ACCOUNT_LIMIT", "PROVIDER_QUOTA", "RATE_LIMITED", "INVALID_AUTH", "DISABLED", "EXHAUSTED"]);

      const accounts = configuredSlots.map(({ slot, configured }) => {
        const row = persistedAccounts.get(slot);
        const usedToday = row && Number.isSafeInteger(row.used_today) && row.used_today >= 0 ? row.used_today : 0;
        const rawReason = row?.quarantine_reason && knownReasons.has(row.quarantine_reason)
          ? row.quarantine_reason
          : row?.quarantine_reason ? "UNKNOWN" : null;
        const reason = rawReason === "EXHAUSTED"
          ? (usedToday >= dailyAccountLimit ? "ACCOUNT_LIMIT" : "PROVIDER_QUOTA")
          : rawReason;
        const quarantineUntil = row?.quarantined_until && Number.isSafeInteger(row.quarantined_until)
          ? row.quarantined_until
          : null;
        const quarantineActive = reason === "PROVIDER_QUOTA"
          ? quarantineUntil === null || quarantineUntil > nowMs
          : (quarantineUntil !== null && quarantineUntil > nowMs);
        const resetClearsInternalLimit = resetPending && (reason === "ACCOUNT_LIMIT" || (rawReason === "EXHAUSTED" && usedToday >= dailyAccountLimit));
        const effectiveUsed = resetPending ? 0 : usedToday;
        const reasons: string[] = [];

        if (!configured) reasons.push("credential_not_configured");
        if (usedToday >= dailyAccountLimit) reasons.push("internal_daily_account_limit");
        if (reason === "ACCOUNT_LIMIT") reasons.push("account_limit_quarantine");
        if (resetClearsInternalLimit) reasons.push("internal_limit_clears_at_pending_utc_reset");
        if (reason === "INVALID_AUTH") reasons.push("invalid_authentication_quarantine");
        if (reason === "DISABLED") reasons.push("account_disabled");
        if (reason === "UNKNOWN") reasons.push("unknown_persisted_quarantine_reason");
        if (reason === "PROVIDER_QUOTA" && quarantineActive) {
          reasons.push(quarantineUntil === null ? "provider_quota_without_known_expiry" : "provider_quota_quarantine_active");
        }
        if (reason === "RATE_LIMITED" && quarantineActive) reasons.push("account_rate_limit_quarantine_active");
        if (reason && reason !== "ACCOUNT_LIMIT" && reason !== "EXHAUSTED" && quarantineUntil !== null && quarantineUntil > nowMs &&
          reason !== "INVALID_AUTH" && reason !== "DISABLED" && reason !== "PROVIDER_QUOTA" && reason !== "RATE_LIMITED") {
          reasons.push("account_quarantine_active");
        }
        if (providerCooldownActive) reasons.push("shared_provider_cooldown_active");

        const blockedByAccountState = reason === "INVALID_AUTH" || reason === "DISABLED" || reason === "UNKNOWN" ||
          (reason === "PROVIDER_QUOTA" && quarantineActive) ||
          (reason === "RATE_LIMITED" && quarantineActive) ||
          (reason === "ACCOUNT_LIMIT" && !resetPending) || effectiveUsed >= dailyAccountLimit;
        const internalEligible = configured && effectiveUsed < dailyAccountLimit &&
          !(reason === "ACCOUNT_LIMIT" && !resetPending);
        const eligibleAfterReset = configured && !blockedByAccountState && effectiveUsed < dailyAccountLimit;

        return {
          slot,
          configured,
          persisted_row_present: Boolean(row),
          used_today: usedToday,
          internal_eligible: internalEligible,
          eligible_after_pending_reset: eligibleAfterReset,
          inactive_reasons: reasons,
          quarantine: {
            reason,
            expires_at: toIso(quarantineUntil),
            active: quarantineActive,
          },
        };
      });

      const makeAssessment = (requestClass: "automatic" | "manual") => {
        const effectiveAutomatic = resetPending ? 0 : automatic;
        const effectiveManual = resetPending ? 0 : manual;
        const effectiveTotal = effectiveAutomatic + effectiveManual;
        let rejectionReason: string | null = null;
        if (effectiveTotal >= globalBudget) rejectionReason = "global_daily_budget_exhausted";
        else if (requestClass === "manual" && effectiveManual >= manualBudgetCap) rejectionReason = "manual_budget_cap_exhausted";
        else if (providerCooldownActive) rejectionReason = "shared_provider_cooldown_active";

        const eligible = accounts.filter((account) => {
          if (!account.configured) return false;
          if (resetPending && account.quarantine.reason === "ACCOUNT_LIMIT") return true;
          return account.eligible_after_pending_reset;
        });
        if (!rejectionReason && eligible.length === 0) rejectionReason = "no_eligible_account";
        const selected = rejectionReason ? null : [...eligible].sort((a, b) => a.slot - b.slot)[0];
        return {
          rejected_before_upstream: selected === null,
          rejection_reason: rejectionReason,
          eligible_account_count: eligible.length,
          selected_slot: selected?.slot ?? null,
        };
      };

      const automaticAssessment = makeAssessment("automatic");
      let defaultPriceOutcome: QuotaDiagnosticsResponse["default_price_request"]["outcome"];
      let defaultPriceRejection: string | null = null;
      if (marketIsClosed) defaultPriceOutcome = "market_closed";
      else if (lastKnownGoodIsFresh) defaultPriceOutcome = "fresh_cache";
      else if (recentUpstreamCooldown && hasCachedObservation) defaultPriceOutcome = "upstream_cooldown_cache";
      else if (automaticAssessment.rejected_before_upstream) {
        defaultPriceOutcome = "quota_rejected";
        defaultPriceRejection = automaticAssessment.rejection_reason;
      } else defaultPriceOutcome = "upstream_attempt_permitted";

      return {
        ...empty,
        storage_status: "ok",
        reset: {
          persisted_utc_day: persistedDay,
          current_utc_day: currentUtcDay,
          reset_would_run_before_next_request: resetPending,
        },
        counters: { automatic, manual, global_total: automatic + manual },
        provider_cooldown: {
          expires_at: toIso(providerCooldownUntil > 0 ? providerCooldownUntil : null),
          active: providerCooldownActive,
          stored_timestamp_valid: cooldownValid,
        },
        accounts,
        request_assessment: {
          automatic: automaticAssessment,
          manual: makeAssessment("manual"),
        },
        default_price_request: {
          request_class: "automatic",
          forced: false,
          cached_observation_present: hasCachedObservation,
          cache_is_fresh: lastKnownGoodIsFresh,
          outcome: defaultPriceOutcome,
          upstream_call_would_be_attempted: defaultPriceOutcome === "upstream_attempt_permitted",
          rejected_by_quota_before_upstream: defaultPriceOutcome === "quota_rejected",
          rejection_reason: defaultPriceRejection,
        },
      };
    } catch {
      // Schema/query errors are reported without exposing SQL or storage details.
      return empty;
    }
  }

  private safePositiveInt(value: string | undefined, fallback: number): number {
    const parsed = Number.parseInt(value || "", 10);
    return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : fallback;
  }

  private getCredentialForSlot(slot: number): string | undefined {
    switch (slot) {
      case 1: return this.env.TICKERLAYER_API_KEY_1;
      case 2: return this.env.TICKERLAYER_API_KEY_2;
      case 3: return this.env.TICKERLAYER_API_KEY_3;
      case 4: return this.env.TICKERLAYER_API_KEY_4;
      case 5: return this.env.TICKERLAYER_API_KEY_5;
      default: return undefined;
    }
  }

  /**
   * Persists at most one canonical observation per instrument per UTC hour.
   * Concurrency-safe and strictly rejects stale/synthetic observations.
   * Ensures that unchanged source timestamps or repeated cached responses do NOT create false observations.
   */
  public recordHourlyObservation(observation: ValidatedObservation, nowMs: number = this.getNow()): boolean {
    if (!this.ctx?.storage?.sql) return false;
    if (observation.is_stale || observation.is_synthetic) return false;

    // Validate as_of source timestamp: must be present and parseable
    if (!observation.as_of || typeof observation.as_of !== "string") {
      return false;
    }
    const asOfMs = Date.parse(observation.as_of);
    if (isNaN(asOfMs)) {
      return false;
    }

    // Future guard: reject observations claiming to be > 5 minutes in the future
    if (asOfMs > nowMs + 5 * 60 * 1000) {
      return false;
    }

    // Stale guard: reject observations with as_of older than 7 days as fresh live observations
    if (nowMs - asOfMs > 7 * 24 * 3600 * 1000) {
      return false;
    }

    const sql = this.ctx.storage.sql;
    // Canonical UTC hour bucket is strictly derived from the genuine market observation time (as_of)
    const bucketHourUtc = new Date(asOfMs).toISOString().slice(0, 13) + ":00:00Z";
    const instrument = (observation.code || "BRENT_CRUDE_USD").toUpperCase().trim();

    // Guard: Has this exact source timestamp (as_of) already been recorded?
    // This prevents repeated cached data, unchanged market timestamps across hour transitions,
    // or identical duplicate responses from fabricating observations.
    const existingAsOf = sql.exec<{ id: number }>(
      "SELECT id FROM price_observations WHERE instrument = ? AND as_of = ? LIMIT 1",
      instrument,
      observation.as_of
    ).toArray();

    if (existingAsOf.length > 0) {
      return false;
    }

    // Insert or update within the canonical hourly bucket.
    // If a point already exists for this (instrument, bucket_hour_utc), prefer the latest eligible observation
    // where the source timestamp (as_of) has advanced.
    sql.exec(`
      INSERT INTO price_observations (
        instrument, bucket_hour_utc, price, currency, unit, as_of, fetched_at, source, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(instrument, bucket_hour_utc) DO UPDATE SET
        price = excluded.price,
        currency = excluded.currency,
        unit = excluded.unit,
        as_of = excluded.as_of,
        fetched_at = excluded.fetched_at,
        source = excluded.source,
        created_at = excluded.created_at
      WHERE excluded.as_of > price_observations.as_of
    `,
      instrument,
      bucketHourUtc,
      observation.price,
      observation.currency,
      observation.unit,
      observation.as_of,
      observation.fetched_at,
      observation.source,
      nowMs
    );

    // Track collection start date in system_state if not already recorded
    sql.exec(`
      INSERT OR IGNORE INTO system_state (key, value)
      VALUES ('collection_start_date', ?)
    `, observation.as_of || bucketHourUtc);

    return true;
  }

  /**
   * Aggregates completed past calendar days into verified daily OHLC rollups.
   */
  private generateDailyRollups(nowMs: number = this.getNow()): void {
    if (!this.ctx?.storage?.sql) return;
    const sql = this.ctx.storage.sql;
    const currentDay = new Date(nowMs).toISOString().slice(0, 10);

    // Roll up all completed calendar days strictly prior to the current day
    sql.exec(`
      INSERT OR REPLACE INTO price_daily_rollups (
        instrument, trading_date_utc, open, high, low, close, first_as_of, last_as_of, sample_count, is_complete, updated_at
      )
      SELECT 
        p1.instrument,
        substr(p1.bucket_hour_utc, 1, 10) AS trading_date_utc,
        (SELECT p2.price FROM price_observations p2 WHERE p2.instrument = p1.instrument AND substr(p2.bucket_hour_utc, 1, 10) = substr(p1.bucket_hour_utc, 1, 10) ORDER BY p2.bucket_hour_utc ASC LIMIT 1) AS open,
        MAX(p1.price) AS high,
        MIN(p1.price) AS low,
        (SELECT p3.price FROM price_observations p3 WHERE p3.instrument = p1.instrument AND substr(p3.bucket_hour_utc, 1, 10) = substr(p1.bucket_hour_utc, 1, 10) ORDER BY p3.bucket_hour_utc DESC LIMIT 1) AS close,
        MIN(p1.as_of) AS first_as_of,
        MAX(p1.as_of) AS last_as_of,
        COUNT(*) AS sample_count,
        CASE WHEN COUNT(*) >= 20 THEN 1 ELSE 0 END AS is_complete,
        ? AS updated_at
      FROM price_observations p1
      WHERE substr(p1.bucket_hour_utc, 1, 10) < ?
      GROUP BY p1.instrument, substr(p1.bucket_hour_utc, 1, 10)
    `, nowMs, currentDay);
  }

  /**
   * Performs bounded cleanup of raw hourly observations older than 30 days
   * that have already been aggregated into price_daily_rollups.
   */
  private cleanupOldObservations(nowMs: number = this.getNow()): void {
    if (!this.ctx?.storage?.sql) return;
    const sql = this.ctx.storage.sql;
    const thirtyDaysAgoIso = new Date(nowMs - 30 * 24 * 3600 * 1000).toISOString().slice(0, 10);

    // Bounded cleanup: only delete raw hourly observations older than 30 days
    // that have already been safely aggregated in price_daily_rollups
    sql.exec(`
      DELETE FROM price_observations
      WHERE substr(bucket_hour_utc, 1, 10) < ?
        AND substr(bucket_hour_utc, 1, 10) IN (
          SELECT trading_date_utc FROM price_daily_rollups WHERE price_daily_rollups.instrument = price_observations.instrument
        )
    `, thirtyDaysAgoIso);
  }

  /**
   * Handles price endpoint requests with atomic cross-isolate coordination,
   * quota enforcement, market closure awareness, and request coalescing.
   */
  public async handlePriceRequest(options: { force?: boolean; requestClass?: "automatic" | "manual"; triggerSource?: "client" | "cron" } = {}): Promise<{
    body: HawklyxPriceResponse;
    status: number;
  }> {
    await this.ensureInitialized();

    const nowMs = this.getNow();
    const triggerSource = options.triggerSource || "client";
    const isForced = Boolean(options.force);
    const requestClass: "automatic" | "manual" = options.requestClass || (isForced ? "manual" : "automatic");
    console.info(JSON.stringify({
      event: "price_request_entered",
      build_id: DIAGNOSTIC_BUILD_ID,
      utc_day: new Date(nowMs).toISOString().slice(0, 10),
      request_class: requestClass,
      trigger_source: triggerSource,
    }));
    this.checkAndPersistDayReset(nowMs);

    const providerCooldownUntil = this.accountPool.getProviderRateLimitedUntil();
    if (providerCooldownUntil > 0 && this.accountPool.clearExpiredProviderRateLimit(nowMs)) {
      this.cacheManager.recordUpstreamAttempt(nowMs - this.cacheManager.cooldownIntervalMs);
      this.persistUsageStats();
      this.persistCacheState();
    }
    const cachedKnownGood = this.cacheManager.getLastKnownGood();
    const cachedAny = this.cacheManager.getObservation();
    const cachedForResponse = this.cacheManager.getObservationForResponse(nowMs);
    // Apply a 30s jitter tolerance on scheduled Cron ticks so a 1-3s fetch duration
    // at T=0 never causes the T+5m Cron execution to be skipped.
    const freshnessJitterMs = triggerSource === "cron" ? 30_000 : 0;
    const isFresh = this.cacheManager.isFresh(nowMs, freshnessJitterMs);
    const isInCooldown = this.cacheManager.isInCooldown(nowMs);
    const marketState = getMarketState(nowMs);

    // --- MARKET CLOSURE AWARENESS ---
    if (!marketState.is_open) {
      // Automatic/scheduled request during market closure: DO NOT poll upstream!
      // Strictly preserves quota & the protected 110-request automatic reserve.
      // Handles both warm cache and empty cold-start cache without upstream polling.
      if (requestClass === "automatic") {
        return {
          body: {
            status: "market_closed",
            data: cachedForResponse,
            message: cachedKnownGood || cachedAny
              ? `${marketState.description} Showing latest available price.`
              : `${marketState.description} Price collection will begin when trading resumes.`,
            next_refresh_allowed_at: marketState.next_open_at || this.cacheManager.getNextRefreshAllowedIso(nowMs),
            server_time: new Date(nowMs).toISOString(),
            market: marketState,
          },
          status: 200,
        };
      }

      // Forced manual refresh during market closure:
      if (isForced && isInCooldown && (cachedKnownGood || cachedAny)) {
        return {
          body: {
            status: "market_closed",
            data: cachedForResponse,
            message: "Manual refresh is cooling down. Market is closed.",
            next_refresh_allowed_at: this.cacheManager.getNextRefreshAllowedIso(nowMs),
            server_time: new Date(nowMs).toISOString(),
            market: marketState,
          },
          status: 200,
        };
      }
    }

    // Scenario 1: Cache is fresh and request was not forced
    if (isFresh && !isForced && cachedKnownGood) {
      if (triggerSource === "cron") {
        console.info(JSON.stringify({
          event: "cron_fetch_skipped_fresh",
          build_id: DIAGNOSTIC_BUILD_ID,
          as_of: cachedKnownGood.as_of,
          cache_age_seconds: this.cacheManager.getCacheAgeSeconds(nowMs),
        }));
      }
      return {
        body: {
          status: marketState.is_open ? "fresh" : "market_closed",
          data: cachedKnownGood,
          message: marketState.is_open
            ? "Brent crude price observation is up to date."
            : `${marketState.description} Showing latest available price.`,
          next_refresh_allowed_at: this.cacheManager.getNextRefreshAllowedIso(nowMs),
          server_time: new Date(nowMs).toISOString(),
          market: marketState,
        },
        status: 200,
      };
    }

    // Scenario 1b: Backend-first collection — public client requests serve cached data
    // without triggering upstream provider calls whenever a cached observation exists.
    // Only the 5-minute Cron Trigger (or cold-start empty cache) fetches upstream.
    if (triggerSource === "client" && !isForced && cachedAny) {
      return {
        body: {
          status: !marketState.is_open ? "market_closed" : (isFresh ? "fresh" : "stale"),
          data: cachedForResponse,
          message: !marketState.is_open
            ? `${marketState.description} Showing latest available price.`
            : (isFresh
              ? "Brent crude price observation is up to date."
              : "Serving latest cached Brent crude price."),
          next_refresh_allowed_at: this.cacheManager.getNextRefreshAllowedIso(nowMs),
          server_time: new Date(nowMs).toISOString(),
          market: marketState,
        },
        status: 200,
      };
    }

    // Scenario 2: Forced refresh requested, but manual refresh cooldown is active
    if (isForced && isInCooldown && cachedAny) {
      return {
        body: {
          status: !marketState.is_open ? "market_closed" : (isFresh ? "fresh" : "stale"),
          data: cachedForResponse,
          message: "Manual refresh is cooling down. Showing latest available price.",
          next_refresh_allowed_at: this.cacheManager.getNextRefreshAllowedIso(nowMs),
          server_time: new Date(nowMs).toISOString(),
          market: marketState,
        },
        status: 200,
      };
    }

    // Scenario 3: Non-forced request, but upstream attempt is currently in cooldown
    // Ordinary requests must not bypass upstream-fetch limits when the cache expires
    if (!isForced && isInCooldown && cachedAny) {
      return {
        body: {
          status: !marketState.is_open ? "market_closed" : (isFresh ? "fresh" : "stale"),
          data: cachedForResponse,
          message: "Recent upstream attempt is cooling down. Showing latest available price.",
          next_refresh_allowed_at: this.cacheManager.getNextRefreshAllowedIso(nowMs),
          server_time: new Date(nowMs).toISOString(),
          market: marketState,
        },
        status: 200,
      };
    }

    // Scenario 4: Upstream fetch needed. Coalesce concurrent requests.
    if (this.inFlightFetchPromise) {
      return await this.inFlightFetchPromise;
    }

    if (this.operatorFetchInFlight) {
      return this.createFallbackResponse(
        "refreshing",
        "A controlled operator price attempt is in progress. Showing the last valid price.",
        marketState,
        requestClass
      );
    }

    this.inFlightFetchPromise = this.performCoalescedFetch(isForced, requestClass, marketState, freshnessJitterMs);
    try {
      return await this.inFlightFetchPromise;
    } finally {
      this.inFlightFetchPromise = null;
    }
  }

  private async performCoalescedFetch(
    isForced: boolean,
    requestClass: "automatic" | "manual",
    marketState: MarketStateInfo,
    freshnessJitterMs: number = 0
  ): Promise<{
    body: HawklyxPriceResponse;
    status: number;
  }> {
    const coalescedNow = this.getNow();
    this.checkAndPersistDayReset(coalescedNow);

    // Re-check freshness in case a concurrent coalesced call just completed
    if (this.cacheManager.isFresh(coalescedNow, freshnessJitterMs) && !isForced) {
      const freshCached = this.cacheManager.getLastKnownGood()!;
      return {
        body: {
          status: marketState.is_open ? "fresh" : "market_closed",
          data: freshCached,
          message: marketState.is_open
            ? "Brent crude price observation is up to date."
            : `${marketState.description} Showing latest available price.`,
          next_refresh_allowed_at: this.cacheManager.getNextRefreshAllowedIso(coalescedNow),
          server_time: new Date(coalescedNow).toISOString(),
          market: marketState,
        },
        status: 200,
      };
    }

    // Check budget limit for this specific request class!
    // Manual requests cannot consume the 110-request protected automatic reserve.
    if (this.accountPool.isBudgetExhaustedFor(requestClass)) {
      const quotaMsg = requestClass === "manual"
        ? "Manual refresh limit reached for today. Protected automatic updates remain active."
        : "Daily upstream API quota limit reached. Showing last valid price.";
      return this.createFallbackResponse("quota_exhausted", quotaMsg, marketState, requestClass);
    }

    const activeCount = this.accountPool.getActiveAccountsCount(coalescedNow);
    if (coalescedNow < this.accountPool.getProviderRateLimitedUntil()) {
      return this.createFallbackResponse(
        "quota_exhausted",
        "Upstream provider rate limit is cooling down. Showing last valid price.",
        marketState,
        requestClass
      );
    }
    if (activeCount === 0) {
      return this.createFallbackResponse(
        "quota_exhausted",
        "Price updates are temporarily unavailable due to daily quota. Showing last valid price.",
        marketState,
        requestClass
      );
    }

    let lastError: Error | null = null;
    let attempts = 0;
    const maxAttempts = Math.max(1, activeCount);

    while (attempts < maxAttempts) {
      const tickNow = this.getNow();
      this.checkAndPersistDayReset(tickNow);

      if (this.accountPool.isBudgetExhaustedFor(requestClass)) {
        break;
      }

      const account = this.accountPool.selectEligibleAccount(tickNow, requestClass);
      if (!account) {
        break;
      }

      attempts++;
      console.info(JSON.stringify({
        event: "price_account_selected",
        build_id: DIAGNOSTIC_BUILD_ID,
        slot: account.slot,
        attempt: attempts,
        request_class: requestClass,
      }));
      this.accountPool.recordRequest(account.slot, requestClass, tickNow);
      this.persistRequestAccounting(account.slot);

      this.cacheManager.recordUpstreamAttempt(tickNow);
      this.persistCacheState();

      try {
        console.info(JSON.stringify({
          event: "provider_request_started",
          build_id: DIAGNOSTIC_BUILD_ID,
          slot: account.slot,
          attempt: attempts,
        }));
        const requestStartedMs = Date.now();
        const observation = await this.provider.fetchLatestBrentPrice(account.key, { nowMs: tickNow });
        const responseLatencyMs = Math.max(0, Date.now() - requestStartedMs);
        const previousGood = this.cacheManager.getLastKnownGood();
        const previousAsOf = previousGood?.as_of || null;
        const previousPrice = previousGood?.price ?? null;

        // Explicit and safe handling for stale/synthetic responses:
        // Do NOT overwrite last known-good valid observation!
        if (observation.is_stale || observation.is_synthetic) {
          this.cacheManager.storeObservation(observation, this.getNow());
          this.persistCacheState();

          const dataToServe = this.cacheManager.getObservationForResponse(this.getNow()) || observation;
          return {
            body: {
              status: !marketState.is_open ? "market_closed" : "stale",
              data: dataToServe,
              message: !marketState.is_open
                ? `${marketState.description} Showing latest price.`
                : "Provider returned stale/synthetic market observation. Preserving last known valid price.",
              next_refresh_allowed_at: this.cacheManager.getNextRefreshAllowedIso(this.getNow()),
              server_time: new Date(this.getNow()).toISOString(),
              market: marketState,
            },
            status: 200,
          };
        }

        const storedNow = this.getNow();
        const stored = this.cacheManager.storeObservation(observation, storedNow);
        this.persistCacheState();

        if (!stored) {
          console.info(JSON.stringify({
            event: "older_source_timestamp_ignored",
            build_id: DIAGNOSTIC_BUILD_ID,
            slot: account.slot,
            incoming_as_of: observation.as_of,
            cached_as_of: previousAsOf,
            incoming_price: observation.price,
            fetched_at: observation.fetched_at,
          }));
          const preserved = this.cacheManager.getObservationForResponse(storedNow) || observation;
          return {
            body: {
              status: !marketState.is_open ? "market_closed" : "stale",
              data: preserved,
              message: "Upstream returned an older source timestamp. Preserving newer valid price.",
              next_refresh_allowed_at: this.cacheManager.getNextRefreshAllowedIso(storedNow),
              server_time: new Date(storedNow).toISOString(),
              market: marketState,
            },
            status: 200,
          };
        }

        const sourceAdvanced = previousAsOf !== observation.as_of;
        const priceChanged = previousPrice !== observation.price;
        const asOfMs = Date.parse(observation.as_of);
        const sourceAgeSeconds = Number.isFinite(asOfMs)
          ? Math.max(0, Math.round((storedNow - asOfMs) / 1000))
          : null;
        console.info(JSON.stringify({
          event: "price_observation_persisted",
          build_id: DIAGNOSTIC_BUILD_ID,
          slot: account.slot,
          price: observation.price,
          as_of: observation.as_of,
          fetched_at: observation.fetched_at,
          persisted_at: new Date(storedNow).toISOString(),
          response_latency_ms: responseLatencyMs,
          source_age_seconds: sourceAgeSeconds,
          source_changed: sourceAdvanced,
          source_advanced: sourceAdvanced,
          price_changed: priceChanged,
          previous_as_of: previousAsOf,
          previous_price: previousPrice,
        }));
        this.recordHourlyObservation(observation, storedNow);

        return {
          body: {
            status: !marketState.is_open ? "market_closed" : "fresh",
            data: observation,
            message: !marketState.is_open
              ? `${marketState.description} Preserving latest price.`
              : (sourceAdvanced
                ? "Brent crude price updated successfully from provider."
                : "Source timestamp unchanged since last collection. Preserving verified observation."),
            next_refresh_allowed_at: this.cacheManager.getNextRefreshAllowedIso(storedNow),
            server_time: new Date(storedNow).toISOString(),
            market: marketState,
          },
          status: 200,
        };
      } catch (err: unknown) {
        lastError = err instanceof Error ? err : new Error(String(err));

        if (err instanceof ProviderAuthError) {
          this.accountPool.markInvalidAuth(account.slot);
          this.persistAccountUpdate(account.slot);
        } else if (err instanceof ProviderForbiddenError) {
          // HTTP 403 indicates endpoint/entitlement denial, not an invalid key.
          // Do not quarantine as INVALID_AUTH and do not rotate or probe alternative paths.
          console.info(JSON.stringify({
            event: "provider_forbidden_403",
            build_id: DIAGNOSTIC_BUILD_ID,
            slot: account.slot,
          }));
          break;
        } else if (err instanceof ProviderQuotaExhaustedError) {
          this.accountPool.markExhausted(account.slot, err.resetTimeMs, tickNow);
          this.persistAccountUpdate(account.slot);
        } else if (err instanceof ProviderRateLimitedError) {
          this.accountPool.markRateLimited(account.slot, err.retryAfterSeconds, tickNow, err.resetTimeMs);
          this.persistAccountUpdate(account.slot);
          // A 429 indicates a rate window, which may be shared by all keys on an
          // account. Do not fan one provider-wide throttle into calls on every key.
          const providerCooldownUntil = Math.max(
            tickNow + err.retryAfterSeconds * 1000,
            err.resetTimeMs || 0
          );
          this.accountPool.markProviderRateLimited(providerCooldownUntil);
          this.persistUsageStats();
          this.cacheManager.recordUpstreamAttempt(providerCooldownUntil - this.cacheManager.cooldownIntervalMs);
          this.persistCacheState();
          break;
        } else if (err instanceof ProviderServerError || err instanceof ProviderValidationError) {
          // Server or validation error: stop rotation for this tick
          break;
        }
      }
    }

    // Upstream fetch failed
    let status: HawklyxPriceResponse["status"] = !marketState.is_open ? "market_closed" : "stale";
    let message = "Price updates are temporarily unavailable. Showing last known valid price.";

    const fallbackNow = this.getNow();
    if (this.accountPool.isBudgetExhaustedFor(requestClass) || this.accountPool.getActiveAccountsCount(fallbackNow) === 0) {
      status = "quota_exhausted";
      message = requestClass === "manual" && this.accountPool.isManualBudgetExhausted()
        ? "Manual refresh limit reached for today. Protected automatic updates remain active."
        : "Price updates are temporarily unavailable due to daily quota. Showing last valid price.";
    } else if (lastError instanceof ProviderForbiddenError) {
      status = "provider_unavailable";
      message = "Market data endpoint access was denied (HTTP 403). Preserving last valid price.";
    } else if (lastError instanceof ProviderServerError) {
      status = "provider_unavailable";
      message = "Upstream market data provider is temporarily unavailable. Showing last valid price.";
    } else if (lastError instanceof ProviderValidationError) {
      status = "invalid_provider_response";
      message = "Received unexpected data from provider. Showing last valid price.";
    }

    return this.createFallbackResponse(status, message, marketState, requestClass);
  }

  private createFallbackResponse(
    status: HawklyxPriceResponse["status"],
    message: string,
    market?: MarketStateInfo,
    requestClass: "automatic" | "manual" = "automatic"
  ): { body: HawklyxPriceResponse; status: number } {
    const fallbackNow = this.getNow();
    const cached = this.cacheManager.getObservationForResponse(fallbackNow);
    const nextKnownEligibleAt = status === "quota_exhausted"
      ? this.accountPool.getNextEligibleAtMs(fallbackNow, requestClass)
      : null;
    const nextRefreshAllowedAt = status === "quota_exhausted"
      ? (nextKnownEligibleAt === null ? null : new Date(Math.max(
          nextKnownEligibleAt,
          Date.parse(this.cacheManager.getNextRefreshAllowedIso(fallbackNow))
        )).toISOString())
      : this.cacheManager.getNextRefreshAllowedIso(fallbackNow);

    if (cached) {
      return {
        body: {
          status,
          data: cached,
          message,
          next_refresh_allowed_at: nextRefreshAllowedAt,
          server_time: new Date(fallbackNow).toISOString(),
          market,
        },
        status: 200,
      };
    }

    return {
      body: {
        status: "no_data",
        data: null,
        message: "Price unavailable — we could not retrieve a valid Brent price yet. Please try again later.",
        next_refresh_allowed_at: nextRefreshAllowedAt,
        server_time: new Date(fallbackNow).toISOString(),
        market,
      },
      status: 503,
    };
  }

  /**
   * Returns sanitized system and account health metrics without exposing secrets.
   */
  public async getHealth(): Promise<HealthStatusResponse> {
    await this.ensureInitialized();
    const nowMs = this.getNow();
    this.checkAndPersistDayReset(nowMs);

    const activeCount = this.accountPool.getActiveAccountsCount(nowMs);
    const configuredCount = this.accountPool.getAccountsCount();
    const isExhausted =
      this.accountPool.isGlobalBudgetExhausted() || (configuredCount > 0 && activeCount === 0);

    const lastGood = this.cacheManager.getLastKnownGood();
    const lastObs = this.cacheManager.getObservation();
    const effectiveCached = lastGood || lastObs;

    return {
      status: isExhausted ? "exhausted" : activeCount < configuredCount ? "degraded" : "ok",
      service: "HAWKLYX Edge Service",
      version: "1.0.0",
      configured_accounts: configuredCount,
      active_accounts: activeCount,
      total_requests_today: this.accountPool.getTotalUsedToday(),
      daily_budget: this.accountPool.getGlobalDailyBudget(),
      total_requests_this_month: this.accountPool.getTotalUsedThisMonth(),
      monthly_budget: this.accountPool.getGlobalMonthlyBudget(),
      automatic_requests_today: this.accountPool.getAutomaticUsedToday(),
      manual_requests_today: this.accountPool.getManualUsedToday(),
      automatic_reserve: this.accountPool.getAutomaticReserveBudget(),
      manual_budget_cap: this.accountPool.getManualBudgetCap(),
      has_cached_observation: effectiveCached !== null,
      last_successful_fetch: this.cacheManager.getLastSuccessfulFetchMs()
        ? new Date(this.cacheManager.getLastSuccessfulFetchMs()!).toISOString()
        : null,
      cache_age_seconds: this.cacheManager.getCacheAgeSeconds(nowMs),
      accounts: this.accountPool.getSanitizedHealth(nowMs),
    };
  }

  /**
   * Strictly read-only history endpoint handler.
   * Reads canonical hourly and aggregate records from SQLite storage.
   * NEVER calls upstream provider, NEVER increments quotas, and NEVER triggers cooldowns.
   */
  public async handleHistoryRequest(options: {
    range?: string;
    resolution?: string;
    instrument?: string;
  } = {}): Promise<{
    body: HawklyxHistoryResponse;
    status: number;
  }> {
    await this.ensureInitialized();

    const nowMs = this.getNow();
    const instrument = (options.instrument || "BRENT_CRUDE_USD").toUpperCase().trim();
    const rawRange = (options.range || "30d").toLowerCase().trim();
    const validRanges = ["1d", "7d", "30d", "6m", "1y"];
    const range = validRanges.includes(rawRange) ? rawRange : "30d";

    const rawResolution = (options.resolution || "auto").toLowerCase().trim();
    const validResolutions = ["auto", "hourly", "daily"];
    let resolution = validResolutions.includes(rawResolution) ? rawResolution : "auto";

    if (resolution === "auto") {
      resolution = (range === "6m" || range === "1y") ? "daily" : "hourly";
    }

    // Calculate time window in milliseconds
    const rangeDurationMs: Record<string, number> = {
      "1d": 24 * 3600 * 1000,
      "7d": 7 * 24 * 3600 * 1000,
      "30d": 30 * 24 * 3600 * 1000,
      "6m": 180 * 24 * 3600 * 1000,
      "1y": 365 * 24 * 3600 * 1000,
    };
    const durationMs = rangeDurationMs[range] || (30 * 24 * 3600 * 1000);
    const startWindowIso = new Date(nowMs - durationMs).toISOString();
    const endWindowIso = new Date(nowMs).toISOString();

    const sql = this.ctx?.storage?.sql;
    if (!sql) {
      return {
        body: {
          status: "empty",
          instrument,
          currency: "USD",
          unit: "USD / barrel",
          range,
          resolution,
          collection_start_date: null,
          earliest_timestamp: null,
          latest_timestamp: null,
          count: 0,
          points: [],
          summary: null,
          is_partial: false,
          server_time: new Date(nowMs).toISOString(),
          message: "Persistence storage is unavailable.",
        },
        status: 200,
      };
    }

    // Determine collection start date from system_state or min bucket
    let collectionStartDate: string | null = null;
    const startRows = sql.exec<{ value: string }>(
      "SELECT value FROM system_state WHERE key = 'collection_start_date'"
    ).toArray();
    if (startRows.length > 0 && startRows[0].value) {
      collectionStartDate = startRows[0].value;
    } else {
      const minRow = sql.exec<{ min_bucket: string | null }>(
        "SELECT MIN(bucket_hour_utc) AS min_bucket FROM price_observations WHERE instrument = ?",
        instrument
      ).toArray();
      if (minRow.length > 0 && minRow[0].min_bucket) {
        collectionStartDate = minRow[0].min_bucket;
      }
    }

    const points: HistoricalDataPoint[] = [];

    if (resolution === "hourly") {
      const rows = sql.exec<{
        bucket_hour_utc: string;
        price: number;
        currency: string;
        unit: string;
        as_of: string;
        fetched_at: string;
      }>(
        `SELECT bucket_hour_utc, price, currency, unit, as_of, fetched_at 
         FROM price_observations 
         WHERE instrument = ? AND bucket_hour_utc >= ? AND bucket_hour_utc <= ? 
         ORDER BY bucket_hour_utc ASC`,
        instrument,
        startWindowIso.slice(0, 13) + ":00:00Z",
        endWindowIso.slice(0, 13) + ":00:00Z"
      ).toArray();

      for (const row of rows) {
        points.push({
          timestamp: row.bucket_hour_utc,
          price: row.price,
          formatted: `$${row.price.toFixed(2)}`,
          as_of: row.as_of,
          fetched_at: row.fetched_at,
        });
      }
    } else {
      // Daily resolution: query completed rollups unioned with unrolled recent observations
      const startDateIso = startWindowIso.slice(0, 10);
      const endDateIso = endWindowIso.slice(0, 10);

      const rollupRows = sql.exec<{
        trading_date_utc: string;
        open: number;
        high: number;
        low: number;
        close: number;
        first_as_of: string;
        last_as_of: string;
        sample_count: number;
        is_complete: number;
      }>(
        `SELECT trading_date_utc, open, high, low, close, first_as_of, last_as_of, sample_count, is_complete 
         FROM price_daily_rollups 
         WHERE instrument = ? AND trading_date_utc >= ? AND trading_date_utc <= ? 
         ORDER BY trading_date_utc ASC`,
        instrument,
        startDateIso,
        endDateIso
      ).toArray();

      const rollupDates = new Set(rollupRows.map((r) => r.trading_date_utc));

      for (const row of rollupRows) {
        points.push({
          timestamp: row.trading_date_utc,
          price: row.close,
          formatted: `$${row.close.toFixed(2)}`,
          as_of: row.last_as_of,
          fetched_at: row.last_as_of,
          open: row.open,
          high: row.high,
          low: row.low,
          close: row.close,
          sample_count: row.sample_count,
          is_complete: Boolean(row.is_complete),
        });
      }

      // Aggregate unrolled days from price_observations (e.g. today's ongoing day)
      const rawRows = sql.exec<{
        bucket_hour_utc: string;
        price: number;
        as_of: string;
      }>(
        `SELECT bucket_hour_utc, price, as_of 
         FROM price_observations 
         WHERE instrument = ? AND substr(bucket_hour_utc, 1, 10) >= ? AND substr(bucket_hour_utc, 1, 10) <= ? 
         ORDER BY bucket_hour_utc ASC`,
        instrument,
        startDateIso,
        endDateIso
      ).toArray();

      const unrolledByDate = new Map<string, Array<{ price: number; as_of: string }>>();
      for (const row of rawRows) {
        const date = row.bucket_hour_utc.slice(0, 10);
        if (!rollupDates.has(date)) {
          const list = unrolledByDate.get(date) || [];
          list.push({ price: row.price, as_of: row.as_of });
          unrolledByDate.set(date, list);
        }
      }

      for (const [date, obsList] of unrolledByDate.entries()) {
        const prices = obsList.map((o) => o.price);
        const open = obsList[0].price;
        const close = obsList[obsList.length - 1].price;
        const high = Math.max(...prices);
        const low = Math.min(...prices);
        points.push({
          timestamp: date,
          price: close,
          formatted: `$${close.toFixed(2)}`,
          as_of: obsList[obsList.length - 1].as_of,
          fetched_at: obsList[obsList.length - 1].as_of,
          open,
          high,
          low,
          close,
          sample_count: obsList.length,
          is_complete: obsList.length >= 20,
        });
      }

      points.sort((a, b) => a.timestamp.localeCompare(b.timestamp));
    }

    // Determine if history is partial relative to requested range
    const isPartial = collectionStartDate !== null && startWindowIso < collectionStartDate;

    let summary: HistorySummary | null = null;
    if (points.length > 0) {
      const firstPrice = points[0].open ?? points[0].price;
      const latestPrice = points[points.length - 1].close ?? points[points.length - 1].price;
      const changeAbs = Math.round((latestPrice - firstPrice) * 100) / 100;
      const changePct = firstPrice > 0
        ? Math.round(((latestPrice - firstPrice) / firstPrice) * 10000) / 100
        : 0;
      const high = Math.max(...points.map((p) => p.high ?? p.price));
      const low = Math.min(...points.map((p) => p.low ?? p.price));

      summary = {
        first_price: firstPrice,
        latest_price: latestPrice,
        change_absolute: changeAbs,
        change_percent: changePct,
        high,
        low,
      };
    }

    return {
      body: {
        status: points.length > 0 ? "success" : "empty",
        instrument,
        currency: "USD",
        unit: "USD / barrel",
        range,
        resolution,
        collection_start_date: collectionStartDate,
        earliest_timestamp: points.length > 0 ? points[0].timestamp : null,
        latest_timestamp: points.length > 0 ? points[points.length - 1].timestamp : null,
        count: points.length,
        points,
        summary,
        is_partial: isPartial,
        server_time: new Date(nowMs).toISOString(),
        message: points.length === 0
          ? "Historical data is accumulating. Showing empty history."
          : undefined,
      },
      status: 200,
    };
  }
}

