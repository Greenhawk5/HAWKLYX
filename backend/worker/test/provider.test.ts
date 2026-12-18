import { describe, expect, it, vi } from "vitest";
import {
  NEUTRAL_SOURCE_LABEL,
  ProviderAuthError,
  ProviderForbiddenError,
  ProviderQuotaExhaustedError,
  ProviderRateLimitedError,
  ProviderServerError,
  ProviderValidationError,
  TickerLayerProvider,
} from "../src/provider";
import { TickerLayerCommoditySnapshotRawResponse } from "../src/types";

describe("TickerLayerProvider validation", () => {
  const nowIso = "2026-12-18T16:45:00.000Z";
  const nowMs = Date.parse(nowIso);
  const provider = new TickerLayerProvider({
    sanityMinPrice: 10.0,
    sanityMaxPrice: 250.0,
    maxFutureSkewMs: 60_000,
  });

  it("validates and maps a valid TickerLayer BRENTUSD snapshot response", () => {
    const raw: TickerLayerCommoditySnapshotRawResponse = {
      symbol: "BRENTUSD",
      bid: 90.063,
      ask: 90.108,
      bid_size: 48,
      ask_size: 70,
      last_price: 90.085,
      last_timestamp: nowMs - 2500,
      prev_close: 89.66,
      change: 0.425,
      change_percent: 0.474,
    };

    const validated = provider.validateAndTransform(raw, nowIso, undefined, nowMs);
    expect(validated.code).toBe("BRENT_CRUDE_USD");
    expect(validated.name).toBe("Brent Crude Oil");
    expect(validated.source_symbol).toBe("BRENTUSD");
    expect(validated.price).toBe(90.09);
    expect(validated.formatted).toBe("$90.09");
    expect(validated.currency).toBe("USD");
    expect(validated.unit).toBe("USD / barrel");
    expect(validated.as_of).toBe(new Date(nowMs - 2500).toISOString());
    expect(validated.fetched_at).toBe(nowIso);
    expect(validated.previous_close).toBe(89.66);
    expect(validated.change_24h).toBe(0.425);
    expect(validated.change_24h_percent).toBe(0.474);
    expect(validated.bid).toBe(90.063);
    expect(validated.ask).toBe(90.108);
    expect(validated.source).toBe(NEUTRAL_SOURCE_LABEL);
    expect(validated.source).not.toMatch(/tickerlayer|ninjas|oilprice/i);
    expect(validated.is_stale).toBe(false);
    expect(validated.is_synthetic).toBe(false);
  });

  it("allows small future clock skew within configured tolerance", () => {
    const raw: TickerLayerCommoditySnapshotRawResponse = {
      symbol: "BRENTUSD",
      last_price: 90.12,
      last_timestamp: nowMs + 15_000, // 15s ahead < 60s skew tolerance
    };

    const validated = provider.validateAndTransform(raw, nowIso, undefined, nowMs);
    expect(validated.as_of).toBe(new Date(nowMs + 15_000).toISOString());
  });

  it("rejects non-BRENTUSD commodity symbols", () => {
    const raw: TickerLayerCommoditySnapshotRawResponse = {
      symbol: "WTIUSD",
      last_price: 70.0,
      last_timestamp: nowMs - 1000,
    };

    expect(() => provider.validateAndTransform(raw, nowIso, undefined, nowMs)).toThrow(ProviderValidationError);
  });

  it("rejects non-numeric and out-of-bounds last_price values", () => {
    const invalidPrices = [-5, 0, 5, 300, NaN, Infinity];
    invalidPrices.forEach((p) => {
      const raw: TickerLayerCommoditySnapshotRawResponse = {
        symbol: "BRENTUSD",
        last_price: p as number,
        last_timestamp: nowMs - 1000,
      };
      expect(() => provider.validateAndTransform(raw, nowIso, undefined, nowMs)).toThrow(ProviderValidationError);
    });
  });

  it("rejects seconds-precision, missing, future-skew, and stale last_timestamp values", () => {
    const badTimestamps = [
      undefined,
      0,
      -100,
      NaN,
      Math.floor(nowMs / 1000), // Unix seconds instead of milliseconds MUST fail!
      nowMs + 120_000, // 2m future > 60s tolerance
      nowMs - 8 * 24 * 3600 * 1000, // 8 days stale > 7d maxSourceAgeMs
      1797620140567.5, // non-integer
    ];
    badTimestamps.forEach((last_timestamp) => {
      const raw: TickerLayerCommoditySnapshotRawResponse = {
        symbol: "BRENTUSD",
        last_price: 90.0,
        last_timestamp: last_timestamp as number,
      };
      expect(() => provider.validateAndTransform(raw, nowIso, undefined, nowMs)).toThrow(ProviderValidationError);
    });
  });

  it("detects quota error message in error payload", () => {
    const raw: TickerLayerCommoditySnapshotRawResponse = {
      error: "Monthly API limit exceeded",
    };

    expect(() => provider.validateAndTransform(raw, nowIso, undefined, nowMs)).toThrow(ProviderQuotaExhaustedError);
  });
});

