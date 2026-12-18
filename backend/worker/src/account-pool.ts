import { AccountHealthInfo, Env } from "./types";

export type QuarantineReason = "ACCOUNT_LIMIT" | "PROVIDER_QUOTA" | "RATE_LIMITED" | "INVALID_AUTH" | "DISABLED";

export interface AccountState {
  slot: number;
  key: string;
  usedToday: number;
  usedThisHour: number;
  usedThisMonth: number;
  maxQuota: number;
  maxHourlyQuota: number;
  maxMonthlyQuota: number;
  quarantinedUntil: number | null; // Unix timestamp ms, or null if active
  quarantineReason?: QuarantineReason;
  lastUsedAt: number | null;
}

export class AccountPoolManager {
  private accounts: AccountState[] = [];
  private lastResetDay: string = "";
  private lastResetHour: string = "";
  private lastResetMonth: string = "";
  private globalDailyBudget: number = 300;
  private globalMonthlyBudget: number = 3000;
  private automaticReserveBudget: number = 290;
  private manualBudgetCap: number = 10;
  private automaticUsedToday: number = 0;
  private manualUsedToday: number = 0;
  private totalUsedThisMonth: number = 0;
  private defaultAccountQuota: number = 300;
  private defaultHourlyQuota: number = 100;
  private defaultMonthlyQuota: number = 3000;
  private providerRateLimitedUntil: number = 0;
  private nowProvider: () => Date = () => new Date();

  constructor(env: Env) {
    this.initFromEnv(env);
  }

  public initFromEnv(env: Env): void {
    this.accounts = [];
    this.defaultHourlyQuota = parseInt(env.MAX_HOURLY_QUOTA_PER_ACCOUNT || "100", 10);
    this.defaultAccountQuota = parseInt(env.MAX_DAILY_QUOTA_PER_ACCOUNT || "300", 10);
    this.defaultMonthlyQuota = parseInt(env.MAX_MONTHLY_QUOTA_PER_ACCOUNT || "3000", 10);
    this.globalDailyBudget = parseInt(env.GLOBAL_DAILY_BUDGET || "300", 10);
    this.globalMonthlyBudget = parseInt(env.GLOBAL_MONTHLY_BUDGET || "3000", 10);
    this.automaticReserveBudget = parseInt(env.AUTOMATIC_RESERVE_BUDGET || "290", 10);
    this.manualBudgetCap = parseInt(
      env.MANUAL_BUDGET_CAP || String(Math.max(0, this.globalDailyBudget - this.automaticReserveBudget)),
      10
    );

    const keys = [
      env.TICKERLAYER_API_KEY_1,
      env.TICKERLAYER_API_KEY_2,
      env.TICKERLAYER_API_KEY_3,
      env.TICKERLAYER_API_KEY_4,
      env.TICKERLAYER_API_KEY_5,
    ];

    keys.forEach((key, index) => {
      const slot = index + 1;
      const trimmed = key ? key.trim() : "";
      if (trimmed.length > 0) {
        this.accounts.push({
          slot,
          key: trimmed,
          usedToday: 0,
          usedThisHour: 0,
          usedThisMonth: 0,
          maxQuota: this.defaultAccountQuota,
          maxHourlyQuota: this.defaultHourlyQuota,
          maxMonthlyQuota: this.defaultMonthlyQuota,
          quarantinedUntil: null,
          lastUsedAt: null,
        });
      }
    });

    this.checkDayReset();
  }

  private getUtcHourString(now: Date = new Date()): string {
    return now.toISOString().slice(0, 13);
  }

  private getUtcDayString(now: Date = new Date()): string {
    return now.toISOString().slice(0, 10);
  }

  private getUtcMonthString(now: Date = new Date()): string {
    return now.toISOString().slice(0, 7);
  }

  public setNowProvider(provider: () => Date): void {
    this.nowProvider = provider;
  }

