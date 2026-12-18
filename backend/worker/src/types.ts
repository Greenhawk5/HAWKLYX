/**
 * HAWKLYX Types & Data Contracts
 * Defines the upstream market-data provider schema and the downstream HAWKLYX client contract.
 */

export interface CoordinatorClient {
  handlePriceRequest(options?: { force?: boolean; requestClass?: "automatic" | "manual"; triggerSource?: "client" | "cron" }): Promise<{
    body: HawklyxPriceResponse;
    status: number;
  }>;
  handleHistoryRequest(options?: {
    range?: string;
    resolution?: string;
    instrument?: string;
  }): Promise<{
    body: HawklyxHistoryResponse;
    status: number;
  }>;
  getHealth(): Promise<HealthStatusResponse>;
  getQuotaDiagnostics(): Promise<QuotaDiagnosticsResponse>;
  handleOperatorPriceFetchOnce(slot: number, operationId: string): Promise<OperatorFetchOnceResult>;
}

export interface Env {
  // Encrypted secret slots for authorized TickerLayer multi-key failover pool (1-5)
  TICKERLAYER_API_KEY_1?: string;
  TICKERLAYER_API_KEY_2?: string;
  TICKERLAYER_API_KEY_3?: string;
  TICKERLAYER_API_KEY_4?: string;
  TICKERLAYER_API_KEY_5?: string;

  // Cloudflare Durable Object for atomic multi-isolate coordination
  COORDINATOR?: DurableObjectNamespace;
  // Temporary operator-only, read-only diagnostics token. Configure as a Worker secret.
  HAWKLYX_DIAGNOSTIC_TOKEN?: string;
  // Separate secret for the state-changing, single-attempt operator operation.
  HAWKLYX_OPERATOR_TOKEN?: string;

  // Configurable operational policies
  DEFAULT_UPSTREAM_INTERVAL_MINUTES?: string;
  MANUAL_REFRESH_COOLDOWN_SECONDS?: string;
  MAX_HOURLY_QUOTA_PER_ACCOUNT?: string;
  MAX_DAILY_QUOTA_PER_ACCOUNT?: string;
  MAX_MONTHLY_QUOTA_PER_ACCOUNT?: string;
  GLOBAL_DAILY_BUDGET?: string;
  GLOBAL_MONTHLY_BUDGET?: string;
  AUTOMATIC_RESERVE_BUDGET?: string;
  MANUAL_BUDGET_CAP?: string;
  PRICE_SANITY_MIN?: string;
  PRICE_SANITY_MAX?: string;
  PRICE_CLOCK_SKEW_MS?: string;
}

export interface OperatorFetchOnceResult {
  operation_id: string;
  status: "attempted" | "rejected" | "already_used";
  reset_committed: boolean;
  persisted_utc_day: string | null;
  slot: number | null;
  provider_contacted: boolean | null;
  provider_outcome: "success" | "stale_observation" | "provider_quota" | "rate_limited" | "invalid_auth" | "provider_unavailable" | "invalid_response" | "provider_error" | "not_attempted" | "in_progress" | "already_completed";
  rejection_reason: string | null;
  observation_timestamp: string | null;
  observation?: Pick<ValidatedObservation, "price" | "as_of" | "fetched_at" | "is_stale" | "is_synthetic">;
}

export interface QuotaDiagnosticsResponse {
  diagnostic_version: 1;
  build_id: string;
  read_only: true;
  observed_at: string;
  storage_status: "ok" | "unavailable";
  code_capabilities: {
    persisted_reset_day_authority: true;
    atomic_daily_reset: true;
    atomic_request_accounting: true;
  };
  reset: {
    persisted_utc_day: string | null;
    current_utc_day: string;
    reset_would_run_before_next_request: boolean;
  };
  counters: {
    automatic: number;
    manual: number;
    global_total: number;
  };
  provider_cooldown: {
    expires_at: string | null;
    active: boolean;
    stored_timestamp_valid: boolean;
  };
  accounts: Array<{
    slot: number;
    configured: boolean;
    persisted_row_present: boolean;
    used_today: number;
    internal_eligible: boolean;
    eligible_after_pending_reset: boolean;
    inactive_reasons: string[];
    quarantine: {
      reason: string | null;
      expires_at: string | null;
      active: boolean;
    };
  }>;
  request_assessment: {
    automatic: {
      rejected_before_upstream: boolean;
      rejection_reason: string | null;
      eligible_account_count: number;
      selected_slot: number | null;
    };
    manual: {
      rejected_before_upstream: boolean;
      rejection_reason: string | null;
      eligible_account_count: number;
      selected_slot: number | null;
    };
  };
  default_price_request: {
    request_class: "automatic";
    forced: false;
    cached_observation_present: boolean;
    cache_is_fresh: boolean;
    outcome: "market_closed" | "fresh_cache" | "upstream_cooldown_cache" | "quota_rejected" | "upstream_attempt_permitted" | "state_unavailable";
    upstream_call_would_be_attempted: boolean;
    rejected_by_quota_before_upstream: boolean;
    rejection_reason: string | null;
  };
}

