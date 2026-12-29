# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this project is

Vitalix is an Android app that reads Health Connect data on-device and **forwards it as JSON to a user-controlled server** (webhook + optional bearer token). Privacy-first, self-hosted — no Google Sheets, no CSV, no third-party data path.

It is a re-target of the upstream `teqxnology/healthexport` app, swapping the Google Sheets/CSV export destination for a generic HTTP `POST`.

Read `docs/architecture.md` before touching code — it is the current design: component boundaries, sync model, payload contract, endpoints, auth, config. Update it in the same commit when a change alters any of those. `docs/README.md` indexes the rest.

## Repository layout

| Path | Role |
|------|------|
| `android/` | The Vitalix Android app (Gradle root `Vitalix`, package `com.android.vitalix`). |
| `web/` | Self-hosted receiver: Node/Express + Postgres, dashboard, AI recommendations. See `web/README.md`. |
| `docs/` | `architecture.md` (start here), `database-erd.md`, `health-connect-data-coverage.md`, `branding/`. See `docs/README.md`. |

Build/test commands differ per directory; run them from `android/` or `web/` as the change requires.

## Build & test

Android: a standard Gradle-wrapper build; run from `android/`. Web: `cd web && pnpm test` (node --test); `web/test/persist.db.test.js` needs a throwaway Postgres via `TEST_DATABASE_URL` (see `web/README.md`).

The app has product flavors, so variant tasks are flavored (e.g. `testProductionDebugUnitTest`, `assembleProductionDebug`); the unflavored names below are shorthand.

```bash
cd android
./gradlew assembleDebug          # build debug APK
./gradlew installDebug           # build + install to connected device/emulator
./gradlew testDebugUnitTest      # JVM unit tests (no device)
./gradlew connectedAndroidTest   # instrumented tests (needs device/emulator)
./gradlew lint                   # Android lint
```

Run a single unit test class/method:

```bash
./gradlew testDebugUnitTest --tests "com.android.vitalix.SomeTest"
./gradlew testDebugUnitTest --tests "com.android.vitalix.SomeTest.someMethod"
```

Telegram alerts: one per pipeline. Every Woodpecker workflow ends with a `result` step (writes a result line to the shared volume `woodpecker-notify`); `ok.yaml` runs only when all of them passed, and `notify.yaml` runs last and sends one message (global secrets `telegram_token`, `telegram_chat_id`, `telegram_thread_id`; no image filter, which Woodpecker applies only to plugin steps; `failure: ignore`, so a Telegram outage never fails a build). A new workflow needs a `result` step, an entry in `depends_on` of `ok.yaml` and `notify.yaml`, and its triggers in `ok.yaml`.

CI: Woodpecker on tower (`http://ci.turing.lan`, `.woodpecker/web.yaml` + `android.yaml`; GitHub Actions removed 2026-12-16). Not yet ported: the Gradle dependency-graph upload that fed Android Dependabot alerts. Repo needs Woodpecker setting Trusted → Volumes (host docker socket, SDK/Gradle cache volumes) and secret `ghcr_token` (classic PAT, `write:packages`). Tower is off 20:00–07:00: pushes then don't build (re-run from the UI); Dependabot runs at 09:00 WIB. In `.woodpecker/*.yaml` commands `${VAR}` is Woodpecker's substitution — write `$$` for a shell `$`.

Toolchain: Gradle 9.9, AGP 9.5 with built-in Kotlin (KGP pinned via the `kotlin` catalog version, declared `apply false` in the root build file), all via `android/gradle/libs.versions.toml`, `compileSdk 37` / `minSdk 30` / Java 11. Dependencies use `libs.*` aliases.

## Component boundaries (keep these strict)

- **`HealthConnectManager`** knows only Health Connect. In: `ExportConfig`. Out: `List<DailyHealthData>`. No network, no settings.
- **`ServerForwarder`** knows only JSON + HTTP. No Health Connect knowledge.
- **`SyncSettings`** is the only thing that touches config `SharedPreferences` (`SyncLog` keeps its own log store). `MainActivity` and the workers read/write config *through it*, never directly.

Sync windows always start at **local midnight** (`HealthConnectManager.windowStart`): the server stores per-day totals, so a mid-day start overwrites a day with a partial total. `lastSync` only advances on a clean, non-empty read. Auto-sync is incremental via the Health Connect Changes API (`health/ChangesPlanner`); its token is per granted type set (stored through `SyncSettings`), advances under the same rule, and any doubt about it falls back to the `lastSync` window. The receiver's in-memory rate limits assume a **single replica**.

This keeps the JSON builder and the settings↔`ExportConfig` mapping pure and unit-testable without a device. The webhook payload contract is in `docs/architecture.md` §3 — match it exactly (only user-enabled metrics appear; omitted, not null; aggregates use `MinMaxAvg`).

The receiver also serves a **read-only MCP endpoint** (`web/src/mcp.js`, `/mcp`) for AI clients, authenticated by per-user `vx_` tokens (`api_tokens`, created on `/account`). Keep it read-only: no write tools, every query scoped to the token's `user_id`, cookies never read there.

## Data models

`android/app/src/main/java/com/android/vitalix/models/HealthData.kt`: `DailyHealthData`, `ExerciseData`, `BodyMeasurementData`, `ExportConfig` (the `include*` metric flags + `daysBack`), and `MinMaxAvg`.

## Data Completeness

Read `./docs/health-connect-data-coverage.md` to get the comparison of the data that it scraped versus the availability

## Branding

App name **Vitalix**. Primary Vital Teal `#0FA9A0`, accent Pulse Green `#34D399` (gradient 135°). Voice is direct/technical — sync states are *Idle · Exporting · Sent · Failed (retry)*; no emoji or wellness fluff in system messages. Full guide: `docs/branding/vitalix-branding.md`.
