import { TickerLayerCommoditySnapshotRawResponse, ValidatedObservation } from "./types";

export class ProviderAuthError extends Error {
  constructor(message: string = "Invalid provider API credentials") {
    super(message);
    this.name = "ProviderAuthError";
  }
}

export class ProviderForbiddenError extends Error {
  constructor(message: string = "Provider denied access to requested resource (HTTP 403)") {
    super(message);
    this.name = "ProviderForbiddenError";
  }
}

export class ProviderQuotaExhaustedError extends Error {
  public resetTimeMs?: number;
  constructor(message: string = "Upstream provider daily quota exhausted", resetTimeMs?: number) {
    super(message);
    this.name = "ProviderQuotaExhaustedError";
    this.resetTimeMs = resetTimeMs;
  }
}

export class ProviderRateLimitedError extends Error {
  public retryAfterSeconds: number;
  public resetTimeMs?: number;
  constructor(message: string = "Upstream provider rate limited", retryAfterSeconds: number = 60, resetTimeMs?: number) {
    super(message);
    this.name = "ProviderRateLimitedError";
    this.retryAfterSeconds = retryAfterSeconds;
    this.resetTimeMs = resetTimeMs;
  }
}

function parseResetTimestamp(value: string | null): number | undefined {
  if (!value) return undefined;
  const numeric = Number(value);
  if (Number.isFinite(numeric) && numeric > 0) {
    const timestamp = numeric < 1_000_000_000_000 ? numeric * 1000 : numeric;
    return timestamp > Date.now() && timestamp <= Date.now() + 40 * 24 * 60 * 60 * 1000 ? timestamp : undefined;
  }
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) && parsed > Date.now() && parsed <= Date.now() + 40 * 24 * 60 * 60 * 1000
    ? parsed
    : undefined;
}

function parseRetryAfter(value: string | null): number {
  if (!value) return 300;
  const seconds = Number(value);
  const parsed = Number.isFinite(seconds) ? seconds : (Date.parse(value) - Date.now()) / 1000;
  return Math.min(24 * 60 * 60, Math.max(1, Math.ceil(Number.isFinite(parsed) ? parsed : 300)));
}

function quotaResetFromHeaders(response: Response): number | undefined {
  const resetAt = parseResetTimestamp(response.headers.get("X-RateLimit-Reset"));
  const remaining = response.headers.get("X-RateLimit-Remaining");
  return remaining !== null && Number(remaining) <= 0 ? resetAt : undefined;
}

export class ProviderServerError extends Error {
  constructor(message: string = "Upstream provider server error") {
    super(message);
    this.name = "ProviderServerError";
  }
}

export class ProviderValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ProviderValidationError";
  }
}

export interface ProviderConfig {
  baseUrl?: string;
  sanityMinPrice?: number;
  sanityMaxPrice?: number;
  timeoutMs?: number;
  maxFutureSkewMs?: number;
  maxSourceAgeMs?: number;
}

function getProviderErrorDetails(raw: unknown): { code: string; message: string } {
  if (!raw || typeof raw !== "object") return { code: "", message: "" };
  const record = raw as Record<string, unknown>;
  const error = record.error;
  const nested = error && typeof error === "object" ? error as Record<string, unknown> : undefined;
  return {
    code: String(nested?.code || record.code || (typeof error === "string" ? error : "")),
    message: String(nested?.message || record.message || (typeof error === "string" ? error : "")),
  };
}

const MIN_VALID_TIMESTAMP_MS = Date.parse("2020-01-01T00:00:00.000Z");
const MAX_PLAUSIBLE_TIMESTAMP_MS = Date.parse("2100-01-01T00:00:00.000Z");
const DEFAULT_MAX_FUTURE_SKEW_MS = 60_000;
const DEFAULT_MAX_SOURCE_AGE_MS = 7 * 24 * 3600 * 1000;
export const NEUTRAL_SOURCE_LABEL = "Market Data";
export const TICKERLAYER_BRENT_SYMBOL = "BRENTUSD";
export const TICKERLAYER_BRENT_PATH = "/commodities/snapshot/BRENTUSD";

export class TickerLayerProvider {
  private baseUrl: string;
  private sanityMinPrice: number;
  private sanityMaxPrice: number;
  private timeoutMs: number;
  private maxFutureSkewMs: number;
  private maxSourceAgeMs: number;

