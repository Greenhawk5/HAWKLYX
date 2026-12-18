# HAWKLYX Repository Hardening & Security Architecture

This document outlines the real security controls, architectural defenses, defense-in-depth measures, and operational limitations implemented across the **HAWKLYX** repository, Android application, and Cloudflare Worker edge service.

---

## 1. Zero-Secret Client Architecture

- **No Upstream Keys in APK**: The Android application and home-screen widgets contain zero API keys, authorization tokens, database strings, or third-party secrets. Decompiling the APK yields no upstream provider credentials.
- **Client-to-Worker Decoupling**: All market observations and historical chart queries route strictly through the self-hosted Cloudflare Worker edge endpoint (`https://hawklyx-backend.hawkroid.workers.dev/api/v1/...`).
- **Network Security Configuration**: Android enforces TLS 1.2+ encrypted communication and explicitly denies cleartext HTTP (`android:cleartextTrafficPermitted="false"` in `app/src/main/res/xml/network_security_config.xml`).

---

## 2. Cloudflare Worker Edge Hardening

- **Durable Object SQLite Singleton**: Incoming requests are coordinated by a centralized singleton Durable Object (`HawklyxCoordinator`). This prevents edge isolate race conditions and enforces global budgets (`300` requests/day: `290` reserved for automated 5-minute cron collection, `10` capped for operator recovery; `3,000` requests/month) across edge datacenters.
- **Public Cache-Only Reads**: Public client requests to `/api/v1/price/latest` (including manual widget refresh taps) return cached backend data only; public `?force=true` upstream forcing is disabled.
- **Request Coalescing**: Concurrent collection paths share an in-flight upstream fetch, preventing thundering herds.
- **Provider Fail-Closed Validation**: The Worker strictly checks upstream prices against realistic commodity boundaries ($10.00 to $250.00 per barrel) and validates epoch-millisecond source timestamps with monotonicity protection. If an upstream payload contains anomalies, out-of-bounds quotes, or HTTP errors, the Worker discards the payload and preserves the last-known-good observation.
- **Multi-Key Primary-Slot-First Failover & Quarantine**: The edge service supports up to 5 authorized `TICKERLAYER_API_KEY_1..5` secrets using primary-slot-first failover. Invalid credentials (`401`) are quarantined; rate limits (`429`) enforce cooldowns; entitlement errors (`403`) do not trigger alternative endpoint bypasses.
- **Sanitized Edge Telemetry**: The `/health` endpoint outputs only aggregate quota counts and quarantine flags (`configured: true`, `quarantined: false`), stripping API keys and token fragments.

---

## 3. Repository and CI/CD Hardening

- **Strict Git Ignore Rules**: `.gitignore` comprehensively ignores local environment secrets (`.dev.vars`, `.env`), sensitive developer notes (`/note/`), local credential lists (`**/keys.txt`), Android release keystores (`*.keystore`, `*.jks`), local SDK configurations (`local.properties`), and build directories (`build/`, `.gradle/`, `.wrangler/`, `node_modules/`).
- **Least-Privilege GitHub Actions Permissions**: All CI workflows declare explicit top-level read-only permissions (`permissions: contents: read`). Workflows have no write access to code, releases, or pull requests.
- **Non-Deploying CI Validation**: The CI pipeline executes `npm run build` (`wrangler deploy --dry-run`) and Gradle unit tests. CI never provisions production secrets or performs automated deployments.
- **Dependabot Automation**: Weekly automated dependency scanning covers GitHub Actions, npm dependencies, and Gradle build plugins to identify and prompt updates for known vulnerabilities.

---

## 4. Known Threat Model Limitations

HAWKLYX is designed for non-commercial, personal, and educational monitoring. Contributors and users should be aware of the following architectural and operational constraints:

1. **Upstream Provider Dependency**: HAWKLYX relies on the TickerLayer `BRENTUSD` commodity snapshot endpoint (indicative/derived reference price). Upstream API downtime, schema changes, or quota alterations may affect data freshness.
2. **Cloudflare Durable Object Requirements**: Deploying the Cloudflare Worker backend requires a Cloudflare Workers Paid plan to provision SQLite Durable Objects in production. Local testing using `wrangler dev` simulates Durable Objects locally without costs.
3. **Public Edge Endpoint Access**: The Worker `/api/v1/price/latest` route is publicly queryable to allow the Android widget to fetch updates without embedded client API keys. Excessive external traffic is bounded by the Worker's SQLite rate-limiting and quota exhaustion safeguards.
4. **Offline Cache Age**: While the Android client cleanly falls back to cached prices during network outages, users must rely on the displayed `as_of` timestamp to assess quote freshness. Quotes are not guaranteed exchange-grade tick data.