describe("TickerLayerProvider HTTP classification", () => {
  const provider = new TickerLayerProvider();

  it("sends x-api-key header to exact /commodities/snapshot/BRENTUSD URL without /api or /v1", async () => {
    const originalFetch = globalThis.fetch;
    const nowMs = Date.parse("2026-12-18T16:45:00.000Z");
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({
      symbol: "BRENTUSD",
      last_price: 90.085,
      last_timestamp: nowMs - 2000,
    }), { status: 200 }));
    globalThis.fetch = fetchMock;
    try {
      await provider.fetchLatestBrentPrice("test-tl-key", { nowMs });
      expect(fetchMock).toHaveBeenCalledTimes(1);
      const [url, init] = fetchMock.mock.calls[0];
      expect(url).toBe("https://api.tickerlayer.com/commodities/snapshot/BRENTUSD");
      expect(url).not.toContain("/api/");
      expect(url).not.toContain("/v1/");
      expect(url).not.toContain("test-tl-key");
      expect((init as RequestInit).headers).toMatchObject({ "x-api-key": "test-tl-key" });
      expect((init as RequestInit).headers).not.toHaveProperty("Authorization");
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it("distinguishes 401 (auth), 403 (forbidden), 404 (validation), and 5xx (server)", async () => {
    const originalFetch = globalThis.fetch;
    try {
      globalThis.fetch = vi.fn().mockResolvedValue(new Response("{}", { status: 401 }));
      await expect(provider.fetchLatestBrentPrice("bad-key")).rejects.toBeInstanceOf(ProviderAuthError);
      globalThis.fetch = vi.fn().mockResolvedValue(new Response("{}", { status: 403 }));
      await expect(provider.fetchLatestBrentPrice("entitlement-key")).rejects.toBeInstanceOf(ProviderForbiddenError);
      globalThis.fetch = vi.fn().mockResolvedValue(new Response("{}", { status: 404 }));
      await expect(provider.fetchLatestBrentPrice("key")).rejects.toBeInstanceOf(ProviderValidationError);
      globalThis.fetch = vi.fn().mockResolvedValue(new Response("{}", { status: 502 }));
      await expect(provider.fetchLatestBrentPrice("key")).rejects.toBeInstanceOf(ProviderServerError);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it("classifies only a quota-specific 402 as quota exhaustion and rejects malformed JSON", async () => {
    const originalFetch = globalThis.fetch;
    try {
      globalThis.fetch = vi.fn().mockResolvedValue(new Response(JSON.stringify({ error: "monthly quota exceeded" }), { status: 402 }));
      await expect(provider.fetchLatestBrentPrice("test-key")).rejects.toBeInstanceOf(ProviderQuotaExhaustedError);
      globalThis.fetch = vi.fn().mockResolvedValue(new Response(JSON.stringify({ error: "subscription required" }), { status: 402 }));
      await expect(provider.fetchLatestBrentPrice("test-key")).rejects.toBeInstanceOf(ProviderValidationError);
      globalThis.fetch = vi.fn().mockResolvedValue(new Response("not-json", { status: 200 }));
      await expect(provider.fetchLatestBrentPrice("test-key")).rejects.toBeInstanceOf(ProviderValidationError);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it("honors numeric Retry-After and defaults to 300s when absent on 429", async () => {
    const originalFetch = globalThis.fetch;
    try {
      globalThis.fetch = vi.fn().mockResolvedValue(new Response("{}", { status: 429 }));
      await expect(provider.fetchLatestBrentPrice("test-key")).rejects.toMatchObject<Partial<ProviderRateLimitedError>>({ retryAfterSeconds: 300 });
      globalThis.fetch = vi.fn().mockResolvedValue(new Response("{}", { status: 429, headers: { "Retry-After": "120" } }));
      await expect(provider.fetchLatestBrentPrice("test-key")).rejects.toMatchObject<Partial<ProviderRateLimitedError>>({ retryAfterSeconds: 120 });
      globalThis.fetch = vi.fn().mockResolvedValue(new Response("{}", { status: 429, headers: { "Retry-After": "999999" } }));
      await expect(provider.fetchLatestBrentPrice("test-key")).rejects.toMatchObject<Partial<ProviderRateLimitedError>>({ retryAfterSeconds: 86400 });
      const reset = Math.floor(Date.now() / 1000) + 600;
      globalThis.fetch = vi.fn().mockResolvedValue(new Response("{}", { status: 429, headers: { "Retry-After": "1", "X-RateLimit-Remaining": "0", "X-RateLimit-Reset": String(reset) } }));
      await expect(provider.fetchLatestBrentPrice("test-key")).rejects.toMatchObject<Partial<ProviderRateLimitedError>>({ resetTimeMs: reset * 1000 });
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});
