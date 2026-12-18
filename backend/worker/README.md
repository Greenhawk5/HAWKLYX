# HAWKLYX Edge Service & Coordination Engine

Cloudflare Worker edge service and resilience layer for the HAWKLYX Brent crude oil monitor.

## Architecture & Cross-Isolate Coordination

In a distributed edge environment like Cloudflare Workers, incoming client requests are routed across many independent global edge isolates. In-memory singletons cannot enforce cross-isolate budgets or prevent duplicate upstream queries.

HAWKLYX implements a centralized coordination architecture using a **Cloudflare SQLite Durable Object** (`HawklyxCoordinator`):

```text
Edge Request (Worker Isolate A) ──┐
Edge Request (Worker Isolate B) ──┼──▶ HawklyxCoordinator (Singleton Durable Object)
Edge Request (Worker Isolate C) ──┘        ├── Shared SQLite Persistence (cache, quotas, state)
                                           ├── Atomic 3-minute cooldown enforcement
                                           ├── Global in-flight request coalescing
                                           ├── Multi-account rotation & 401/402/429 quarantine
                                           └── Last-known-good preservation (non-stale/synthetic)
                                                    │ (Only when cache expired & outside cooldown)
                                                    ▼
                                           OilPriceAPI (`GET /prices/latest?by_code=BRENT_CRUDE_USD`)
```

### Key Reliability Guarantees
1. **Cross-Isolate Atomic Quotas**: All Worker isolates route to the deterministic singleton Durable Object (`env.COORDINATOR.getByName("global")`). Quota counts and the global daily budget of 250 requests (110 automatic reserve, 140 manual cap) cannot be exceeded by concurrency across multiple edge datacenters.
2. **Persistent SQLite State**: Quota usage, account quarantine states, cooldown timestamps, and the last known-good price observation survive Worker isolate restarts, redeployments, and edge evictions.
3. **Global Request Coalescing**: If 50 clients tap refresh simultaneously when the cache expires, all 50 await the exact same single in-flight upstream fetch.
4. **Preservation of Last Known-Good Price**: Valid observations with `stale: true` or `synthetic: true` are served with status `stale` but **never overwrite** the last known-good valid observation. If upstream later fails, the last known-good price is preserved.
5. **Enforced Cooldown**: Both forced manual refreshes and ordinary requests respect the 3-minute server-side cooldown.
6. **Zero Secret Leaks**: `/health` outputs sanitized operational health metrics (`slot`, `configured`, `active`, `used_today`, `remaining_estimate`, `quarantine_reason`) without revealing API keys or token fragments.

### Quota Reset Semantics

HAWKLYX's internal automatic/manual counters and per-key safety counters use a **UTC calendar day** (`00:00:00 UTC` boundary). Durable Object initialization, every price/health request, Cron invocation, and the daily alarm all evaluate that boundary; the alarm is maintenance support, not the only reset mechanism. Internal account-cap exhaustion clears at the UTC boundary. Provider-side quota restrictions remain quarantined until a valid provider reset timestamp is observed; if no reset is supplied, the affected credential stays quarantined for operator review. A provider-wide `429` cooldown is persisted separately and is not cleared by the UTC counter reset.

The internal 250-request budget and 50-per-slot limits are protective application limits. They do not assert that five keys have independent provider allowances or that provider quotas reset at UTC midnight. Provider plans can use different windows; consult the account's provider dashboard and reset headers before restoring a credential.

---

## Configuration & Wrangler Bindings