  constructor(config: ProviderConfig = {}) {
    this.baseUrl = (config.baseUrl || "https://api.tickerlayer.com").replace(/\/+$/, "");
    this.sanityMinPrice = config.sanityMinPrice ?? 10.0;
    this.sanityMaxPrice = config.sanityMaxPrice ?? 250.0;
    this.timeoutMs = config.timeoutMs ?? 8000;
    this.maxFutureSkewMs = config.maxFutureSkewMs ?? DEFAULT_MAX_FUTURE_SKEW_MS;
    this.maxSourceAgeMs = config.maxSourceAgeMs ?? DEFAULT_MAX_SOURCE_AGE_MS;
  }

  /**
   * Fetches latest BRENTUSD commodity snapshot from TickerLayer using x-api-key header.
   * Never uses /api or /v1 prefixes, never passes keys in query parameters, and never
   * retries alternative paths (such as futures CFDs endpoints).
   */
  public async fetchLatestBrentPrice(
    apiKey: string,
    options: { redirect?: "follow" | "error" | "manual"; nowMs?: number } = {}
  ): Promise<ValidatedObservation> {
    const url = `${this.baseUrl}${TICKERLAYER_BRENT_PATH}`;
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), this.timeoutMs);

    let response: Response;
    try {
      response = await fetch(url, {
        method: "GET",
        headers: {
          "x-api-key": apiKey,
          Accept: "application/json",
          "User-Agent": "HAWKLYX/1.0",
        },
        ...(options.redirect ? { redirect: options.redirect } : {}),
        signal: controller.signal,
      });
    } catch (err: unknown) {
      clearTimeout(timeout);
      if (err instanceof Error && err.name === "AbortError") {
        throw new ProviderServerError("Upstream provider request timed out");
      }
      throw new ProviderServerError(`Network error contacting upstream provider: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      clearTimeout(timeout);
    }

    if (response.status === 401) {
      throw new ProviderAuthError("Provider rejected credentials (HTTP 401)");
    }

    if (response.status === 403) {
      // Do NOT treat HTTP 403 as an invalid key or probe alternative endpoints.
      throw new ProviderForbiddenError("Provider denied access to BRENTUSD snapshot (HTTP 403)");
    }

    if (response.status === 429) {
      const retryAfter = parseRetryAfter(response.headers.get("Retry-After"));
      const quotaReset = quotaResetFromHeaders(response);
      throw new ProviderRateLimitedError("Provider rate limited (HTTP 429)", retryAfter, quotaReset);
    }

    if (response.status === 404) {
      throw new ProviderValidationError("Provider resource not found (HTTP 404)");
    }

    let json: TickerLayerCommoditySnapshotRawResponse;
    try {
      json = (await response.json()) as TickerLayerCommoditySnapshotRawResponse;
    } catch {
      throw new ProviderValidationError("Failed to parse provider response JSON");
    }

    if (response.status === 402) {
      const { code, message: rawMessage } = getProviderErrorDetails(json);
      const errorCode = code.toLowerCase();
      const message = rawMessage.toLowerCase();
      if (/(quota|limit|credits|usage)/.test(`${errorCode} ${message}`)) {
        throw new ProviderQuotaExhaustedError("Provider quota restriction (HTTP 402)", quotaResetFromHeaders(response));
      }
      throw new ProviderValidationError("Provider rejected subscription or account access (HTTP 402)");
    }

    if (response.status >= 500) {
      throw new ProviderServerError(`Provider error HTTP ${response.status}`);
    }
    if (!response.ok) {
      const { code, message } = getProviderErrorDetails(json);
      if (/(quota|limit|credits|usage)/.test(`${code} ${message}`.toLowerCase())) {
        throw new ProviderQuotaExhaustedError(`Provider quota restriction (HTTP ${response.status})`, quotaResetFromHeaders(response));
      }
      throw new ProviderValidationError(`Provider rejected request (HTTP ${response.status})`);
    }

    const nowMs = options.nowMs ?? Date.now();
    return this.validateAndTransform(json, new Date(nowMs).toISOString(), quotaResetFromHeaders(response), nowMs);
  }

  /**
   * Validates raw TickerLayer BRENTUSD snapshot JSON and maps it into the canonical HAWKLYX contract.
   * Strictly requires Unix epoch millisecond `last_timestamp` (rejects seconds, future skew beyond
   * tolerance, or stale observations). Never fabricates timestamps or prices.
   */
  public validateAndTransform(
    raw: TickerLayerCommoditySnapshotRawResponse,
    fetchedAt: string = new Date().toISOString(),
    resetTimeMs?: number,
    nowMs: number = Date.parse(fetchedAt) || Date.now()
  ): ValidatedObservation {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      throw new ProviderValidationError("Provider response is empty or not an object");
    }

    if (raw.error !== undefined || (raw.last_price === undefined && raw.message !== undefined)) {
      const details = getProviderErrorDetails(raw);
      const msg = details.message || "Provider returned error payload";
      if (/(quota|limit|credits|usage)/.test(`${details.code} ${msg}`.toLowerCase())) {
        throw new ProviderQuotaExhaustedError("Provider quota restriction", resetTimeMs);
      }
      throw new ProviderValidationError(`Provider returned error payload: ${msg}`);
    }

    // Verify symbol is strictly BRENTUSD
    const symbol = typeof raw.symbol === "string" ? raw.symbol.toUpperCase().trim() : "";
    if (symbol !== TICKERLAYER_BRENT_SYMBOL) {
      throw new ProviderValidationError(`Invalid commodity symbol: expected '${TICKERLAYER_BRENT_SYMBOL}', received '${raw.symbol}'`);
    }

    // Verify last_price numeric and sanity bounds
    const price = raw.last_price;
    if (typeof price !== "number" || Number.isNaN(price) || !Number.isFinite(price)) {
      throw new ProviderValidationError(`Invalid last_price value: ${price}`);
    }

    if (price < this.sanityMinPrice || price > this.sanityMaxPrice) {
      throw new ProviderValidationError(
        `Price ${price} is outside sanity bounds [${this.sanityMinPrice}, ${this.sanityMaxPrice}]`
      );
    }

    // Strictly validate Unix epoch MILLISECOND `last_timestamp`.
    // Rejects missing/malformed values, second-precision values (< 2020-01-01 in ms),
    // microsecond values (>= 2100-01-01 in ms), far-future values, and stale observations.
    const rawTs = raw.last_timestamp;
    if (typeof rawTs !== "number" || !Number.isFinite(rawTs) || !Number.isInteger(rawTs) || rawTs <= 0) {
      throw new ProviderValidationError(`Invalid or missing last_timestamp (expected epoch ms): ${rawTs}`);
    }
    if (rawTs < MIN_VALID_TIMESTAMP_MS || rawTs >= MAX_PLAUSIBLE_TIMESTAMP_MS) {
      throw new ProviderValidationError(`last_timestamp is not a valid epoch millisecond timestamp: ${rawTs}`);
    }
    if (rawTs > nowMs + this.maxFutureSkewMs) {
      throw new ProviderValidationError(`last_timestamp exceeds allowed future clock skew: ${rawTs}`);
    }
    if (nowMs - rawTs > this.maxSourceAgeMs) {
      throw new ProviderValidationError(`last_timestamp is stale (${Math.round((nowMs - rawTs) / 1000)}s old)`);
    }
    const asOf = new Date(rawTs).toISOString();

    const roundedPrice = Math.round(price * 100) / 100;
    const formatted = `$${roundedPrice.toFixed(2)}`;

    const previousClose = typeof raw.prev_close === "number" && Number.isFinite(raw.prev_close) && raw.prev_close > 0
      ? Math.round(raw.prev_close * 1000) / 1000
      : null;
    const change24h = typeof raw.change === "number" && Number.isFinite(raw.change)
      ? Math.round(raw.change * 1000) / 1000
      : null;
    const change24hPercent = typeof raw.change_percent === "number" && Number.isFinite(raw.change_percent)
      ? Math.round(raw.change_percent * 1000) / 1000
      : null;
    const bid = typeof raw.bid === "number" && Number.isFinite(raw.bid) && raw.bid > 0
      ? Math.round(raw.bid * 1000) / 1000
      : null;
    const ask = typeof raw.ask === "number" && Number.isFinite(raw.ask) && raw.ask > 0
      ? Math.round(raw.ask * 1000) / 1000
      : null;

    return {
      code: "BRENT_CRUDE_USD",
      name: "Brent Crude Oil",
      price: roundedPrice,
      currency: "USD",
      unit: "USD / barrel",
      formatted,
      as_of: asOf,
      collected_at: null,
      created_at: null,
      fetched_at: fetchedAt,
      is_stale: false,
      is_synthetic: false,
      source: NEUTRAL_SOURCE_LABEL,
      source_symbol: symbol,
      ...(previousClose !== null ? { previous_close: previousClose } : {}),
      ...(change24h !== null ? { change_24h: change24h } : {}),
      ...(change24hPercent !== null ? { change_24h_percent: change24hPercent } : {}),
      ...(bid !== null ? { bid } : {}),
      ...(ask !== null ? { ask } : {}),
    };
  }
}