  /**
   * Resets hourly, daily, and monthly counters when the corresponding UTC boundaries advance.
   * Internal ACCOUNT_LIMIT quarantines clear at UTC day reset; provider-side quarantines stay intact.
   */
  public checkDayReset(now: Date = this.nowProvider()): void {
    const currentHour = this.getUtcHourString(now);
    if (this.lastResetHour !== currentHour) {
      this.lastResetHour = currentHour;
      for (const acc of this.accounts) {
        acc.usedThisHour = 0;
      }
    }

    const currentMonth = this.getUtcMonthString(now);
    if (this.lastResetMonth !== currentMonth) {
      this.lastResetMonth = currentMonth;
      this.totalUsedThisMonth = 0;
      for (const acc of this.accounts) {
        acc.usedThisMonth = 0;
      }
    }

    const currentDay = this.getUtcDayString(now);
    if (this.lastResetDay !== currentDay) {
      this.lastResetDay = currentDay;
      this.automaticUsedToday = 0;
      this.manualUsedToday = 0;
      for (const acc of this.accounts) {
        acc.usedToday = 0;
        if (acc.quarantineReason === "ACCOUNT_LIMIT") {
          acc.quarantinedUntil = null;
          delete acc.quarantineReason;
        }
      }
    }
  }

  /**
   * Returns total requests consumed across all accounts today.
   */
  public getTotalUsedToday(nowMs?: number): number {
    this.checkDayReset(nowMs !== undefined ? new Date(nowMs) : this.nowProvider());
    return this.automaticUsedToday + this.manualUsedToday;
  }

  public getAutomaticUsedToday(nowMs?: number): number {
    this.checkDayReset(nowMs !== undefined ? new Date(nowMs) : this.nowProvider());
    return this.automaticUsedToday;
  }

  public getManualUsedToday(nowMs?: number): number {
    this.checkDayReset(nowMs !== undefined ? new Date(nowMs) : this.nowProvider());
    return this.manualUsedToday;
  }

  public getAutomaticReserveBudget(): number {
    return this.automaticReserveBudget;
  }

  public getManualBudgetCap(): number {
    return this.manualBudgetCap;
  }

  public getGlobalDailyBudget(): number {
    return this.globalDailyBudget;
  }

  public getTotalUsedThisMonth(nowMs?: number): number {
    this.checkDayReset(nowMs !== undefined ? new Date(nowMs) : this.nowProvider());
    return this.totalUsedThisMonth;
  }

  public getGlobalMonthlyBudget(): number {
    return this.globalMonthlyBudget;
  }

  public isGlobalMonthlyBudgetExhausted(nowMs?: number): boolean {
    this.checkDayReset(nowMs !== undefined ? new Date(nowMs) : this.nowProvider());
    return this.totalUsedThisMonth >= this.globalMonthlyBudget;
  }

