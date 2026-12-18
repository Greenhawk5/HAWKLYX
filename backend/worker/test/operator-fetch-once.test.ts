import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HawklyxCoordinator } from "../src/coordinator";
import worker from "../src/index";
import { Env } from "../src/types";
import { createMockDurableObjectState, MockSqlStorageEngine, sampleValidPriceResponse } from "./test-helpers";

describe("authenticated operator single-attempt recovery", () => {
  let env: Env;
  let engine: MockSqlStorageEngine;
  let coordinator: HawklyxCoordinator;
  const originalFetch = globalThis.fetch;
  const key2 = "operator_test_key_slot_2_private";

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-10-27T14:00:00.000Z"));
    vi.spyOn(console, "info").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
    engine = new MockSqlStorageEngine();
    env = {
      TICKERLAYER_API_KEY_1: "operator_test_key_slot_1_private",
      TICKERLAYER_API_KEY_2: key2,
      TICKERLAYER_API_KEY_3: "operator_test_key_slot_3_private",
      TICKERLAYER_API_KEY_4: "operator_test_key_slot_4_private",
      TICKERLAYER_API_KEY_5: "operator_test_key_slot_5_private",
      HAWKLYX_DIAGNOSTIC_TOKEN: "d".repeat(64),
      HAWKLYX_OPERATOR_TOKEN: "o".repeat(64),
      DEFAULT_UPSTREAM_INTERVAL_MINUTES: "15",
      MANUAL_REFRESH_COOLDOWN_SECONDS: "180",
      MAX_DAILY_QUOTA_PER_ACCOUNT: "50",
      GLOBAL_DAILY_BUDGET: "250",
      AUTOMATIC_RESERVE_BUDGET: "110",
      MANUAL_BUDGET_CAP: "140",
    };
    coordinator = new HawklyxCoordinator(createMockDurableObjectState(engine), env);
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it("resets the missing persisted day, pins the requested slot, and returns a fresh observation", async () => {
    engine.systemState.set("automatic_used_today", "213");
    engine.systemState.set("manual_used_today", "21");
    for (const slot of [1, 2, 3, 4, 5]) {
      engine.accountUsage.set(slot, {
        slot,
        used_today: 50,
        last_used_at: Date.parse("2026-10-22T23:45:00Z"),
        quarantined_until: Date.parse("2026-10-23T00:00:00Z"),
        quarantine_reason: "ACCOUNT_LIMIT",
      });
    }
    globalThis.fetch = vi.fn().mockResolvedValue(new Response(JSON.stringify(sampleValidPriceResponse(84.5, "2026-10-27T13:55:00Z")), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    }));

    const result = await coordinator.handleOperatorPriceFetchOnce(2, "3fb61de1-89ab-4f3f-80c8-1ca0cb74a244");

    expect(result).toMatchObject({
      status: "attempted",
      reset_committed: true,
      persisted_utc_day: "2026-10-27",
      slot: 2,
      provider_contacted: true,
      provider_outcome: "success",
      observation: { price: 84.5, is_stale: false, is_synthetic: false },
    });
    expect(result.observation?.fetched_at).toBe("2026-10-27T14:00:00.000Z");
    expect(globalThis.fetch).toHaveBeenCalledTimes(1);
    expect((vi.mocked(globalThis.fetch).mock.calls[0]?.[1] as RequestInit).redirect).toBe("error");
    expect(engine.accountUsage.get(2)?.used_today).toBe(1);
    expect(engine.accountUsage.get(1)?.used_today).toBe(0);
    expect(engine.accountUsage.get(3)?.used_today).toBe(0);
    expect(engine.systemState.get("last_reset_day")).toBe("2026-10-27");
    expect(engine.systemState.get("manual_used_today")).toBe("1");
    expect(JSON.stringify(result)).not.toContain(key2);
  });

  it("never rotates after authentication failure and does not leak credentials in output or logs", async () => {
    globalThis.fetch = vi.fn().mockResolvedValue(new Response("{}", { status: 401 }));

    const result = await coordinator.handleOperatorPriceFetchOnce(2, "101d74b0-785d-4ca8-b7b5-37dc387b9555");
    const logged = vi.mocked(console.info).mock.calls.map(([line]) => String(line)).join("\n");

    expect(globalThis.fetch).toHaveBeenCalledTimes(1);
    expect(result).toMatchObject({ slot: 2, provider_contacted: true, provider_outcome: "invalid_auth" });
    expect(engine.accountUsage.has(3)).toBe(false);
    expect(engine.accountUsage.get(2)?.quarantine_reason).toBe("INVALID_AUTH");
    expect(JSON.stringify(result)).not.toContain(key2);
    expect(logged).not.toContain(key2);
  });

  it("keeps provider quota restriction after failure and refuses replay of the same operation id", async () => {
    const lastGoodData = JSON.stringify({
      code: "BRENT_CRUDE_USD",
      name: "Brent Crude",
      price: 80.25,
      currency: "USD",
      unit: "USD / barrel",
      formatted: "$80.25",
      as_of: "2026-10-22T23:45:00Z",
      collected_at: null,
      created_at: null,
      fetched_at: "2026-10-22T23:45:53.817Z",
      is_stale: false,
      is_synthetic: false,
      source: "Market Data",
    });
    engine.observations.set("last_known_good", {
      key: "last_known_good",
      data: lastGoodData,
      updated_at: Date.parse("2026-10-22T23:45:53.817Z"),
    });
    engine.systemState.set("last_successful_fetch_ms", String(Date.parse("2026-10-22T23:45:53.817Z")));
    globalThis.fetch = vi.fn().mockResolvedValue(new Response(JSON.stringify({
      status: "error",
      error: { code: "daily_quota_exceeded", message: "quota exhausted" },
    }), { status: 402, headers: { "Content-Type": "application/json" } }));
    const operationId = "587c8278-8ac9-4897-820d-1378907a94a9";

    const first = await coordinator.handleOperatorPriceFetchOnce(2, operationId);
    const restarted = new HawklyxCoordinator(createMockDurableObjectState(engine), env);
    const replay = await restarted.handleOperatorPriceFetchOnce(2, operationId);

    expect(first).toMatchObject({ provider_contacted: true, provider_outcome: "provider_quota" });
    expect(engine.accountUsage.get(2)?.quarantine_reason).toBe("PROVIDER_QUOTA");
    expect(engine.observations.get("last_known_good")?.data).toBe(lastGoodData);
    expect(replay.status).toBe("already_used");
    expect(globalThis.fetch).toHaveBeenCalledTimes(1);

    vi.setSystemTime(new Date("2026-10-28T14:00:00.000Z"));
    const restartedNextDay = new HawklyxCoordinator(createMockDurableObjectState(engine), env);
    await restartedNextDay.getHealth();
    expect(engine.systemState.get("last_reset_day")).toBe("2026-10-28");
    expect(engine.accountUsage.get(2)?.quarantine_reason).toBe("PROVIDER_QUOTA");
    expect(engine.accountUsage.get(2)?.quarantined_until).toBeNull();
  });

  it("persists a provider-wide 429 cooldown and blocks the next selected slot without another call", async () => {
    globalThis.fetch = vi.fn().mockResolvedValue(new Response("{}", {
      status: 429,
      headers: { "Retry-After": "3600" },
    }));

    const result = await coordinator.handleOperatorPriceFetchOnce(2, "0814d8d5-fded-4b61-8d39-746ba87dcb8d");
    const blocked = await coordinator.handleOperatorPriceFetchOnce(3, "622eecb3-4abd-4a17-8c58-e22f9b564913");

    expect(result).toMatchObject({ provider_contacted: true, provider_outcome: "rate_limited" });
    expect(engine.accountUsage.get(2)?.quarantine_reason).toBe("RATE_LIMITED");
    expect(Number(engine.systemState.get("provider_rate_limited_until"))).toBe(Date.parse("2026-10-27T15:00:00.000Z"));
    expect(blocked).toMatchObject({ status: "rejected", provider_contacted: false, provider_outcome: "not_attempted" });
    expect(globalThis.fetch).toHaveBeenCalledTimes(1);
  });

  it("fails closed for an unconfigured explicit slot without selecting another account", async () => {
    const missingSlotEnv = { ...env, TICKERLAYER_API_KEY_5: undefined };
    const missingSlotCoordinator = new HawklyxCoordinator(createMockDurableObjectState(engine), missingSlotEnv);
    globalThis.fetch = vi.fn();

    const result = await missingSlotCoordinator.handleOperatorPriceFetchOnce(5, "990939e0-18bb-4fc8-8bd7-0e3927d80e7a");

    expect(result).toMatchObject({ status: "rejected", slot: 5, provider_contacted: false, rejection_reason: "slot_not_configured" });
    expect(globalThis.fetch).not.toHaveBeenCalled();
    expect(engine.accountUsage.has(1)).toBe(false);
  });

  it("requires the dedicated operator token and explicit slot before reaching the coordinator", async () => {
    const getByName = vi.fn().mockReturnValue(coordinator);
    const envWithDO = { ...env, COORDINATOR: { getByName } as unknown as DurableObjectNamespace };
    const denied = await worker.fetch(new Request("https://example.test/__operator/price-fetch-once", {
      method: "POST",
      headers: { Authorization: `Bearer ${env.HAWKLYX_DIAGNOSTIC_TOKEN}`, "Content-Type": "application/json" },
      body: JSON.stringify({ slot: 2, operation_id: "2f870408-7b0d-47f3-bab2-7941ea2c5552" }),
    }), envWithDO);
    const missingSlot = await worker.fetch(new Request("https://example.test/__operator/price-fetch-once", {
      method: "POST",
      headers: { Authorization: `Bearer ${env.HAWKLYX_OPERATOR_TOKEN}`, "Content-Type": "application/json" },
      body: JSON.stringify({ operation_id: "2f870408-7b0d-47f3-bab2-7941ea2c5553" }),
    }), envWithDO);

    expect(denied.status).toBe(404);
    expect(missingSlot.status).toBe(400);
    expect(getByName).not.toHaveBeenCalled();
  });

  it("allows the dedicated operator token to invoke only the requested slot", async () => {
    globalThis.fetch = vi.fn().mockResolvedValue(new Response(JSON.stringify(sampleValidPriceResponse(83, "2026-10-27T13:55:00Z")), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    }));
    const envWithDO = {
      ...env,
      COORDINATOR: { getByName: vi.fn().mockReturnValue(coordinator) } as unknown as DurableObjectNamespace,
    };
    const res = await worker.fetch(new Request("https://example.test/__operator/price-fetch-once", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${env.HAWKLYX_OPERATOR_TOKEN}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ slot: 2, operation_id: "d94c1a3a-cd01-4bad-b826-96cbd0738cf2" }),
    }), envWithDO);
    const result = await res.json() as Record<string, unknown>;

    expect(res.status).toBe(200);
    expect(result).toMatchObject({ slot: 2, provider_contacted: true, provider_outcome: "success" });
    expect(globalThis.fetch).toHaveBeenCalledTimes(1);
  });
});
