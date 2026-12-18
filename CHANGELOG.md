# Changelog

All notable changes to the **HAWKLYX** project are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

---

## [Unreleased]

## [1.5.0] - 2026-12-19

### Added
- **Full English / Persian Localization & RTL Support**:
  - Complete Persian (`fa`) string catalog (`values-fa/strings.xml`) with 1:1 key parity alongside English (`en`, default).
  - Native Right-to-Left (RTL) layout switching via `LocalLayoutDirection` and `window.decorView.layoutDirection` with zero Activity recreation, preserving navigation state, scroll position, and chart range.
  - Persistent language preference (`app_language`) stored locally in `HawklyxPreferences` without affecting market-data caches or schedules; propagates immediately to both home-screen widgets.
  - Explicit `English` / `فارسی` dropdown menu selector with emerald active indicator and no country flags.
  - Strict bidi and Latin-numeral discipline (`TextDirection.Ltr`, `Locale.US`) ensuring prices (`$90.45`), symbols (`BRENT`, `BRENT_CRUDE_USD`, `USD / barrel`), deltas (`-$1.34 (-1.46%)`), URLs, versions, and chart axes remain accurate and readable in both modes.
- **TickerLayer Attribution Card**:
  - Added a compact clickable `TickerLayer` (`https://tickerlayer.com`) attribution card inside the `SYSTEM SPECIFICATIONS` card in `AboutScreen`, matching the existing `Portfolio` and `GitHub` card styling.
- **Cache-Only Manual Widget Refresh & Animation**:
  - Added a manual refresh button to both `HawklyxWidgetProvider` and `HawklyxIntelligenceWidgetProvider` that strictly reads the latest cached quote from the backend (zero direct upstream requests, zero `?force=true`, zero extra TickerLayer credits).
  - Added an 8-frame clockwise rotation animation rendered via `AppWidgetManager.partiallyUpdateAppWidget`, a brief emerald checkmark on success, immediate idle restoration on failure, in-flight `Mutex` deduplication, and a local 15-second tap cooldown.

### Changed
- **Market Data Provider Migration to TickerLayer**:
  - Migrated active Brent crude collection in `backend/worker/` to TickerLayer (`GET https://api.tickerlayer.com/commodities/snapshot/BRENTUSD` with `x-api-key`), keeping multi-key failover (`TICKERLAYER_API_KEY_1..5`) and epoch-millisecond source-timestamp validation.
  - Removed OilPriceAPI from the active collection path and disabled public `?force=true` upstream forcing.
- **5-Minute Automatic Background Collection**:
  - Updated Cloudflare Worker Cron schedule from `*/15 * * * *` to `*/5 * * * *` with reconciled quota settings (`300/day`, `290` automatic reserve, `10` operator cap, `100/hour`, `3,000/month`).
  - Updated Android automatic sync (`HawklyxSyncWorker`) to a single self-rescheduling 5-minute `OneTimeWorkRequest` chain with source-timestamp monotonicity protection in `HawklyxPreferences`.
- **UI/UX Button Polish**:
  - Replaced standalone circular Home header buttons with a unified dark-mode rounded-rectangle action bar (`RoundedCornerShape(12.dp)`) with subtle divider and full-surface bounded ripple feedback.
  - Updated the About screen back button to a matching `44dp` rounded-rectangle `Surface` with bounded full-area ripple feedback.
- **Application Version**:
  - Bumped `versionName` to `1.5.0` and `versionCode` to `3`, and aligned `AboutScreen` System Specifications to `1.5.0 (Build 3)`.

### Removed
- Removed the in-app manual upstream force-refresh button and public `?force=true` path.

---

## [1.1.0] - 2026-10-19

### Fixed
- **Release Build Startup Crash**: Resolved `java.lang.IllegalAccessError` (`Class kotlin.collections.f extended by class de is inaccessible`) on app startup by removing the erroneous `packageScope` setting under R8 release optimization in `app/build.gradle.kts`.
- **WorkManager & Room R8 Keep Rules**: Added explicit ProGuard keep rules for reflectively instantiated WorkManager database classes (`androidx.work.impl.WorkDatabase_Impl`) in `app/proguard-rules.pro`.

### Changed
- **Release Signing Configuration**: Configured `app/build.gradle.kts` to load release signing properties dynamically from local properties (`local.properties`) or environment variables, removing debug signing from release builds while keeping secrets out of source control.
- **Application Version**: Bumped `versionName` to `1.1.0` and `versionCode` to `2`.

---

## [1.0.0] - 2026-10-19