  /** Returns the earliest known time at which any account can be selected. */
  public getNextEligibleAtMs(
    nowMs: number,
    requestClass: "automatic" | "manual"
  ): number | null {
    if (this.isGlobalMonthlyBudgetExhausted(nowMs)) {
      const nextUtcMonth = new Date(nowMs);
      nextUtcMonth.setUTCFullYear(nextUtcMonth.getUTCFullYear(), nextUtcMonth.getUTCMonth() + 1, 1);
      nextUtcMonth.setUTCHours(0, 0, 0, 0);
      return nextUtcMonth.getTime();
    }
    if (this.isBudgetExhaustedFor(requestClass, nowMs)) {
      const nextUtcDay = new Date(nowMs);
      nextUtcDay.setUTCHours(24, 0, 0, 0);
      return nextUtcDay.getTime();
    }

    const nextUtcHour = new Date(nowMs);
    nextUtcHour.setUTCHours(nextUtcHour.getUTCHours() + 1, 0, 0, 0);
    const hourlyResetAt = nextUtcHour.getTime();
    const nextUtcDay = new Date(nowMs);
    nextUtcDay.setUTCHours(24, 0, 0, 0);
    const dailyResetAt = nextUtcDay.getTime();
    const nextUtcMonth = new Date(nowMs);
    nextUtcMonth.setUTCFullYear(nextUtcMonth.getUTCFullYear(), nextUtcMonth.getUTCMonth() + 1, 1);
    nextUtcMonth.setUTCHours(0, 0, 0, 0);
    const monthlyResetAt = nextUtcMonth.getTime();
    const sharedCooldownAt = Math.max(nowMs, this.providerRateLimitedUntil);
    let earliest = Number.POSITIVE_INFINITY;

    for (const account of this.accounts) {
      if (account.quarantineReason === "INVALID_AUTH" || account.quarantineReason === "DISABLED") continue;
      if (account.quarantineReason === "PROVIDER_QUOTA" && account.quarantinedUntil === null) continue;

      let eligibleAt = Math.max(nowMs, account.quarantinedUntil ?? nowMs, sharedCooldownAt);
      if (account.usedThisHour >= account.maxHourlyQuota) {
        eligibleAt = Math.max(eligibleAt, hourlyResetAt);
      }
      if (account.usedToday >= account.maxQuota) {
        eligibleAt = Math.max(eligibleAt, dailyResetAt);
      }
      if (account.usedThisMonth >= account.maxMonthlyQuota) {
        eligibleAt = Math.max(eligibleAt, monthlyResetAt);
      }
      earliest = Math.min(earliest, eligibleAt);
    }

    return Number.isFinite(earliest) ? earliest : null;
  }

  /**
   * Checks whether the global daily budget has been reached.
   */
  public isGlobalBudgetExhausted(nowMs?: number): boolean {
    return this.getTotalUsedToday(nowMs) >= this.globalDailyBudget;
  }

  /**
   * Manual requests are strictly capped to the manual allocation (10 max for operator recovery)
   * to guarantee the 290-request automatic reserve remains untouched.
   */
  public isManualBudgetExhausted(nowMs?: number): boolean {
    this.checkDayReset(nowMs !== undefined ? new Date(nowMs) : this.nowProvider());
    return this.manualUsedToday >= this.manualBudgetCap || this.isGlobalBudgetExhausted(nowMs) || this.isGlobalMonthlyBudgetExhausted(nowMs);
  }

  /**
   * Automatic requests may consume the protected automatic reserve (290)
   * plus any unused operator allowance up to the global daily (300) and monthly (3000) ceilings.
   */
  public isAutomaticBudgetExhausted(nowMs?: number): boolean {
    this.checkDayReset(nowMs !== undefined ? new Date(nowMs) : this.nowProvider());
    return this.isGlobalBudgetExhausted(nowMs) || this.isGlobalMonthlyBudgetExhausted(nowMs);
  }

  public isBudgetExhaustedFor(requestClass: "automatic" | "manual", nowMs?: number): boolean {
    if (requestClass === "manual") {
      return this.isManualBudgetExhausted(nowMs);
    }
    return this.isAutomaticBudgetExhausted(nowMs);
  }

  public markProviderRateLimited(untilMs: number): void {
    this.providerRateLimitedUntil = Math.max(this.providerRateLimitedUntil, untilMs);
  }

  public clearExpiredProviderRateLimit(nowMs: number): boolean {
    if (this.providerRateLimitedUntil > 0 && nowMs >= this.providerRateLimitedUntil) {
      this.providerRateLimitedUntil = 0;
      return true;
    }
    return false;
  }

  public getProviderRateLimitedUntil(): number {
    return this.providerRateLimitedUntil;
  }