/**
 * Raw response format from TickerLayer Commodities Snapshot endpoint
 * GET https://api.tickerlayer.com/commodities/snapshot/BRENTUSD
 */
export interface TickerLayerCommoditySnapshotRawResponse {
  symbol?: string;
  bid?: number;
  ask?: number;
  bid_size?: number;
  ask_size?: number;
  last_price?: number;
  last_timestamp?: number;
  prev_close?: number;
  change?: number;
  change_percent?: number;
  error?: string | { code?: string; message?: string };
  message?: string;
}

/**
 * Validated in-memory observation representation
 */
export interface ValidatedObservation {
  code: string;
  name: string;
  price: number;
  currency: string;
  unit: string;
  formatted: string;
  as_of: string;
  collected_at: string | null;
  created_at: string | null;
  fetched_at: string;
  is_stale: boolean;
  is_synthetic: boolean;
  source: string;
  previous_close?: number | null;
  change_24h?: number | null;
  change_24h_percent?: number | null;
  bid?: number | null;
  ask?: number | null;
  source_symbol?: string | null;
}

export type HawklyxStatus =
  | "fresh"
  | "stale"
  | "market_closed"
  | "refreshing"
  | "provider_unavailable"
  | "quota_exhausted"
  | "no_data"
  | "invalid_provider_response";

/**
 * Authoritative market state representation for global Brent trading.
 */
export interface MarketStateInfo {
  is_open: boolean;
  status: "open" | "closed";
  session: "regular" | "weekend_closed" | "daily_break" | "holiday_closed";
  next_open_at: string | null;
  description: string;
}

/**
 * Public HAWKLYX API Response Contract
 * Consumed by the Android application and widget.
 * NEVER exposes upstream credentials, authorization headers, or private provider internals.
 */
export interface HawklyxPriceResponse {
  status: HawklyxStatus;
  data: ValidatedObservation | null;
  message: string;
  next_refresh_allowed_at: string | null;
  server_time: string;
  market?: MarketStateInfo;
}

export interface AccountHealthInfo {
  slot: number;
  configured: boolean;
  active: boolean;
  used_today: number;
  remaining_estimate: number;
  used_this_hour?: number;
  used_this_month?: number;
  quarantine_reason?: string;
}

export interface HealthStatusResponse {
  status: "ok" | "degraded" | "exhausted";
  service: "HAWKLYX Edge Service";
  version: string;
  configured_accounts: number;
  active_accounts: number;
  total_requests_today: number;
  daily_budget: number;
  total_requests_this_month?: number;
  monthly_budget?: number;
  automatic_requests_today?: number;
  manual_requests_today?: number;
  automatic_reserve?: number;
  manual_budget_cap?: number;
  has_cached_observation: boolean;
  last_successful_fetch: string | null;
  cache_age_seconds: number | null;
  accounts: AccountHealthInfo[];
}

export interface HistoricalDataPoint {
  timestamp: string;      // Canonical ISO timestamp for this point (bucket hour or trading date)
  price: number;          // Closing or canonical price
  formatted: string;      // Formatted currency string
  as_of: string;          // Provider market observation timestamp
  fetched_at: string;     // Edge ingestion timestamp
  open?: number;          // OHLC aggregate open
  high?: number;          // OHLC aggregate high
  low?: number;           // OHLC aggregate low
  close?: number;         // OHLC aggregate close
  sample_count?: number;  // Number of genuine samples in aggregate
  is_complete?: boolean;  // True if trading day has full observation coverage
}

export interface HistorySummary {
  first_price: number;
  latest_price: number;
  change_absolute: number;
  change_percent: number;
  high: number;
  low: number;
}

export interface HawklyxHistoryResponse {
  status: "success" | "empty" | "error";
  instrument: string;
  currency: string;
  unit: string;
  range: string;
  resolution: string;
  collection_start_date: string | null;
  earliest_timestamp: string | null;
  latest_timestamp: string | null;
  count: number;
  points: HistoricalDataPoint[];
  summary: HistorySummary | null;
  is_partial: boolean;
  server_time: string;
  message?: string;
}