### Added
- **Dual Home-Screen Widgets**:
  - *Market Snapshot Widget (3×2)*: Ultra-low-overhead glanceable widget showing dominant Brent price, currency denomination, timestamp (`as_of`), freshness status badge (`LIVE`, `STALE`, `SYNCING`, `OFFLINE`, `QUOTA LIMIT`), manual refresh button, and one-tap app launch.
  - *Market Intelligence Widget (4×3)*: Enhanced widget with live bitmap sparkline mini-chart, 24-hour price change metric, session progress, and session baseline price.
- **Interactive Jetpack Compose Application**:
  - *Hero Market Screen*: Real-time Brent crude quote with high-contrast luxury dark theme (`#101311` charcoal background, `#62E59A` emerald accents, `#F4F6F4` typography).
  - *Market History Chart*: Interactive historical chart supporting multi-range selections (`1D`, `1W`, `1M`, `1Y`, `ALL`) with smooth quadratic Bezier curve rendering, touch indicator, min/max guides, and range-specific downsampling.
  - *Market Session Calendar*: Real-time tracking of ICE London Brent trading sessions (open, closed, weekend, pre-market) with local device time presentation.
  - *Price Change Calculations*: Verified 24-hour change and market session baseline delta calculations with directional color coding (emerald for gains, ruby for declines, platinum for flat).
  - *About & Transparency Screen*: Complete architectural disclosure, quota transparency, developer portfolio and GitHub links, and legal attributions.
- **Cloudflare Worker Edge Coordination Engine (`backend/worker/`)**:
  - *SQLite Durable Object Singleton*: Cross-isolate coordinator (`HawklyxCoordinator`) preventing duplicate upstream requests and enforcing global quotas across worldwide edge datacenters.
  - *Multi-Account Allowance Pooling*: Rotates across up to 5 authorized OilPriceAPI accounts using least-used selection to maintain free-tier quota compliance.
  - *Request Coalescing*: In-flight deduplication combining concurrent client refreshes into a single upstream fetch.
  - *Persistent State*: Survives edge isolate recycles, maintaining quota usage counters, account quarantine states, and the last-known-good price observation.
  - *Sanitized Health Endpoint*: `/health` route reporting operational metrics without exposing API keys or token fragments.
- **Offline & Low-Connectivity Resilience**:
  - Local SQLite and SharedPreferences caching (`HawklyxPreferences`) ensuring offline usability without zeroing out prices or showing blank screens.
  - 3-minute cooldown safeguard enforced both on client and server to prevent accidental request exhaustion.
  - Android WorkManager periodic background sync (`HawklyxSyncWorker`) maintaining freshness at a 15-minute cadence.

### Changed
- Upgraded edge daily budget architecture to 250 requests/day, divided into 110 requests reserved for automated cron collection and 140 requests for manual on-demand refreshes.
- Optimized sparkline rendering to generate cached bitmaps without re-measuring on every frame.
- Refined widget layout typography and touch targets for Android 8.0 (API 26) through Android 15 (API 37).

### Fixed
- Fixed race condition where concurrent widget refresh clicks could trigger multiple simultaneous network requests.
- Fixed timezone offset handling when displaying ICE exchange session start/end times in local device time.
- Preserved last-known-good valid price observation when upstream returns synthetic or stale markers during weekend market closures.

### Security
- Zero upstream API keys or secrets in Android client application, APK, or repository code.
- Strict price bounds anomaly validation ($10.00 to $250.00 / bbl) discarding corrupt upstream payloads before client delivery.
- Android `network_security_config.xml` prohibiting cleartext HTTP traffic across all environments.
- Sanitized edge logging and health endpoints preventing credential leakage in operational monitoring.

### Infrastructure
- Configured automated GitHub Actions continuous integration pipeline for both Android and Cloudflare Worker.
- Added Dependabot automated dependency scanning and updates for GitHub Actions, npm, and Gradle.
- Established repository health assets, including issue templates, pull request template, security policy, and contributing guidelines.
- Created local build and test verification pipeline covering 127 Android unit tests and 69 Worker tests.

---

[Unreleased]: https://github.com/Greenhawk5/HAWKLYX/compare/1.5.0...HEAD
[1.5.0]: https://github.com/Greenhawk5/HAWKLYX/releases/tag/1.5.0
[1.1.0]: https://github.com/Greenhawk5/HAWKLYX/releases/tag/v1.1.0
[1.0.0]: https://github.com/Greenhawk5/HAWKLYX/releases/tag/v1.0.0