  /**
   * Selects the next eligible account using least-used, then oldest-used strategy.
   * Returns null if no eligible account is available or budget for this request class is exhausted.
   */
  public selectEligibleAccount(
    nowMs: number = this.nowProvider().getTime(),
    requestClass: "automatic" | "manual" = "automatic",
    requestedSlot?: number
  ): AccountState | null {
    this.checkDayReset(new Date(nowMs));

    if (nowMs < this.providerRateLimitedUntil) return null;

    if (this.isBudgetExhaustedFor(requestClass, nowMs)) {
      return null;
    }

    const eligible = this.accounts.filter((acc) => {
      if (requestedSlot !== undefined && acc.slot !== requestedSlot) return false;
      // Check permanent or temporary quarantine
      if (acc.quarantineReason === "INVALID_AUTH") {
        return false;
      }
      if (acc.quarantineReason === "PROVIDER_QUOTA" && acc.quarantinedUntil === null) {
        return false;
      }
      if (acc.quarantinedUntil !== null && nowMs < acc.quarantinedUntil) {
        return false;
      }
      // If temporary quarantine period has passed, restore
      if (acc.quarantinedUntil !== null && nowMs >= acc.quarantinedUntil) {
        acc.quarantinedUntil = null;
        delete acc.quarantineReason;
      }
      // Check per-account hourly, daily, and monthly quotas
      if (acc.usedThisHour >= acc.maxHourlyQuota) {
        return false;
      }
      if (acc.usedToday >= acc.maxQuota) {
        return false;
      }
      if (acc.usedThisMonth >= acc.maxMonthlyQuota) {
        return false;
      }
      return true;
    });

    this.clearExpiredProviderRateLimit(nowMs);

    if (eligible.length === 0) {
      return null;
    }

    // Failover-first selection: keep using the lowest configured healthy slot rather than
    // load-splitting across keys; secondary slots are used strictly for authorized failover.
    eligible.sort((a, b) => a.slot - b.slot);

    return eligible[0];
  }

  /**
   * Records an upstream request made by an account and attributes it to the
   * correct daily budget class (automatic reserve vs manual allocation).
   */
  public recordRequest(
    slot: number,
    requestClass: "automatic" | "manual" = "automatic",
    nowMs: number = Date.now()
  ): void {
    this.checkDayReset(new Date(nowMs));
    const acc = this.accounts.find((a) => a.slot === slot);
    if (acc) {
      acc.usedToday++;
      acc.usedThisHour++;
      acc.usedThisMonth++;
      this.totalUsedThisMonth++;
      acc.lastUsedAt = nowMs;
      if (requestClass === "manual") {
        this.manualUsedToday++;
      } else {
        this.automaticUsedToday++;
      }
      if (acc.usedToday >= acc.maxQuota) {
        acc.quarantineReason = "ACCOUNT_LIMIT";
        // Quarantined until end of current UTC day
        const tomorrowUtc = new Date(nowMs);
        tomorrowUtc.setUTCHours(24, 0, 0, 0);
        acc.quarantinedUntil = tomorrowUtc.getTime();
      }
    }
  }

  /**
   * Quarantine an account for a provider-side quota restriction. Without a
   * provider reset timestamp it remains quarantined; internal UTC resets must
   * never imply that the provider has restored this credential's allowance.
   */
  public markExhausted(slot: number, resetTimestampMs?: number, nowMs: number = Date.now()): void {
    const acc = this.accounts.find((a) => a.slot === slot);
    if (acc) {
      acc.quarantineReason = "PROVIDER_QUOTA";
      if (resetTimestampMs && resetTimestampMs > nowMs) {
        acc.quarantinedUntil = resetTimestampMs;
      } else {
        acc.quarantinedUntil = null;
      }
    }
  }

  /**
   * Mark an account rate-limited (HTTP 429).
   */
  public markRateLimited(slot: number, cooldownSeconds: number = 60, nowMs: number = Date.now(), resetTimestampMs?: number): void {
    const acc = this.accounts.find((a) => a.slot === slot);
    if (acc) {
      acc.quarantineReason = "RATE_LIMITED";
      acc.quarantinedUntil = resetTimestampMs && resetTimestampMs > nowMs
        ? resetTimestampMs
        : nowMs + cooldownSeconds * 1000;
    }
  }

