import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HawklyxCoordinator } from "../src/coordinator";
import { Env } from "../src/types";
import {
  createMockDurableObjectState,
  MockSqlStorageEngine,
  sampleValidPriceResponse,
} from "./test-helpers";

describe("HawklyxCoordinator Durable Object", () => {
  let mockEnv: Env;
  let storageEngine: MockSqlStorageEngine;

  beforeEach(() => {
    vi.restoreAllMocks();
    vi.useFakeTimers({ toFake: ["Date"] });
    // Default test fixture: Wednesday 14:00 UTC (active trading window)
    vi.setSystemTime(new Date("2026-10-14T14:00:00Z"));

    storageEngine = new MockSqlStorageEngine();
    mockEnv = {
      TICKERLAYER_API_KEY_1: "key_alpha",
      TICKERLAYER_API_KEY_2: "key_beta",
      DEFAULT_UPSTREAM_INTERVAL_MINUTES: "15",
      MANUAL_REFRESH_COOLDOWN_SECONDS: "180",
      MAX_DAILY_QUOTA_PER_ACCOUNT: "50",
      GLOBAL_DAILY_BUDGET: "250",
      AUTOMATIC_RESERVE_BUDGET: "110",
      MANUAL_BUDGET_CAP: "140",
      PRICE_SANITY_MIN: "10",
      PRICE_SANITY_MAX: "250",
    };
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("coalesces concurrent requests so only a single upstream fetch occurs", async () => {
    let upstreamCallCount = 0;
    const originalFetch = globalThis.fetch;
    globalThis.fetch = vi.fn().mockImplementation(async () => {
      upstreamCallCount++;
      // Simulate small latency
      await new Promise((r) => setTimeout(r, 40));
      return new Response(JSON.stringify(sampleValidPriceResponse(84.5)), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    });

    try {
      const state = createMockDurableObjectState(storageEngine);
      const coordinator = new HawklyxCoordinator(state, mockEnv);

      // Fire 5 simultaneous requests concurrently
      const results = await Promise.all([
        coordinator.handlePriceRequest(),
        coordinator.handlePriceRequest(),
        coordinator.handlePriceRequest(),
        coordinator.handlePriceRequest(),
        coordinator.handlePriceRequest(),
      ]);

      // Exactly ONE upstream call was made
      expect(upstreamCallCount).toBe(1);

      // All 5 callers received identical valid results
      for (const res of results) {
        expect(res.status).toBe(200);
        expect(res.body.status).toBe("fresh");
        expect(res.body.data?.price).toBe(84.5);
      }

      // Quota incremented by exactly 1
      const health = await coordinator.getHealth();
      expect(health.total_requests_today).toBe(1);
      expect([...storageEngine.accountUsage.values()].reduce((total, account) => total + account.used_today, 0)).toBe(health.total_requests_today);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it("survives isolate restart: recovers cache, quota, and cooldown from SQLite", async () => {
    const originalFetch = globalThis.fetch;
    globalThis.fetch = vi.fn().mockResolvedValue(
      new Response(JSON.stringify(sampleValidPriceResponse(82.25)), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      })
    );

    try {
      // Instance 1: runs, makes upstream call, writes to persistent storage
      const state1 = createMockDurableObjectState(storageEngine);
      const coordinator1 = new HawklyxCoordinator(state1, mockEnv);
      const firstRes = await coordinator1.handlePriceRequest();
      expect(firstRes.body.status).toBe("fresh");
      expect(firstRes.body.data?.price).toBe(82.25);

      const health1 = await coordinator1.getHealth();
      expect(health1.total_requests_today).toBe(1);

      // Verify records in persistent SQLite mock
      expect(storageEngine.observations.has("last_known_good")).toBe(true);
      expect(storageEngine.systemState.has("last_upstream_attempt_ms")).toBe(true);
      expect(storageEngine.accountUsage.get(1)?.used_today).toBe(1);
      expect(Number(storageEngine.systemState.get("automatic_used_today")) + Number(storageEngine.systemState.get("manual_used_today")))
        .toBe([...storageEngine.accountUsage.values()].reduce((total, account) => total + account.used_today, 0));

      // Simulate Isolate crash / restart: coordinator1 is garbage collected
      // Coordinator 2 starts up using the EXACT SAME storage engine
      globalThis.fetch = vi.fn().mockRejectedValue(new Error("Should not be called if cache recovered!"));

      const state2 = createMockDurableObjectState(storageEngine);
      const coordinator2 = new HawklyxCoordinator(state2, mockEnv);

      // Coordinator 2 should immediately serve cached observation without calling fetch
      const recoveredRes = await coordinator2.handlePriceRequest();
      expect(recoveredRes.status).toBe(200);
      expect(recoveredRes.body.status).toBe("fresh");
      expect(recoveredRes.body.data?.price).toBe(82.25);

      const health2 = await coordinator2.getHealth();
      expect(health2.total_requests_today).toBe(1);
      expect(health2.has_cached_observation).toBe(true);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it("preserves last-known-good price and does not overwrite it with stale or synthetic responses", async () => {
    const originalFetch = globalThis.fetch;

    try {
      // 1. Initial valid, non-stale, non-synthetic observation
      globalThis.fetch = vi.fn().mockResolvedValue(
        new Response(JSON.stringify(sampleValidPriceResponse(86.5)), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        })
      );

      const state = createMockDurableObjectState(storageEngine);
      const coordinator = new HawklyxCoordinator(state, mockEnv);

      const res1 = await coordinator.handlePriceRequest();
      expect(res1.body.status).toBe("fresh");
      expect(res1.body.data?.price).toBe(86.5);

      // 2. Upstream returns an older source timestamp than cached lastKnownGood
      globalThis.fetch = vi.fn().mockResolvedValue(
        new Response(JSON.stringify(sampleValidPriceResponse(70.0, "2026-10-14T12:00:00Z")), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        })
      );

      // Force a refresh (bypassing cooldown by resetting attempt timestamp for testing)
      storageEngine.systemState.set("last_upstream_attempt_ms", "0");
      const stateAfterStale = createMockDurableObjectState(storageEngine);
      const coordinatorStale = new HawklyxCoordinator(stateAfterStale, mockEnv);

      const res2 = await coordinatorStale.handlePriceRequest({ force: true });
      expect(res2.body.status).toBe("stale");
      // The last known-good observation (86.5) was preserved!
      expect(res2.body.data?.price).toBe(86.5);
      expect(res2.body.message).toContain("older source timestamp");

      // 3. Upstream completely fails now: verify fallback serves the preserved 86.5
      globalThis.fetch = vi.fn().mockRejectedValue(new Error("Network completely down"));
      storageEngine.systemState.set("last_upstream_attempt_ms", "0");
      const stateAfterFail = createMockDurableObjectState(storageEngine);
      const coordinatorFail = new HawklyxCoordinator(stateAfterFail, mockEnv);

      const res3 = await coordinatorFail.handlePriceRequest({ force: true });
      expect(res3.status).toBe(200);
      expect(res3.body.status).toBe("provider_unavailable");
      expect(res3.body.data?.price).toBe(86.5);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it("strictly enforces 3-minute cooldown on forced and ordinary requests", async () => {
    let callCount = 0;
    const originalFetch = globalThis.fetch;
    globalThis.fetch = vi.fn().mockImplementation(async () => {
      callCount++;
      return new Response(JSON.stringify(sampleValidPriceResponse(80.0)), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    });

    try {
      const state = createMockDurableObjectState(storageEngine);
      const coordinator = new HawklyxCoordinator(state, mockEnv);

      // Call 1: cold cache -> calls upstream
      await coordinator.handlePriceRequest();
      expect(callCount).toBe(1);

      // Call 2: Forced refresh immediately within cooldown window
      const forcedRes = await coordinator.handlePriceRequest({ force: true });
      expect(callCount).toBe(1); // Blocked by cooldown!
      expect(forcedRes.body.message).toContain("Manual refresh is cooling down");
      expect(forcedRes.body.data?.price).toBe(80.0);

      // Call 3: Non-forced request while upstream is in cooldown
      const nonForcedRes = await coordinator.handlePriceRequest({ force: false });
      expect(callCount).toBe(1); // Served from cache!
      expect(nonForcedRes.body.status).toBe("fresh");
      expect(nonForcedRes.body.data?.price).toBe(80.0);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it("rotates accounts properly on 401/403 (quarantine) and 402 (quota limit)", async () => {
    const originalFetch = globalThis.fetch;
    let attempt = 0;

    globalThis.fetch = vi.fn().mockImplementation(async (url, init: any) => {
      attempt++;
      const auth = init.headers["x-api-key"];
      if (auth.includes("key_alpha")) {
        // First account returns 401 Unauthorized
        return new Response(JSON.stringify({ status: "error", error: "Unauthorized" }), { status: 401 });
      }
      if (auth.includes("key_beta")) {
        // Second account returns valid data
        return new Response(JSON.stringify(sampleValidPriceResponse(83.1)), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      return new Response(JSON.stringify({ status: "error" }), { status: 500 });
    });

    try {
      const state = createMockDurableObjectState(storageEngine);
      const coordinator = new HawklyxCoordinator(state, mockEnv);

      const res = await coordinator.handlePriceRequest();
      expect(res.status).toBe(200);
      expect(res.body.status).toBe("fresh");
      expect(res.body.data?.price).toBe(83.1);

      // Account 1 (key_alpha) is quarantined as INVALID_AUTH
      const health = await coordinator.getHealth();
      expect(health.configured_accounts).toBe(2);
      expect(health.active_accounts).toBe(1);
      expect(health.accounts[0].active).toBe(false);
      expect(health.accounts[0].quarantine_reason).toBe("INVALID_AUTH");
      expect(health.accounts[1].active).toBe(true);

      // Next request will select Account 2 directly, not attempting Account 1
      attempt = 0;
      storageEngine.systemState.set("last_upstream_attempt_ms", "0");
      const state2 = createMockDurableObjectState(storageEngine);
      const coordinator2 = new HawklyxCoordinator(state2, mockEnv);
      await coordinator2.handlePriceRequest({ force: true });

      // Only Account 2 was called (attempt === 1)
      expect(attempt).toBe(1);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it("does not fan a provider 429 out across every credential in one refresh", async () => {
    const originalFetch = globalThis.fetch;
    globalThis.fetch = vi.fn().mockResolvedValue(new Response(JSON.stringify({ error: "rate limited" }), {
      status: 429,
      headers: { "Retry-After": "300" },
    }));
    try {
      const state = createMockDurableObjectState(storageEngine);
      const env = { ...mockEnv, TICKERLAYER_API_KEY_3: "key_gamma", TICKERLAYER_API_KEY_4: "key_delta", TICKERLAYER_API_KEY_5: "key_epsilon" };
      const coordinator = new HawklyxCoordinator(state, env);
      const result = await coordinator.handlePriceRequest({ force: true });
      expect(result.body.status).toBe("no_data");
      expect(result.status).toBe(503);
      expect(globalThis.fetch).toHaveBeenCalledTimes(1);
      const health = await coordinator.getHealth();
      expect(health.active_accounts).toBe(0);
      expect(health.accounts[0].quarantine_reason).toBe("RATE_LIMITED");
      expect(storageEngine.systemState.get("provider_rate_limited_until")).toBe(String(Date.parse("2026-10-14T14:05:00Z")));
      expect(storageEngine.accountUsage.get(1)?.used_today).toBe(1);
      expect(Number(storageEngine.systemState.get("automatic_used_today")) + Number(storageEngine.systemState.get("manual_used_today"))).toBe(1);

      // A new DO instance reloads the shared cooldown; after it expires, the
      // configured keys become eligible again without clearing durable state.
      const restored = new HawklyxCoordinator(createMockDurableObjectState(storageEngine), env);
      vi.setSystemTime(new Date("2026-10-14T14:05:01Z"));
      restored.setNowProvider(() => Date.now());
      globalThis.fetch = vi.fn().mockResolvedValue(new Response(JSON.stringify(sampleValidPriceResponse(84.2)), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }));
      await expect(restored.handlePriceRequest({ force: true })).resolves.toMatchObject({ body: { status: "fresh" } });
      expect(globalThis.fetch).toHaveBeenCalledTimes(1);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it("enforces global daily budget and returns quota_exhausted without leaking secrets", async () => {
    const originalFetch = globalThis.fetch;
    globalThis.fetch = vi.fn().mockResolvedValue(
      new Response(JSON.stringify(sampleValidPriceResponse(81.0)), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      })
    );

    try {
      const tightEnv: Env = {
        ...mockEnv,
        GLOBAL_DAILY_BUDGET: "2",
        AUTOMATIC_RESERVE_BUDGET: "1",
        MANUAL_BUDGET_CAP: "1",
      };

      const state = createMockDurableObjectState(storageEngine);
      const coordinator = new HawklyxCoordinator(state, tightEnv);

      // 1st request -> success
      await coordinator.handlePriceRequest();

      // Reset cooldown timestamp for testing
      storageEngine.systemState.set("last_upstream_attempt_ms", "0");
      const state2 = createMockDurableObjectState(storageEngine);
      const coordinator2 = new HawklyxCoordinator(state2, tightEnv);
      await coordinator2.handlePriceRequest({ force: true });

      // Now 2 requests have been consumed, reaching the daily budget
      const health = await coordinator2.getHealth();
      expect(health.total_requests_today).toBe(2);
      expect(health.status).toBe("exhausted");

      // 3rd request should fail fast with quota_exhausted and preserve last price
      storageEngine.systemState.set("last_upstream_attempt_ms", "0");
      const state3 = createMockDurableObjectState(storageEngine);
      const coordinator3 = new HawklyxCoordinator(state3, tightEnv);

      const res3 = await coordinator3.handlePriceRequest({ force: true });
      expect(res3.status).toBe(200);
      expect(res3.body.status).toBe("quota_exhausted");
      expect(res3.body.data?.price).toBe(81.0);
      expect(res3.body.message.toLowerCase()).toMatch(/quota|limit/);

      // Verify no secrets leaked in response or health
      const serialized = JSON.stringify(res3) + JSON.stringify(health);
      expect(serialized).not.toContain("key_alpha");
      expect(serialized).not.toContain("key_beta");
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it("handles UTC day reset correctly across SQLite storage", async () => {
    const state = createMockDurableObjectState(storageEngine);
    // Seed storage with yesterday's usage
    storageEngine.systemState.set("last_reset_day", "2020-01-01");
    storageEngine.systemState.set("automatic_used_today", "8");
    storageEngine.systemState.set("manual_used_today", "2");
    storageEngine.systemState.set("provider_rate_limited_until", String(Date.now() + 600_000));
    storageEngine.accountUsage.set(1, {
      slot: 1,
      used_today: 45,
      last_used_at: Date.now() - 100000,
      quarantined_until: Date.now() + 500000,
      quarantine_reason: "ACCOUNT_LIMIT",
    });

    const coordinator = new HawklyxCoordinator(state, mockEnv);
    const health = await coordinator.getHealth();

    // After loading with a new UTC date, used_today is reset and EXHAUSTED quarantine cleared
    expect(health.total_requests_today).toBe(0);
    expect(health.accounts[0].used_today).toBe(0);
    // The reset restores internal usage, while the still-active shared
    // provider cooldown correctly keeps every slot unavailable.
    expect(health.active_accounts).toBe(0);
    expect(health.accounts[0].active).toBe(false);
    expect(storageEngine.systemState.get("automatic_used_today")).toBe("0");
    expect(storageEngine.systemState.get("manual_used_today")).toBe("0");
    expect(storageEngine.systemState.get("provider_rate_limited_until")).toBe(String(Date.now() + 600_000));
    expect(storageEngine.systemState.get("last_reset_day")).toBe(new Date().toISOString().slice(0, 10));
  });

  it("resets production-shaped exhausted state when the persisted UTC day is missing", async () => {
    vi.setSystemTime(new Date("2026-10-27T14:00:00Z"));
    storageEngine.systemState.delete("last_reset_day");
    storageEngine.systemState.set("automatic_used_today", "213");
    storageEngine.systemState.set("manual_used_today", "21");
    storageEngine.systemState.set("last_successful_fetch_ms", String(Date.parse("2026-10-22T23:45:53.817Z")));
    storageEngine.systemState.set("last_upstream_attempt_ms", "0");
    for (const slot of [1, 2, 3, 4, 5]) {
      storageEngine.accountUsage.set(slot, {
        slot,
        used_today: 50,
        last_used_at: Date.parse("2026-10-22T23:45:53.817Z"),
        quarantined_until: Date.parse("2026-10-23T00:00:00.000Z"),
        quarantine_reason: "ACCOUNT_LIMIT",
      });
    }
    storageEngine.observations.set("last_known_good", {
      key: "last_known_good",
      data: JSON.stringify({
        code: "BRENT_CRUDE_USD",
        name: "Brent Crude Oil",
        price: 80.25,
        currency: "USD",
        unit: "USD / barrel",
        formatted: "$80.25",
        as_of: "2026-10-18T09:55:00Z",
        collected_at: null,
        created_at: null,
        fetched_at: "2026-10-18T10:00:00Z",
        is_stale: false,
        is_synthetic: false,
        source: "Market Data",
      }),
      updated_at: Date.parse("2026-10-22T23:45:53.817Z"),
    });
    const env = {
      ...mockEnv,
      TICKERLAYER_API_KEY_3: "key_gamma",
      TICKERLAYER_API_KEY_4: "key_delta",
      TICKERLAYER_API_KEY_5: "key_epsilon",
    };
    const originalFetch = globalThis.fetch;
    globalThis.fetch = vi.fn().mockResolvedValue(new Response(JSON.stringify(sampleValidPriceResponse(83.75, "2026-10-27T13:55:00Z")), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    }));

    try {
      const coordinator = new HawklyxCoordinator(createMockDurableObjectState(storageEngine), env);
      const result = await coordinator.handlePriceRequest({ requestClass: "automatic", triggerSource: "cron" });

      expect(globalThis.fetch).toHaveBeenCalledTimes(1);
      expect(result.body.status).toBe("fresh");
      expect(result.body.data?.price).toBe(83.75);
      expect(storageEngine.systemState.get("last_reset_day")).toBe("2026-10-27");
      expect(storageEngine.systemState.get("automatic_used_today")).toBe("1");
      expect(storageEngine.systemState.get("manual_used_today")).toBe("0");
      expect([...storageEngine.accountUsage.values()].map((account) => account.used_today)).toEqual([1, 0, 0, 0, 0]);
      expect([...storageEngine.accountUsage.values()].every((account) => account.quarantine_reason === null)).toBe(true);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it("preserves provider quota quarantine while resetting a missing persisted day", async () => {
    vi.setSystemTime(new Date("2026-10-27T14:00:00Z"));
    storageEngine.systemState.delete("last_reset_day");
    storageEngine.systemState.set("automatic_used_today", "8");
    storageEngine.systemState.set("manual_used_today", "2");
    storageEngine.accountUsage.set(1, {
      slot: 1,
      used_today: 50,
      last_used_at: Date.parse("2026-10-22T23:45:00Z"),
      quarantined_until: Date.parse("2026-10-23T00:00:00Z"),
      quarantine_reason: "ACCOUNT_LIMIT",
    });
    const providerReset = Date.parse("2026-10-28T00:00:00Z");
    storageEngine.accountUsage.set(2, {
      slot: 2,
      used_today: 1,
      last_used_at: Date.parse("2026-10-22T23:40:00Z"),
      quarantined_until: providerReset,
      quarantine_reason: "PROVIDER_QUOTA",
    });

    const coordinator = new HawklyxCoordinator(createMockDurableObjectState(storageEngine), mockEnv);
    const health = await coordinator.getHealth();

    expect(storageEngine.systemState.get("last_reset_day")).toBe("2026-10-27");
    expect(storageEngine.systemState.get("automatic_used_today")).toBe("0");
    expect(storageEngine.systemState.get("manual_used_today")).toBe("0");
    expect(storageEngine.accountUsage.get(1)).toMatchObject({
      used_today: 0,
      quarantined_until: null,
      quarantine_reason: null,
    });
    expect(storageEngine.accountUsage.get(2)).toMatchObject({
      used_today: 0,
      quarantined_until: providerReset,
      quarantine_reason: "PROVIDER_QUOTA",
    });
    expect(health.accounts[0].active).toBe(true);
    expect(health.accounts[1].active).toBe(false);
  });

  it("reads persisted quota state without initialization, reset, scheduling, or writes", async () => {
    storageEngine.systemState.set("last_reset_day", "2026-10-13");
    storageEngine.systemState.set("automatic_used_today", "213");
    storageEngine.systemState.set("manual_used_today", "21");
    storageEngine.systemState.set("provider_rate_limited_until", String(Date.parse("2026-10-14T14:10:00Z")));
    for (const slot of [1, 2, 3, 4, 5]) {
      storageEngine.accountUsage.set(slot, {
        slot,
        used_today: 50,
        last_used_at: Date.parse("2026-10-13T20:00:00Z"),
        quarantined_until: Date.parse("2026-10-15T00:00:00Z"),
        quarantine_reason: "ACCOUNT_LIMIT",
      });
    }
    const beforeSystem = new Map(storageEngine.systemState);
    const beforeAccounts = new Map([...storageEngine.accountUsage].map(([slot, row]) => [slot, { ...row }]));
    const coordinator = new HawklyxCoordinator(createMockDurableObjectState(storageEngine), {
      ...mockEnv,
      TICKERLAYER_API_KEY_3: "key_gamma",
      TICKERLAYER_API_KEY_4: "key_delta",
      TICKERLAYER_API_KEY_5: "key_epsilon",
    });

    const diagnostic = await coordinator.getQuotaDiagnostics();

    expect(diagnostic.storage_status).toBe("ok");
    expect(diagnostic.build_id).toBe("tickerlayer-5m-20261218-01");
    expect(diagnostic.reset).toEqual({
      persisted_utc_day: "2026-10-13",
      current_utc_day: "2026-10-14",
      reset_would_run_before_next_request: true,
    });
    expect(diagnostic.counters).toEqual({ automatic: 213, manual: 21, global_total: 234 });
    expect(diagnostic.accounts).toHaveLength(5);
    expect(diagnostic.accounts.every((account) => account.used_today === 50)).toBe(true);
    expect(diagnostic.accounts.every((account) => account.eligible_after_pending_reset)).toBe(true);
    expect(diagnostic.provider_cooldown.active).toBe(true);
    expect(diagnostic.request_assessment.automatic).toMatchObject({
      rejected_before_upstream: true,
      rejection_reason: "shared_provider_cooldown_active",
      selected_slot: null,
    });
    expect(storageEngine.systemState).toEqual(beforeSystem);
    expect(storageEngine.accountUsage).toEqual(beforeAccounts);
    expect(storageEngine.writeCount).toBe(0);
    expect(storageEngine.transactionCount).toBe(0);
    expect(storageEngine.alarmSetCount).toBe(0);
  });

  it("assesses eligible accounts without contacting the provider", async () => {
    storageEngine.systemState.set("last_reset_day", "2026-10-14");
    storageEngine.systemState.set("automatic_used_today", "7");
    storageEngine.systemState.set("manual_used_today", "2");
    const coordinator = new HawklyxCoordinator(createMockDurableObjectState(storageEngine), {
      ...mockEnv,
      TICKERLAYER_API_KEY_3: "key_gamma",
      TICKERLAYER_API_KEY_4: "key_delta",
      TICKERLAYER_API_KEY_5: "key_epsilon",
    });
    const fetchSpy = vi.spyOn(globalThis, "fetch");

    const diagnostic = await coordinator.getQuotaDiagnostics();

    expect(diagnostic.request_assessment.automatic).toMatchObject({
      rejected_before_upstream: false,
      rejection_reason: null,
      eligible_account_count: 5,
      selected_slot: 1,
    });
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(storageEngine.writeCount).toBe(0);
  });

  it("persists the UTC reset when a failed provider request crosses midnight", async () => {
    vi.setSystemTime(new Date("2026-10-14T23:59:59Z"));
    storageEngine.systemState.set("last_reset_day", "2026-10-14");
    storageEngine.systemState.set("automatic_used_today", "4");
    storageEngine.systemState.set("manual_used_today", "0");
    storageEngine.accountUsage.set(1, {
      slot: 1,
      used_today: 4,
      last_used_at: Date.now() - 60_000,
      quarantined_until: null,
      quarantine_reason: null,
    });
    const originalFetch = globalThis.fetch;
    globalThis.fetch = vi.fn().mockImplementation(async () => {
      vi.setSystemTime(new Date("2026-10-15T00:00:01Z"));
      return new Response(JSON.stringify({ error: "rate limited" }), {
        status: 429,
        headers: { "Retry-After": "300" },
      });
    });
    try {
      const coordinator = new HawklyxCoordinator(createMockDurableObjectState(storageEngine), mockEnv);
      await coordinator.handlePriceRequest({ requestClass: "automatic" });
      const health = await coordinator.getHealth();
      expect(storageEngine.systemState.get("last_reset_day")).toBe("2026-10-15");
      expect(health.automatic_requests_today).toBe(0);
      expect(health.manual_requests_today).toBe(0);
      expect(health.accounts[0].used_today).toBe(0);
      expect(storageEngine.accountUsage.get(1)?.used_today).toBe(0);
      expect(Number(storageEngine.systemState.get("provider_rate_limited_until")))
        .toBe(Date.parse("2026-10-15T00:04:59Z"));
      expect(health.active_accounts).toBe(0);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it("returns stale cached data and the UTC reset time when every slot hit its internal limit", async () => {
    vi.setSystemTime(new Date("2026-10-14T14:00:00Z"));
    storageEngine.systemState.set("last_reset_day", "2026-10-14");
    storageEngine.systemState.set("automatic_used_today", "213");
    storageEngine.systemState.set("manual_used_today", "21");
    storageEngine.systemState.set("last_successful_fetch_ms", String(Date.parse("2026-10-10T12:00:00Z")));
    storageEngine.systemState.set("last_upstream_attempt_ms", String(Date.parse("2026-10-14T13:50:00Z")));
    for (const slot of [1, 2, 3, 4, 5]) {
      storageEngine.accountUsage.set(slot, {
        slot,
        used_today: 50,
        last_used_at: Date.parse("2026-10-14T13:00:00Z"),
        quarantined_until: Date.parse("2026-10-15T00:00:00Z"),
        quarantine_reason: "ACCOUNT_LIMIT",
      });
    }
    storageEngine.observations.set("last_known_good", {
      key: "last_known_good",
      data: JSON.stringify({
        code: "BRENT_CRUDE_USD",
        name: "Brent Crude Oil",
        price: 80.25,
        currency: "USD",
        unit: "USD / barrel",
        formatted: "$80.25",
        as_of: "2026-10-18T09:55:00Z",
        collected_at: null,
        created_at: null,
        fetched_at: "2026-10-18T10:00:00Z",
        is_stale: false,
        is_synthetic: false,
        source: "Market Data",
      }),
      updated_at: Date.parse("2026-10-10T12:00:00Z"),
    });
    const originalFetch = globalThis.fetch;
    globalThis.fetch = vi.fn().mockRejectedValue(new Error("No account should be eligible"));

    try {
      const coordinator = new HawklyxCoordinator(createMockDurableObjectState(storageEngine), {
        ...mockEnv,
        TICKERLAYER_API_KEY_3: "key_gamma",
        TICKERLAYER_API_KEY_4: "key_delta",
        TICKERLAYER_API_KEY_5: "key_epsilon",
      });
      const result = await coordinator.handlePriceRequest({ requestClass: "automatic", triggerSource: "cron" });

      expect(result.body.status).toBe("quota_exhausted");
      expect(result.body.data?.price).toBe(80.25);
      expect(result.body.data?.is_stale).toBe(true);
      expect(result.body.next_refresh_allowed_at).toBe("2026-10-15T00:00:00.000Z");
      expect(globalThis.fetch).not.toHaveBeenCalled();
      expect(storageEngine.accountUsage.get(1)?.used_today).toBe(50);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it("protects 110-request automatic reserve: blocks manual requests when 140 cap reached while automatic requests succeed", async () => {
    let upstreamCallCount = 0;
    const originalFetch = globalThis.fetch;
    globalThis.fetch = vi.fn().mockImplementation(async () => {
      upstreamCallCount++;
      return new Response(JSON.stringify(sampleValidPriceResponse(83.5)), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    });

    try {
      // Seed storage with manual cap exhausted: 140 manual requests used, 10 automatic used
      storageEngine.systemState.set("manual_used_today", "140");
      storageEngine.systemState.set("automatic_used_today", "10");
      storageEngine.systemState.set("last_reset_day", "2026-10-14");
      // Add existing observation
      storageEngine.observations.set("last_known_good", {
        key: "last_known_good",
        data: JSON.stringify({
        code: "BRENT_CRUDE_USD",
        name: "Brent Crude Oil",
        price: 82.0,
        currency: "USD",
        unit: "USD / barrel",
        formatted: "$82.00",
        as_of: "2026-10-14T13:50:00Z",
        collected_at: null,
        created_at: null,
        fetched_at: "2026-10-14T13:50:00Z",
        is_stale: false,
        is_synthetic: false,
        source: "Market Data",
      }),
        updated_at: Date.now() - 600000,
      });

      const state = createMockDurableObjectState(storageEngine);
      const coordinator = new HawklyxCoordinator(state, mockEnv);

      // Manual request must be rejected to protect automatic reserve
      const manualRes = await coordinator.handlePriceRequest({ force: true, requestClass: "manual" });
      expect(manualRes.status).toBe(200);
      expect(manualRes.body.status).toBe("quota_exhausted");
      expect(manualRes.body.message).toContain("Manual refresh limit reached for today");
      expect(manualRes.body.data?.price).toBe(82.0);
      expect(upstreamCallCount).toBe(0); // Upstream not called for blocked manual request

      // Automatic request must STILL succeed because automatic reserve (110) is untouched!
      storageEngine.systemState.set("last_upstream_attempt_ms", "0");
      const autoRes = await coordinator.handlePriceRequest({ requestClass: "automatic", triggerSource: "cron" });
      expect(autoRes.status).toBe(200);
      expect(autoRes.body.status).toBe("fresh");
      expect(autoRes.body.data?.price).toBe(83.5);
      expect(upstreamCallCount).toBe(1);

      // Verify health stats reflect separate tracking
      const health = await coordinator.getHealth();
      expect(health.manual_requests_today).toBe(140);
      expect(health.automatic_requests_today).toBe(11);
      expect(health.total_requests_today).toBe(151);
      expect(health.daily_budget).toBe(250);
      expect(health.automatic_reserve).toBe(110);
      expect(health.manual_budget_cap).toBe(140);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it("does not quarantine key or rotate on HTTP 403 forbidden response", async () => {
    const originalFetch = globalThis.fetch;
    globalThis.fetch = vi.fn().mockResolvedValue(new Response(JSON.stringify({ error: "forbidden" }), { status: 403 }));
    try {
      const state = createMockDurableObjectState(storageEngine);
      const coordinator = new HawklyxCoordinator(state, mockEnv);
      const res = await coordinator.handlePriceRequest({ requestClass: "automatic", triggerSource: "cron" });
      expect(globalThis.fetch).toHaveBeenCalledTimes(1);
      expect(res.status).toBe(503);
      const health = await coordinator.getHealth();
      expect(health.active_accounts).toBe(2);
      expect(health.accounts[0].quarantine_reason).toBeUndefined();
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it("skips upstream call during market closure on automatic requests, strictly preserving quota", async () => {
    const originalFetch = globalThis.fetch;
    globalThis.fetch = vi.fn().mockImplementation(async () => {
      throw new Error("Upstream fetch must NOT be called when market is closed!");
    });

    try {
      // Set time to Saturday noon (market completely closed)
      vi.setSystemTime(new Date("2026-10-17T12:00:00Z"));

      storageEngine.systemState.set("last_reset_day", "2026-10-17");
      storageEngine.observations.set("last_known_good", {
        key: "last_known_good",
        data: JSON.stringify({
        code: "BRENT_CRUDE_USD",
        name: "Brent Crude Oil",
        price: 86.25,
        currency: "USD",
        unit: "USD / barrel",
        formatted: "$86.25",
        as_of: "2026-10-16T21:55:00Z",
        collected_at: null,
        created_at: null,
        fetched_at: "2026-10-16T21:55:00Z",
        is_stale: false,
        is_synthetic: false,
        source: "Market Data",
      }),
        updated_at: new Date("2026-10-16T21:55:00Z").getTime(),
      });

      const state = createMockDurableObjectState(storageEngine);
      const coordinator = new HawklyxCoordinator(state, mockEnv);

      // Automatic scheduled request arrives
      const res = await coordinator.handlePriceRequest({ requestClass: "automatic" });

      expect(res.status).toBe(200);
      expect(res.body.status).toBe("market_closed");
      expect(res.body.data?.price).toBe(86.25);
      expect(res.body.market?.is_open).toBe(false);
      expect(res.body.market?.session).toBe("weekend_closed");
      expect(res.body.message).toContain("Showing latest available price");

      // Verify 0 upstream requests were consumed
      const health = await coordinator.getHealth();
      expect(health.total_requests_today).toBe(0);
      expect(health.automatic_requests_today).toBe(0);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});