Configuration is specified in [`wrangler.jsonc`](file:///backend/worker/wrangler.jsonc):

```jsonc
{
  "$schema": "node_modules/wrangler/config-schema.json",
  "name": "hawklyx-backend",
  "main": "src/index.ts",
  "compatibility_date": "2024-10-01",
  "compatibility_flags": ["nodejs_compat"],
  "durable_objects": {
    "bindings": [
      {
        "name": "COORDINATOR",
        "class_name": "HawklyxCoordinator"
      }
    ]
  },
  "migrations": [
    {
      "tag": "v1",
      "new_sqlite_classes": ["HawklyxCoordinator"]
    }
  ],
  "vars": {
    "DEFAULT_UPSTREAM_INTERVAL_MINUTES": "15",
    "MANUAL_REFRESH_COOLDOWN_SECONDS": "180",
    "MAX_DAILY_QUOTA_PER_ACCOUNT": "50",
    "GLOBAL_DAILY_BUDGET": "250",
    "AUTOMATIC_RESERVE_BUDGET": "110",
    "MANUAL_BUDGET_CAP": "140",
    "PRICE_SANITY_MIN": "10",
    "PRICE_SANITY_MAX": "250"
  }
}
```

> **Note on Cloudflare Plan Requirements**: Cloudflare Durable Objects require a Workers Paid subscription on the Cloudflare account when deployed to production.

---

## Secrets Management

Upstream API keys must **NEVER** be committed to Git, embedded in client code, or printed to terminal/chat.

### Development Environment
For local development, copy `.dev.vars.example` to `.dev.vars` (which is git-ignored):
```bash
cp .dev.vars.example .dev.vars
```
Edit `.dev.vars` with your testing keys:
```ini
OILPRICEAPI_KEY_1="your_testing_key_1"
OILPRICEAPI_KEY_2="your_testing_key_2"
```

### Production Deployment Secrets
In production, provision secrets securely using the Wrangler CLI:
```bash
npx wrangler secret put OILPRICEAPI_KEY_1
npx wrangler secret put OILPRICEAPI_KEY_2
npx wrangler secret put OILPRICEAPI_KEY_3
npx wrangler secret put OILPRICEAPI_KEY_4
npx wrangler secret put OILPRICEAPI_KEY_5
```
Wrangler will prompt interactively for each secret value without printing it to shell history.

---

## Local Verification Commands

Run all local validation checks before deploying:

```bash
# 1. Typecheck TypeScript sources
npm run typecheck

# 2. Run all Vitest unit and integration test suites
npm test

# 3. Check dependencies and security vulnerabilities
npm audit

# 4. Validate bundling, Wrangler schema, bindings, and DO migrations
npm run build
```

---

## Production Deployment Command

Once secrets have been set, deploy to Cloudflare:
```bash
npm run deploy
```
This deploys the Worker script along with the `v1` Durable Object SQLite migration.

---

## Temporary Operator Quota Diagnostic

The reviewed local build adds `GET /__operator/quota-diagnostics`. It reads the existing coordinator SQLite rows only. The route requires a `HAWKLYX_DIAGNOSTIC_TOKEN` Worker secret of at least 32 characters, uses no CORS response, and does not call the health, reset, maintenance, or provider paths. Do not invoke this endpoint until the diagnostic build has been reviewed and explicitly deployed; the active production deployment is not changed by these instructions.

1. Generate a random 32-byte token in an approved password manager and store it there.
2. Only after review and explicit deployment approval, deploy this code from `backend/worker` without the diagnostic secret. The route stays closed and returns 404 until the secret is configured:

   ```powershell
   npx wrangler deploy
   ```

   Record the version ID and verify the deployment is serving this build before continuing.
3. From `backend/worker`, set the Worker secret interactively:

   ```powershell
   npx wrangler secret put HAWKLYX_DIAGNOSTIC_TOKEN
   ```

   Enter the token at Wrangler's prompt. Wrangler may create a new deployment when applying a secret; record and verify that version too. Do not put the token in a command argument, `.dev.vars`, source control, or a log.
4. Enter the same token through a hidden PowerShell prompt and issue one GET:

   ```powershell
   $secureToken = Read-Host "Diagnostic token" -AsSecureString
   $tokenPtr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secureToken)
   try {
     $env:HAWKLYX_DIAGNOSTIC_TOKEN = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($tokenPtr)
     Invoke-RestMethod -Method Get `
       -Uri "https://hawklyx-backend.hawkroid.workers.dev/__operator/quota-diagnostics" `
       -Headers @{ Authorization = "Bearer $env:HAWKLYX_DIAGNOSTIC_TOKEN" }
   }
   finally {
     [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($tokenPtr)
     Remove-Item Env:\HAWKLYX_DIAGNOSTIC_TOKEN -ErrorAction SilentlyContinue
     Remove-Variable secureToken, tokenPtr -ErrorAction SilentlyContinue
   }
   ```

   Run in a private terminal with PowerShell transcription disabled. Do not paste the authorization header into a browser URL or share the returned diagnostics. The endpoint returns 404 for missing/invalid authentication and never exposes upstream key values.
5. Once the evidence has been reviewed, remove this temporary secret through the approved operator process (`npx wrangler secret delete HAWKLYX_DIAGNOSTIC_TOKEN`). The endpoint then fails closed.

---

## Controlled Operator Price Attempt

The reviewed build also adds `POST /__operator/price-fetch-once`. It is disabled until a separate `HAWKLYX_OPERATOR_TOKEN` Worker secret (at least 32 characters) is configured. It requires an explicit slot (1–5) and UUID operation ID, performs normal initialization and the UTC reset before eligibility checks, counts the request against the manual budget, and makes at most one provider call. The UUID is durably claimed before provider I/O; replaying it cannot repeat an ambiguous request. It never falls back to another key. A failure preserves provider quota quarantines and the last-known-good observation.

Before choosing a slot, have the authorized secret owner or provisioning record verify the slot-to-provider-account assignment and confirm that the account/key is enabled for the Brent latest-price endpoint. Wrangler can list configured secret names but cannot reveal or identify their values. Do not infer the mapping from provider usage totals, print a key, or send a key value through chat or logs. If the slot mapping cannot be attested, stop without invoking the operation.

After the reviewed code is deployed, configure the separate operator token interactively (`npx wrangler secret put HAWKLYX_OPERATOR_TOKEN`), then verify the resulting deployment/version and the diagnostic `build_id`. From a private PowerShell terminal with transcription disabled, invoke exactly one attempt using the verified slot:

```powershell
$secureToken = Read-Host "Operator token" -AsSecureString
$tokenPtr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secureToken)
try {
  $env:HAWKLYX_OPERATOR_TOKEN = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($tokenPtr)
  $operationId = [guid]::NewGuid().ToString()
  $body = @{ slot = 1; operation_id = $operationId } | ConvertTo-Json -Compress
  Invoke-RestMethod -Method Post `
    -Uri "https://hawklyx-backend.hawkroid.workers.dev/__operator/price-fetch-once" `
    -Headers @{ Authorization = "Bearer $env:HAWKLYX_OPERATOR_TOKEN" } `
    -ContentType "application/json" -Body $body
}
finally {
  [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($tokenPtr)
  Remove-Item Env:\HAWKLYX_OPERATOR_TOKEN -ErrorAction SilentlyContinue
  Remove-Variable secureToken, tokenPtr, operationId, body -ErrorAction SilentlyContinue
}
```

The response reports the UTC reset marker, whether the reset committed, the chosen slot, whether the provider was contacted, a sanitized outcome, and the observation timestamp. Verify it against the authenticated diagnostics and structured logs using `operation_id`; do not retry with another slot after an authentication, quota, rate-limit, or provider error. The same operation ID is permanently one-use in Durable Object SQLite. Remove the temporary operator secret after recovery review (`npx wrangler secret delete HAWKLYX_OPERATOR_TOKEN`).