  /**
   * Mark an account with invalid credentials (HTTP 401/403).
   * Permanently quarantines until configuration restart.
   */
  public markInvalidAuth(slot: number): void {
    const acc = this.accounts.find((a) => a.slot === slot);
    if (acc) {
      acc.quarantineReason = "INVALID_AUTH";
      acc.quarantinedUntil = Number.MAX_SAFE_INTEGER;
    }
  }

  public getAccountsCount(): number {
    return this.accounts.length;
  }

  public getActiveAccountsCount(nowMs: number = this.nowProvider().getTime()): number {
    if (nowMs < this.providerRateLimitedUntil) return 0;
    if (this.isGlobalMonthlyBudgetExhausted(nowMs)) return 0;
    return this.accounts.filter((acc) => {
      if (acc.quarantineReason === "INVALID_AUTH") return false;
      if (acc.quarantineReason === "PROVIDER_QUOTA" && acc.quarantinedUntil === null) return false;
      if (acc.quarantinedUntil !== null && nowMs < acc.quarantinedUntil) return false;
      if (acc.quarantinedUntil !== null && nowMs >= acc.quarantinedUntil) {
        acc.quarantinedUntil = null;
        delete acc.quarantineReason;
      }
      if (acc.usedThisHour >= acc.maxHourlyQuota) return false;
      if (acc.usedToday >= acc.maxQuota) return false;
      if (acc.usedThisMonth >= acc.maxMonthlyQuota) return false;
      return true;
    }).length;
  }

  /**
   * Generates sanitized health information without exposing raw keys.
   */
  public getSanitizedHealth(nowMs: number = Date.now()): AccountHealthInfo[] {
    const providerCoolingDown = nowMs < this.providerRateLimitedUntil;
    return [1, 2, 3, 4, 5].map((slot) => {
      const acc = this.accounts.find((a) => a.slot === slot);
      if (!acc) {
        return {
          slot,
          configured: false,
          active: false,
          used_today: 0,
          remaining_estimate: 0,
        };
      }
      const isActive =
        !providerCoolingDown &&
        acc.quarantineReason !== "INVALID_AUTH" &&
        !(acc.quarantineReason === "PROVIDER_QUOTA" && acc.quarantinedUntil === null) &&
        !(acc.quarantinedUntil !== null && nowMs < acc.quarantinedUntil) &&
        acc.usedThisHour < acc.maxHourlyQuota &&
        acc.usedToday < acc.maxQuota &&
        acc.usedThisMonth < acc.maxMonthlyQuota;

      if (acc.quarantinedUntil !== null && nowMs >= acc.quarantinedUntil) {
        acc.quarantinedUntil = null;
        delete acc.quarantineReason;
      }

      const remainingDaily = Math.max(0, acc.maxQuota - acc.usedToday);
      const remainingHourly = Math.max(0, acc.maxHourlyQuota - acc.usedThisHour);
      const remainingMonthly = Math.max(0, acc.maxMonthlyQuota - acc.usedThisMonth);

      return {
        slot,
        configured: true,
        active: isActive,
        used_today: acc.usedToday,
        remaining_estimate: Math.min(remainingDaily, remainingHourly, remainingMonthly),
        used_this_hour: acc.usedThisHour,
        used_this_month: acc.usedThisMonth,
        quarantine_reason: acc.quarantineReason,
      };
    });
  }

