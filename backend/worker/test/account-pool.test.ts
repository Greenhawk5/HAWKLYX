import { describe, expect, it } from "vitest";
import { AccountPoolManager } from "../src/account-pool";
import { Env } from "../src/types";

describe("AccountPoolManager", () => {
  it("initializes accounts from env and selects primary healthy slot first for failover", () => {
    const env: Env = {
      TICKERLAYER_API_KEY_1: "key_alpha",
      TICKERLAYER_API_KEY_2: "key_beta",
      TICKERLAYER_API_KEY_3: "",
      MAX_DAILY_QUOTA_PER_ACCOUNT: "10",
      GLOBAL_DAILY_BUDGET: "15",
    };

    const pool = new AccountPoolManager(env);
    expect(pool.getAccountsCount()).toBe(2);
    expect(pool.getActiveAccountsCount()).toBe(2);

    const first = pool.selectEligibleAccount();
    expect(first).not.toBeNull();
    expect(first?.key).toBe("key_alpha");

    pool.recordRequest(first!.slot);
    expect(first?.usedToday).toBe(1);

    // Remains on healthy primary slot instead of load-splitting across keys
    const second = pool.selectEligibleAccount();
    expect(second?.key).toBe("key_alpha");
    pool.recordRequest(second!.slot);

    // Fails over to secondary slot only when primary is quarantined
    pool.markInvalidAuth(1);
    const failover = pool.selectEligibleAccount();
    expect(failover?.key).toBe("key_beta");
    pool.recordRequest(failover!.slot);

    expect(pool.getTotalUsedToday()).toBe(3);
  });

  it("quarantines account on 401/403 invalid auth permanently", () => {
    const env: Env = {
      TICKERLAYER_API_KEY_1: "bad_key",
      TICKERLAYER_API_KEY_2: "good_key",
    };
    const pool = new AccountPoolManager(env);

    pool.markInvalidAuth(1);
    expect(pool.getActiveAccountsCount()).toBe(1);

    const selected = pool.selectEligibleAccount();
    expect(selected?.key).toBe("good_key");
  });

  it("handles quota exhaustion (402) and daily budget limits", () => {
    const env: Env = {
      TICKERLAYER_API_KEY_1: "key_1",
      MAX_DAILY_QUOTA_PER_ACCOUNT: "2",
      GLOBAL_DAILY_BUDGET: "5",
    };
    const pool = new AccountPoolManager(env);

    pool.recordRequest(1);
    pool.recordRequest(1);

    expect(pool.selectEligibleAccount()).toBeNull();
    expect(pool.getActiveAccountsCount()).toBe(0);
  });

  it("enforces global daily budget even if accounts have remaining capacity", () => {
    const env: Env = {
      TICKERLAYER_API_KEY_1: "key_1",
      TICKERLAYER_API_KEY_2: "key_2",
      MAX_DAILY_QUOTA_PER_ACCOUNT: "10",
      GLOBAL_DAILY_BUDGET: "2",
    };
    const pool = new AccountPoolManager(env);

    pool.recordRequest(1);
    pool.recordRequest(2);

    expect(pool.isGlobalBudgetExhausted()).toBe(true);
    expect(pool.selectEligibleAccount()).toBeNull();
  });

  it("sanitizes health report without leaking raw keys", () => {
    const env: Env = {
      TICKERLAYER_API_KEY_1: "secret_super_key_12345",
    };
    const pool = new AccountPoolManager(env);
    const health = pool.getSanitizedHealth();

    expect(health.length).toBe(5);
    const slot1 = health[0];
    expect(slot1.configured).toBe(true);
    expect(slot1.active).toBe(true);

    const serialized = JSON.stringify(health);
    expect(serialized).not.toContain("secret_super_key_12345");
  });

  it("uses the coordinator clock for provider quota and rate-limit quarantine", () => {
    const pool = new AccountPoolManager({ TICKERLAYER_API_KEY_1: "key_1" });
    const now = Date.parse("2026-10-14T14:00:00Z");
    pool.markRateLimited(1, 120, now);
    expect(pool.dump().accounts[0].quarantinedUntil).toBe(now + 120_000);
    pool.markExhausted(1, undefined, now);
    expect(pool.dump().accounts[0].quarantinedUntil).toBeNull();
    expect(pool.dump().accounts[0].quarantineReason).toBe("PROVIDER_QUOTA");
    pool.markRateLimited(1, 60, now, now + 600_000);
    expect(pool.dump().accounts[0].quarantinedUntil).toBe(now + 600_000);
  });

  it("blocks all credentials during shared provider cooldown and restores them after expiry", () => {
    const pool = new AccountPoolManager({ TICKERLAYER_API_KEY_1: "key_1", TICKERLAYER_API_KEY_2: "key_2" });
    const now = Date.parse("2026-10-14T14:00:00Z");
    pool.markProviderRateLimited(now + 300_000);
    expect(pool.selectEligibleAccount(now + 1_000)).toBeNull();
    expect(pool.getActiveAccountsCount(now + 1_000)).toBe(0);
    expect(pool.getSanitizedHealth(now + 1_000).filter((account) => account.configured).every((account) => !account.active)).toBe(true);
    expect(pool.getNextEligibleAtMs(now + 1_000, "automatic")).toBe(now + 300_000);
    expect(pool.getAccountsCount()).toBe(2);
    expect(pool.selectEligibleAccount(now + 301_000)?.slot).toBe(1);
    expect(pool.getProviderRateLimitedUntil()).toBe(0);
    expect(pool.getActiveAccountsCount(now + 301_000)).toBe(2);
    expect(pool.getSanitizedHealth(now + 301_000).filter((account) => account.configured).every((account) => account.active)).toBe(true);
  });

  it("resets internal counters at UTC midnight without clearing a provider cooldown", () => {
    const pool = new AccountPoolManager({
      TICKERLAYER_API_KEY_1: "key_1",
      TICKERLAYER_API_KEY_2: "key_2",
      GLOBAL_DAILY_BUDGET: "250",
      MAX_DAILY_QUOTA_PER_ACCOUNT: "50",
    });
    let clock = Date.parse("2026-10-14T23:59:59Z");
    pool.setNowProvider(() => new Date(clock));
    const beforeMidnight = clock;
    pool.recordRequest(1, "automatic", beforeMidnight);
    pool.recordRequest(2, "manual", beforeMidnight);
    pool.recordRequest(1, "automatic", beforeMidnight);
    pool.markProviderRateLimited(beforeMidnight + 120_000);
    pool.markInvalidAuth(2);

    expect(pool.getTotalUsedToday()).toBe(3);
    clock = Date.parse("2026-10-15T00:00:00Z");
    pool.checkDayReset(new Date(clock));
    expect(pool.getAutomaticUsedToday()).toBe(0);
    expect(pool.getManualUsedToday()).toBe(0);
    expect(pool.dump().accounts.map((account) => account.usedToday)).toEqual([0, 0]);
    expect(pool.dump().accounts[1].quarantineReason).toBe("INVALID_AUTH");
    expect(pool.getProviderRateLimitedUntil()).toBe(beforeMidnight + 120_000);
    expect(pool.selectEligibleAccount(Date.parse("2026-10-15T00:00:30Z"))).toBeNull();
    expect(pool.selectEligibleAccount(Date.parse("2026-10-15T00:02:01Z"))?.slot).toBe(1);
  });

  it("clears internal account limits at UTC reset but preserves provider quota quarantine", () => {
    const pool = new AccountPoolManager({
      TICKERLAYER_API_KEY_1: "internal-limited",
      TICKERLAYER_API_KEY_2: "provider-limited",
      MAX_DAILY_QUOTA_PER_ACCOUNT: "1",
    });
    const before = Date.parse("2026-10-14T23:00:00Z");
    pool.recordRequest(1, "automatic", before);
    pool.markExhausted(2, undefined, before);
    expect(pool.dump().accounts[0].quarantineReason).toBe("ACCOUNT_LIMIT");
    expect(pool.dump().accounts[1].quarantineReason).toBe("PROVIDER_QUOTA");

    pool.checkDayReset(new Date("2026-10-15T00:00:00Z"));
    expect(pool.dump().accounts[0].quarantineReason).toBeUndefined();
    expect(pool.dump().accounts[1].quarantineReason).toBe("PROVIDER_QUOTA");
    expect(pool.selectEligibleAccount(Date.parse("2026-10-15T00:01:00Z"))?.slot).toBe(1);
  });

  it("makes all five internally limited accounts eligible after UTC reset", () => {
    const keys = Object.fromEntries([1, 2, 3, 4, 5].map((slot) => [`TICKERLAYER_API_KEY_${slot}`, `key_${slot}`]));
    const pool = new AccountPoolManager({ ...keys, MAX_DAILY_QUOTA_PER_ACCOUNT: "1" });
    const yesterday = Date.parse("2026-10-14T23:00:00Z");
    for (const slot of [1, 2, 3, 4, 5]) pool.recordRequest(slot, "automatic", yesterday);
    expect(pool.getActiveAccountsCount(yesterday)).toBe(0);

    const midnight = Date.parse("2026-10-15T00:00:00Z");
    pool.checkDayReset(new Date(midnight));
    expect(pool.getActiveAccountsCount(midnight)).toBe(5);
    const selected: number[] = [];
    for (let i = 0; i < 5; i++) {
      const account = pool.selectEligibleAccount(midnight);
      expect(account).not.toBeNull();
      selected.push(account!.slot);
      pool.recordRequest(account!.slot, "automatic", midnight);
    }
    expect(selected.sort()).toEqual([1, 2, 3, 4, 5]);
  });

  it("enforces per-key hourly (100/hr) and monthly (3000/mo) limits and resets cleanly", () => {
    const pool = new AccountPoolManager({
      TICKERLAYER_API_KEY_1: "key_1",
      MAX_HOURLY_QUOTA_PER_ACCOUNT: "2",
      MAX_DAILY_QUOTA_PER_ACCOUNT: "300",
      MAX_MONTHLY_QUOTA_PER_ACCOUNT: "3",
      GLOBAL_DAILY_BUDGET: "300",
    });
    let clock = Date.parse("2026-12-18T14:00:00Z");
    pool.setNowProvider(() => new Date(clock));
    pool.recordRequest(1, "automatic", clock);
    pool.recordRequest(1, "automatic", clock);
    expect(pool.selectEligibleAccount(clock)).toBeNull();
    expect(pool.getActiveAccountsCount(clock)).toBe(0);

    // Next hour resets hourly counter; monthly limit still allows 1 more request
    clock = Date.parse("2026-12-18T15:00:00Z");
    expect(pool.selectEligibleAccount(clock)?.slot).toBe(1);
    pool.recordRequest(1, "automatic", clock);
    expect(pool.selectEligibleAccount(clock)).toBeNull();

    // Next hour still blocked by monthly quota (3/3)
    clock = Date.parse("2026-12-18T16:00:00Z");
    expect(pool.selectEligibleAccount(clock)).toBeNull();

    // Next month resets monthly counter
    clock = Date.parse("2027-01-01T00:00:00Z");
    expect(pool.selectEligibleAccount(clock)?.slot).toBe(1);
  });

  it("enforces global monthly budget across multiple failover keys and resets at UTC month rollover", () => {
    const pool = new AccountPoolManager({
      TICKERLAYER_API_KEY_1: "key_1",
      TICKERLAYER_API_KEY_2: "key_2",
      MAX_HOURLY_QUOTA_PER_ACCOUNT: "100",
      MAX_DAILY_QUOTA_PER_ACCOUNT: "300",
      MAX_MONTHLY_QUOTA_PER_ACCOUNT: "3000",
      GLOBAL_DAILY_BUDGET: "300",
      GLOBAL_MONTHLY_BUDGET: "3",
    });
    let clock = Date.parse("2026-12-18T14:00:00Z");
    pool.setNowProvider(() => new Date(clock));
    pool.recordRequest(1, "automatic", clock);
    pool.markInvalidAuth(1);
    pool.recordRequest(2, "automatic", clock);
    pool.recordRequest(2, "automatic", clock);

    expect(pool.getTotalUsedThisMonth()).toBe(3);
    expect(pool.isGlobalMonthlyBudgetExhausted()).toBe(true);
    expect(pool.selectEligibleAccount(clock)).toBeNull();
    expect(pool.getActiveAccountsCount(clock)).toBe(0);
    expect(pool.getNextEligibleAtMs(clock, "automatic")).toBe(Date.parse("2027-01-01T00:00:00.000Z"));

    // Next UTC month resets global monthly counter and re-enables healthy failover slot 2
    clock = Date.parse("2027-01-01T00:00:00Z");
    expect(pool.getTotalUsedThisMonth()).toBe(0);
    expect(pool.selectEligibleAccount(clock)?.slot).toBe(2);
  });

  it("reports no retry time when every account has a provider restriction with no known expiry", () => {
    const pool = new AccountPoolManager({ TICKERLAYER_API_KEY_1: "key_1" });
    pool.markExhausted(1, undefined, Date.parse("2026-10-14T14:00:00Z"));
    expect(pool.getNextEligibleAtMs(Date.parse("2026-10-14T14:01:00Z"), "automatic")).toBeNull();
  });
});
