<div align="center">

![HAWKLYX — Brent Crude Monitor Banner](doc/banner.png)

# HAWKLYX

### Brent Crude Monitor · Android Widgets · Cloudflare Edge

**Follow Brent crude oil prices from your Android home screen.**

[Repository](https://github.com/Greenhawk5/HAWKLYX) ·
[Features](#-features) ·
[Screenshots](#-screenshots) ·
[Getting Started](#-getting-started) ·
[Security](#-security--privacy)

[![CI](https://github.com/Greenhawk5/HAWKLYX/actions/workflows/ci.yml/badge.svg)](https://github.com/Greenhawk5/HAWKLYX/actions/workflows/ci.yml)
[![Version](https://img.shields.io/badge/Version-1.5.0-62E59A?style=for-the-badge)](https://github.com/Greenhawk5/HAWKLYX/tree/1.5.0)
![Android](https://img.shields.io/badge/Android-8.0%2B-3DDC84?style=for-the-badge&logo=android&logoColor=white)
![Kotlin](https://img.shields.io/badge/Kotlin-Android-7F52FF?style=for-the-badge&logo=kotlin&logoColor=white)
![Jetpack Compose](https://img.shields.io/badge/Jetpack_Compose-UI-4285F4?style=for-the-badge&logo=jetpackcompose&logoColor=white)
![Cloudflare](https://img.shields.io/badge/Cloudflare-Workers%20%2B%20Durable%20Objects-F38020?style=for-the-badge&logo=cloudflare&logoColor=white)
[![License: MIT](https://img.shields.io/badge/License-MIT-F5C542?style=for-the-badge)](LICENSE)

![Instrument](https://img.shields.io/badge/Instrument-BRENT_CRUDE_USD-1B3025?style=flat-square)
![Architecture](https://img.shields.io/badge/Architecture-Edge--coordinated-263B32?style=flat-square)
![Secrets](https://img.shields.io/badge/Secrets-Server--side_only-263B32?style=flat-square)
![Visits](https://badges.pufler.dev/visits/Greenhawk5/HAWKLYX)

</div>

---

## ✦ About

**HAWKLYX** is an Android application for monitoring Brent crude oil prices (`BRENT_CRUDE_USD`). It combines a dark market interface with full English (`en`) and Persian (`fa`) RTL support, two Android home-screen widgets with cache-only animated manual refresh, interactive historical charts, and a Cloudflare Worker backend that collects quotes every 5 minutes and preserves the last verified observation when the provider is unavailable.

The guiding principle is simple: **market data should be easy to glance at, honest about its freshness, and resilient when connectivity or upstream services fail.**

> A clear market snapshot at a glance. Deeper historical context when you need it.

## ✦ At a glance

| | |
|---|---|
| **Instrument** | Brent crude oil, quoted in USD per barrel (`BRENT_CRUDE_USD`) |
| **Android app** | Kotlin, Jetpack Compose, Android home-screen widgets |
| **Languages** | English (`en`, default LTR) and Persian (`fa`, full RTL) |
| **Minimum Android version** | Android 8.0 (API 26) |
| **Backend** | Cloudflare Workers + SQLite-backed Durable Objects |
| **Collection schedule** | Every 5 minutes via Cron Trigger (`*/5 * * * *`) |
| **Market data provider** | [TickerLayer](https://tickerlayer.com) (`BRENTUSD` commodity snapshot — indicative, derived reference price) |
| **Historical data** | Verified hourly observations and daily rollups |
| **License** | MIT — see [`LICENSE`](LICENSE) |
| **Release version** | `1.5.0` (Build 3) — Git tag [`1.5.0`](https://github.com/Greenhawk5/HAWKLYX/tree/1.5.0) |

## ✦ Features

| **📊 Market Snapshot widget** | **📈 Market Intelligence widget** |
|:---|:---|
| Compact `3×2` home-screen quote card. | Larger `4×3` quote-and-chart layout. |
| Prominent Brent price and `USD / barrel` denomination. | Mini-chart rendered from recorded observations only. |
| Market status, freshness, and source timestamp. | Price-change metrics and market context. |
| Cache-only manual refresh with 8-frame clockwise spin animation and checkmark feedback. | Cache-only manual refresh with local 15-second cooldown and failure preservation. |
| Respects English (LTR) and Persian (RTL) selection automatically. | Respects English (LTR) and Persian (RTL) selection automatically. |

| **🧭 Interactive market history** | **🌐 Bilingual UI & RTL support** |
|:---|:---|
| Select `1D`, `1W`, `1M`, `6M`, or `1Y` ranges. | Full English (`en`, default) and Persian (`fa`) translations bundled locally. |
| Inspect individual observations with horizontal scrubbing. | Explicit `English` / `فارسی` dropdown menu inside a unified Home action bar. |
| Review range summaries and high/low context. | Native RTL layout direction switching with zero Activity recreation. |
| Hourly observations and daily rollups for longer ranges. | Preserves scroll, navigation, chart range, and Latin numerals for market prices. |
| Partial-history indicators when a range is not fully populated. | Market-aware emerald, red, and amber status palette across app and widgets. |

### Reliability by design

- **Server-side provider credentials:** TickerLayer API keys remain encrypted in Cloudflare Worker Secrets and are never embedded in the Android client.
- **Coordinated upstream requests:** a SQLite-backed Durable Object centralizes quota limits, request coalescing, and multi-key failover (`TICKERLAYER_API_KEY_1..5`).
- **5-minute backend-first collection:** one scheduled Worker Cron cycle (`*/5 * * * *`) serves all connected Android devices; clients never call TickerLayer directly.
- **Cache-only manual widget refresh:** tapping refresh on either widget fetches only the latest persisted backend quote (zero extra upstream calls, zero `?force=true`), with in-flight `Mutex` deduplication and a local 15-second cooldown.
- **Monotonic timestamps & sanity checks:** epoch-millisecond source timestamps are kept separate from fetch/sync times; older or implausible quotes (`$10–$250/bbl`) cannot overwrite valid data.
- **Last-known-good preservation:** provider or network failures preserve the last verified quote instead of fabricating values.
- **Self-rescheduling Android sync:** `HawklyxSyncWorker` coordinates a single 5-minute `OneTimeWorkRequest` chain while respecting Android Doze and Battery Saver constraints.

---

## ✦ Screenshots

Explore the HAWKLYX product experience across its Android home-screen widgets, the main market overview, interactive historical charts, and architectural transparency screens.

### Android Home-Screen Widgets

Glanceable, low-overhead widgets engineered to deliver live Brent crude quotes and analytical trends directly to your Android launcher.

| Market Snapshot Widget (3×2) | Market Intelligence Widget (4×3) |
|:---:|:---:|
| ![HAWKLYX Market Snapshot Widget (3x2)](doc/screenshots/widget1.png) | ![HAWKLYX Market Intelligence Widget (4x3)](doc/screenshots/widget2.png) |
| **Instant Glanceable Spot Quote**<br>High-contrast Brent price numeral ($108.23), live freshness status badge (`LIVE`), 24-hour delta pill (`-1.56%`), source observation timestamp, and direct manual refresh trigger. | **Historical Mini-Chart & Trends**<br>Real-time sparkline trajectory, high/low range boundaries ($109.95 / $107.03), 7-day movement metrics (`-1.37%`), and active trading session context. |

---

### Home Screen — Market Overview & History (English)

The primary application interface features a unified dark action bar (language dropdown and About button with full-surface bounded ripple), immediate market awareness, 5-minute sync countdowns, interactive chart scrubbing, and contract specifications.

| Live Spot & 5-Min Edge Cadence | Interactive History & Specifications |
|:---:|:---:|
| ![HAWKLYX Home Screen — Spot Price and 5-Minute Scheduled Edge Cadence](doc/screenshots/home1.jpg) | ![HAWKLYX Home Screen — Interactive Market History and Specifications](doc/screenshots/home2.jpg) |
| **Live Spot & Edge Cadence**<br>Unified `文A` / `i` action bar, hero Brent quote (`$90.42 USD / barrel`), `LIVE` badge, 24h delta (`+1.05%`), source observation (`01:25:16`), last edge sync (`01:25:17`), and 5-minute sync countdown (`03:27`). | **Interactive Charting & Specs**<br>Touch inspection with horizontal scrubbing, multi-timeframe range selection (`1D`, `1W`, `1M`, `6M`, `1Y`), range delta (`-$1.37 / -1.49%`), high/low bounds (`L: $82.80` / `H: $97.71`), and contract specifications. |

---

### Persian Localization & Native RTL Support

Switching to `فارسی` via the dropdown menu mirrors the entire application layout natively while preserving Latin numerals, market symbols, prices, and chart axis ordering.

| Persian Home (RTL) | Persian History & Specs (RTL) | Persian About & Attribution (RTL) |
|:---:|:---:|:---:|
| ![HAWKLYX Persian Home Screen (RTL)](doc/screenshots/home-fa.jpg) | ![HAWKLYX Persian Market History and Specs (RTL)](doc/screenshots/history-fa.jpg) | ![HAWKLYX Persian About Screen and Attribution (RTL)](doc/screenshots/about-fa.jpg) |
| **Home — RTL Layout**<br>Mirrored header action bar, Persian market status (`زنده`), preserved `$90.42 USD / barrel`, source/sync timestamps, and 5-minute countdown (`هر 5 دقیقه`). | **History — RTL & Bidi Precision**<br>Clean `-$1.37 (-1.49%) در بازه`, single-line `کمترین: $82.80` / `بیشترین: $97.71`, LTR time axis, and localized `مشخصات بازار`. | **About — Mirrored Cards**<br>RTL-mirrored `Portfolio`, `GitHub`, and `TickerLayer` attribution cards with preserved identifiers and `1.5.0 (Build 3)`. |

---

### About Screen — Transparency, Attribution & Architecture

Full architectural disclosure, refresh cadence policies, developer links, `TickerLayer` attribution, and build specifications.

| Brand Identity & Philosophy | Architecture & Refresh Policies | Developer Links & System Specs |
|:---:|:---:|:---:|
| ![HAWKLYX About — Purpose and Philosophy](doc/screenshots/about1.jpg) | ![HAWKLYX About — Architecture and Refresh Policies](doc/screenshots/about2.jpg) | ![HAWKLYX About — Developer Links, Specs, and TickerLayer Attribution](doc/screenshots/about3.jpg) |
| **Purpose & Philosophy**<br>Matching rounded-rectangle back button, falcon brand mark, and minimal precision design principles prioritizing the widget interface. | **Edge Architecture & Policies**<br>Zero-trust client model, multi-account pool, price sanity bounds (`$10–$250/bbl`), Durable Object coordination, and 5-minute background cadence. | **System Specs & TickerLayer**<br>`Portfolio` and `GitHub` link cards, `1.5.0 (Build 3)` (`ir.alifaniani.hawklyx`), SDK specs, and clickable `TickerLayer` (`tickerlayer.com`) attribution card. |

---

## ✦ Architecture

```text
┌──────────────────────────────┐
│          TickerLayer         │
│  /commodities/snapshot/      │
│          BRENTUSD            │
└──────────────┬───────────────┘
               │ Authenticated server-side request (x-api-key)
               │ Cron Trigger: every 5 minutes (*/5 * * * *)
               ▼
┌──────────────────────────────────────────┐
│       HAWKLYX Cloudflare Worker           │
│                                          │
│  ┌────────────────────────────────────┐  │
│  │ Coordinator Durable Object          │  │
│  │ SQLite-backed state                 │  │
│  └────────────────────────────────────┘  │
│  • Multi-key pool & failover             │
│  • Quota tracking & request coalescing   │
│  • Epoch-ms timestamp & quote validation │
│  • Hourly observations / daily rollups   │
└───────────────────┬──────────────────────┘
                    │ Cached JSON API
                    ▼
┌──────────────────────────────────────────┐
│          HAWKLYX Android app             │
│                                          │
│  Compose UI (EN LTR / FA RTL) · Chart    │
│  Repository · Monotonic local cache      │
│  5m OneTimeWorkRequest · 2 Widgets       │
│  (cache-only animated manual refresh)    │
└──────────────────────────────────────────┘
```

### Data flow

1. The Cloudflare Worker Cron Trigger (`*/5 * * * *`) fetches `BRENTUSD` from TickerLayer using server-side Worker Secrets (`TICKERLAYER_API_KEY_1..5`).
2. The coordinator validates price bounds and epoch-millisecond source timestamps, never overwriting a newer valid observation with an older or failed response.
3. Valid observations are stored for historical charting; chart reads and widget refreshes never trigger extra upstream requests.
4. The Android app and both widgets consume only the cached Worker API and retain the last valid quote locally during offline or failed syncs.
5. Both English (LTR) and Persian (RTL) views display separate source observation and edge sync timestamps alongside market status indicators.

### Backend API

| Endpoint | Purpose |
|---|---|
| `GET /api/v1/price/latest` | Latest cached quote and freshness metadata (public `?force=true` disabled) |
| `GET /api/v1/price/history` | Historical observations for supported ranges |
| `GET /health` | Sanitized operational health information |

---

## ✦ Technology stack

| **Area** | **Technology** |
|:---|:---|
| Android UI | ![Jetpack Compose](https://img.shields.io/badge/Jetpack_Compose-4285F4?style=flat-square&logo=jetpackcompose&logoColor=white) ![Material 3](https://img.shields.io/badge/Material_3-6750A4?style=flat-square&logo=materialdesign&logoColor=white) |
| Android widgets | ![AppWidgetProvider](https://img.shields.io/badge/AppWidgetProvider-3DDC84?style=flat-square&logo=android&logoColor=white) ![RemoteViews](https://img.shields.io/badge/RemoteViews-3DDC84?style=flat-square&logo=android&logoColor=white) |
| Android language | ![Kotlin](https://img.shields.io/badge/Kotlin-7F52FF?style=flat-square&logo=kotlin&logoColor=white) |
| Background sync | ![WorkManager](https://img.shields.io/badge/WorkManager-3DDC84?style=flat-square&logo=android&logoColor=white) |
| Local state | ![Preferences](https://img.shields.io/badge/Preferences-59666C?style=flat-square&logo=android&logoColor=white) |
| Backend runtime | ![Cloudflare Workers](https://img.shields.io/badge/Cloudflare_Workers-F38020?style=flat-square&logo=cloudflare&logoColor=white) |
| Coordination & persistence | ![Durable Objects](https://img.shields.io/badge/Durable_Objects-F38020?style=flat-square&logo=cloudflare&logoColor=white) ![SQLite](https://img.shields.io/badge/SQLite-003B57?style=flat-square&logo=sqlite&logoColor=white) |
| Backend language | ![TypeScript](https://img.shields.io/badge/TypeScript-3178C6?style=flat-square&logo=typescript&logoColor=white) |
| Backend tests | ![Vitest](https://img.shields.io/badge/Vitest-6E9F18?style=flat-square&logo=vitest&logoColor=white) |
| Android tests | ![JUnit](https://img.shields.io/badge/JUnit-25A162?style=flat-square&logo=junit5&logoColor=white) |
| Build system | ![Gradle](https://img.shields.io/badge/Gradle-02303A?style=flat-square&logo=gradle&logoColor=white) |

---

## ✦ Repository structure

```text
HAWKLYX/
├── .github/
│   ├── ISSUE_TEMPLATE/           # Bug reports and feature requests
│   ├── workflows/                # GitHub Actions CI
│   ├── CODEOWNERS
│   ├── dependabot.yml
│   └── PULL_REQUEST_TEMPLATE.md
├── app/
│   └── src/
│       ├── main/
│       │   ├── java/ir/alifaniani/hawklyx/
│       │   │   ├── data/          # API, models, preferences, repository
│       │   │   ├── domain/        # Market calendar and price calculations
│       │   │   ├── ui/            # Screens, chart, components and theme
│       │   │   ├── util/          # Time, formatting, and locale manager (EN/FA)
│       │   │   └── widget/        # Providers, coordinator, renderer, worker
│       │   └── res/               # Layouts, drawables, values & values-fa (RTL)
│       └── test/                  # Android unit tests
├── backend/
│   └── worker/
│       ├── src/                   # Worker, coordinator and provider logic
│       ├── test/                  # Backend tests
│       ├── wrangler.jsonc         # Worker configuration, if present
│       └── package.json
├── gradle/                        # Wrapper and version catalog
├── doc/
│   ├── banner.png                 # Repository header banner
│   └── screenshots/               # Real product & widget screenshots
├── CHANGELOG.md
├── CITATION.cff
├── CONTRIBUTING.md
├── LICENSE
├── NOTICE.md
├── REPOSITORY_HARDENING.md
├── SECURITY.md
├── SUPPORT.md
└── README.md
```

---

## ✦ Getting started

### Requirements

- Android Studio with a compatible Android SDK.
- Android SDK Platform 37, as configured by the current project.
- A supported JDK; Android Studio's bundled JBR is recommended.
- Node.js and npm for backend development.
- A Cloudflare account and correctly configured Worker bindings for backend development.

### 1. Clone the repository

```bash
git clone https://github.com/Greenhawk5/HAWKLYX.git
cd HAWKLYX
```

### 2. Build and test Android

On Windows PowerShell:

```powershell
.\gradlew.bat --no-configuration-cache test --rerun-tasks
.\gradlew.bat --no-configuration-cache lintDebug
.\gradlew.bat --no-configuration-cache assembleDebug
```

On macOS/Linux:

```bash
./gradlew --no-configuration-cache test --rerun-tasks
./gradlew --no-configuration-cache lintDebug
./gradlew --no-configuration-cache assembleDebug
```

The debug APK is generated at:

```text
app/build/outputs/apk/debug/app-debug.apk
```

You can also open the repository in Android Studio, wait for Gradle sync, select a connected Android device, and run the `app` configuration.

### 3. Set up the Cloudflare Worker

```bash
cd backend/worker
npm ci
npm run typecheck
npm test
npm audit
npm run build
```

For local development, use the environment-variable template provided by the project, if present, to create your local `.dev.vars` file. Add your own development credentials there. **Never commit `.dev.vars` or real API keys.**

The configured `npm run build` performs a Wrangler dry-run build if that is how the package script is defined; it should not be treated as a deployment command.

---

## ✦ Data limits and market behavior

HAWKLYX is designed to operate within constrained upstream API allowances.

- **Shared request budgets:** the coordinator enforces hourly, daily, and 30-day rolling allowances per key and globally.
- **Automated collection reserve:** scheduled 5-minute Worker Cron collection (`288` requests/day theoretical) is prioritized from the global budget.
- **Cache-only client refreshes:** manual widget refreshes fetch only cached Worker data with a local 15-second tap cooldown and never consume upstream TickerLayer credits.
- **Historical reads:** chart history is served from stored observations and rollups without extra upstream calls.
- **Indicative reference price:** TickerLayer's `BRENTUSD` commodity snapshot is an indicative, derived reference price and is not guaranteed to match official ICE settlement quotes.
- **Market closure & no fabricated history:** unchanged quotes during market closures are preserved honestly; chart points represent stored observations only.

The Worker configuration in [`backend/worker/wrangler.jsonc`](backend/worker/wrangler.jsonc) defines a **5-minute Cron schedule (`*/5 * * * *`)**, **300 upstream requests per UTC day** (**290** reserved for scheduled collection, **10** operator cap), **100 requests per hour per account**, and **3,000 requests per 30-day window**. Always verify deployed Worker settings before relying on production limits.

### Attribution

Market data is powered by [**TickerLayer**](https://tickerlayer.com). HAWKLYX displays an interactive `TickerLayer` attribution card inside the About screen's `SYSTEM SPECIFICATIONS` section in both English and Persian modes.

---

## ✦ Security & privacy

- Provider API credentials must remain server-side and must never be embedded in the Android app.
- Local development secrets belong in ignored local configuration files, not source control.
- The health endpoint should expose only sanitized aggregate operational data.
- The app may retain the last verified quote locally to improve resilience during temporary connectivity failures.
- Market data may be delayed or cached. HAWKLYX is not a trade-execution platform and does not provide financial advice.

Please review [`SECURITY.md`](SECURITY.md) before reporting a vulnerability. Never open public issues containing credentials, tokens, or private account information.

---

## ✦ Troubleshooting

| Symptom | What to check |
|---|---|
| The quote appears unchanged | Check market status, observation timestamp, and freshness state. A closed market or cached response can legitimately preserve the same value. |
| A widget does not update immediately | Check connectivity, Android Battery Saver / Doze restrictions, and the widget's freshness indicator. Android may defer background `OneTimeWorkRequest` execution. Use the widget's refresh icon to pull the latest cached backend quote immediately. |
| Manual widget refresh does not call TickerLayer | This is intentional. The widget refresh button is strictly cache-only and reads the latest quote already collected by the 5-minute Worker Cron schedule. |
| Switching languages does not recreate the screen | This is intentional. Language switching updates `LocalLayoutDirection` and localized resources live while preserving navigation, scroll position, and chart state. |
| The chart marks a range as partial | The backend may not yet have accumulated observations for the full selected period. |
| Worker tests fail | Run `npm ci` from `backend/worker/` and use a Node.js version compatible with the project. |
| Android build cannot find SDK Platform 37 | Install the configured SDK platform through Android Studio's SDK Manager, then sync Gradle again. |

---

## ✦ Project documentation

| Document | Description |
|---|---|
| [`CHANGELOG.md`](CHANGELOG.md) | Release notes and change history |
| [`CONTRIBUTING.md`](CONTRIBUTING.md) | Contribution workflow and development expectations |
| [`CODE_OF_CONDUCT.md`](CODE_OF_CONDUCT.md) | Community standards |
| [`SECURITY.md`](SECURITY.md) | Security reporting policy |
| [`SUPPORT.md`](SUPPORT.md) | Support channels |
| [`REPOSITORY_HARDENING.md`](REPOSITORY_HARDENING.md) | Security architecture and repository hardening |
| [`CITATION.cff`](CITATION.cff) | Citation metadata |
| [`NOTICE.md`](NOTICE.md) | Third-party notices and attributions |
| [`LICENSE`](LICENSE) | MIT license text |

---

## ✦ Release status

HAWKLYX **`1.5.0`** (Android `versionCode` `3`) is tagged at [`1.5.0`](https://github.com/Greenhawk5/HAWKLYX/tree/1.5.0) on `main`. See [`CHANGELOG.md`](CHANGELOG.md) for the full release notes.

### Links & Releases

- **Release Tag (`1.5.0`)**: [HAWKLYX `1.5.0` Source Tree](https://github.com/Greenhawk5/HAWKLYX/tree/1.5.0)
- **Previously Published GitHub Releases**: [GitHub Releases](https://github.com/Greenhawk5/HAWKLYX/releases) (includes `v1.1.0` APK)
- **Build Signed Release APK**: configure release signing properties in ignored `local.properties` or environment variables and run `.\gradlew.bat assembleRelease` (see [`REPOSITORY_HARDENING.md`](REPOSITORY_HARDENING.md)).
- [CI runs](https://github.com/Greenhawk5/HAWKLYX/actions/workflows/ci.yml)
- [Report a bug](https://github.com/Greenhawk5/HAWKLYX/issues/new)

Release artifacts, signing, and release tags should only be considered official when published by the repository owner.

---

## ✦ License

HAWKLYX is distributed under the [MIT License](LICENSE). See the license file for the complete terms.

## ✦ Author

**Ali Faniani**

- [GitHub profile](https://github.com/Greenhawk5)
- [HAWKLYX repository](https://github.com/Greenhawk5/HAWKLYX)

<div align="center">

---

*Built with Kotlin, Jetpack Compose, Android Widgets, TypeScript, and Cloudflare Workers.*

</div>