  public hydrate(
    persistedAccounts: Array<{
      slot: number;
      usedToday: number;
      lastUsedAt: number | null;
      quarantinedUntil: number | null;
      quarantineReason?: QuarantineReason;
    }>,
    lastResetDay?: string,
    usageStats?: {
      automaticUsedToday?: number;
      manualUsedToday?: number;
      providerRateLimitedUntil?: number;
      lastResetHour?: string;
      lastResetMonth?: string;
      hourlyUsageBySlot?: Record<string, number>;
      monthlyUsageBySlot?: Record<string, number>;
      totalUsedThisMonth?: number;
    }
  ): void {
    if (lastResetDay !== undefined) {
      this.lastResetDay = lastResetDay;
    }
    if (usageStats?.lastResetHour !== undefined) {
      this.lastResetHour = usageStats.lastResetHour;
    }
    if (usageStats?.lastResetMonth !== undefined) {
      this.lastResetMonth = usageStats.lastResetMonth;
    }
    if (usageStats?.automaticUsedToday !== undefined) {
      this.automaticUsedToday = usageStats.automaticUsedToday;
    }
    if (usageStats?.manualUsedToday !== undefined) {
      this.manualUsedToday = usageStats.manualUsedToday;
    }
    if (usageStats?.providerRateLimitedUntil !== undefined) {
      this.providerRateLimitedUntil = usageStats.providerRateLimitedUntil;
    }
    if (usageStats?.totalUsedThisMonth !== undefined && Number.isSafeInteger(usageStats.totalUsedThisMonth) && usageStats.totalUsedThisMonth >= 0) {
      this.totalUsedThisMonth = usageStats.totalUsedThisMonth;
    }
    for (const acc of this.accounts) {
      const hourlyCount = usageStats?.hourlyUsageBySlot?.[String(acc.slot)];
      if (typeof hourlyCount === "number" && Number.isSafeInteger(hourlyCount) && hourlyCount >= 0) {
        acc.usedThisHour = hourlyCount;
      }
      const monthlyCount = usageStats?.monthlyUsageBySlot?.[String(acc.slot)];
      if (typeof monthlyCount === "number" && Number.isSafeInteger(monthlyCount) && monthlyCount >= 0) {
        acc.usedThisMonth = monthlyCount;
      }
    }
    for (const p of persistedAccounts) {
      const acc = this.accounts.find((a) => a.slot === p.slot);
      if (acc) {
        acc.usedToday = p.usedToday;
        acc.lastUsedAt = p.lastUsedAt;
        acc.quarantinedUntil = p.quarantinedUntil;
        // Older versions used EXHAUSTED for both the internal per-key cap and
        // provider-side quota responses. A slot already at its configured
        // local cap is safely identifiable as internal; other legacy entries
        // remain provider-quarantined until their recorded expiry.
        acc.quarantineReason = (p.quarantineReason as string) === "EXHAUSTED"
          ? (p.usedToday >= acc.maxQuota ? "ACCOUNT_LIMIT" : "PROVIDER_QUOTA")
          : p.quarantineReason;
      }
    }
  }

  public dump(): {
    accounts: AccountState[];
    lastResetDay: string;
    lastResetHour: string;
    lastResetMonth: string;
    automaticUsedToday: number;
    manualUsedToday: number;
    totalUsedThisMonth: number;
    providerRateLimitedUntil: number;
    hourlyUsageBySlot: Record<string, number>;
    monthlyUsageBySlot: Record<string, number>;
  } {
    const hourlyUsageBySlot: Record<string, number> = {};
    const monthlyUsageBySlot: Record<string, number> = {};
    for (const a of this.accounts) {
      hourlyUsageBySlot[String(a.slot)] = a.usedThisHour;
      monthlyUsageBySlot[String(a.slot)] = a.usedThisMonth;
    }
    return {
      accounts: this.accounts.map((a) => ({ ...a })),
      lastResetDay: this.lastResetDay,
      lastResetHour: this.lastResetHour,
      lastResetMonth: this.lastResetMonth,
      automaticUsedToday: this.automaticUsedToday,
      manualUsedToday: this.manualUsedToday,
      totalUsedThisMonth: this.totalUsedThisMonth,
      providerRateLimitedUntil: this.providerRateLimitedUntil,
      hourlyUsageBySlot,
      monthlyUsageBySlot,
    };
  }

  public getLastResetDay(): string {
    return this.lastResetDay;
  }

  public setLastResetDay(day: string): void {
    this.lastResetDay = day;
  }
}
