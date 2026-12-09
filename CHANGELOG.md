# Changelog

## 0.14.0

JavaScript-only release: no native changes, so it can be delivered with an OTA update.
See [docs/OTA_ROLLOUT.md](docs/OTA_ROLLOUT.md).

### Added
- `printerManager`: queued, self-healing printing API (connection reuse, reconnect and
  retry with backoff, idle disconnect, wait for the previous ticket to finish, IP
  rediscovery by MAC, status events and stats).
- `EpsonPrinterError` with normalized `code` and `retryable` fields.
- Printer series `TM-P20II`, `TM-P80II`, `TM-m50II`, `TM-m55`, `TM-U220II`.
- Unit tests that run against simulated iOS and Android native behaviour.

### Example app
- Upgraded to Expo SDK 58 (React Native 0.88) so it builds with Xcode 27; see
  "Building with Xcode 27" in docs/OTA_ROLLOUT.md. `runtimeVersion` is now `2.0.0`.
- Added `plugins/withEpsonAndroidBuildConfig.js`, required on SDK 58 (N17).
- Redesigned demo app (two columns on tablets, one on phones).
- Burst test: 5 to 20 numbered tickets through `printerManager` (10 always queued) or
  back to back through the legacy API, with an adjustable wait between tickets, live
  stats and Stop. "Keep connection open" and "Print logo" are on by default.
- Metro no longer bundles anything from the library's root `node_modules` (it pulled in a
  second `react` and an SDK 54 `expo-modules-core`, so the app failed to launch).

### Fixed
- Encrypted (`TCPS`) printers keep their discovered MAC-based target
  (`TCPS:<MAC>[local_printer]`). The Epson SDK cannot connect to `TCPS:<ip>`, so
  rewriting it (or switching to it after IP rediscovery) made an online printer
  permanently unreachable. IP rediscovery now applies to `TCP:<ip>` targets only.
- The wrong printer model was sent to the Epson SDK (`setupPrinter` sent a TypeScript
  enum index instead of the platform's Epson constant).
- `getPrinterSeriesByName` now picks the most specific model (e.g. TM-m30III,
  not TM-m30).
- `printerIsConnected()` was wrong after `disconnect` (iOS) or after a failed send.
- `connect()` on an open connection failed with `ERR_ILLEGAL`; it is now idempotent.
- `setupPrinter()` with the same printer dropped the connection; switching printers
  leaked the previous connection.
- Back-to-back jobs failed with `ERR_PROCESSING` and dropped the connection.
- `disconnect()` could hang the app on Android when there was no connection.
- Concurrent calls could mix commands of different jobs.
- Android API 29-30: Bluetooth pairing always failed (requested a permission that
  only exists from API 31).
- Discovery merged all printers without a MAC address into one entry.

### Security
- Validate every input that reaches native code. This closes crashes and unbounded
  allocations: raw bytes outside 0..255 (crashed iOS), unknown port types (crashed
  iOS), and oversized or invalid images and text.
- Dependency updates: resolves the open Dependabot alerts that have a compatible fix.
  The remaining ones are build-time tooling pinned by Expo SDK 54 (`tar` via
  `@expo/cli`, `image-size` via Metro, `glob@7` via Jest) and are not part of the
  library.
- Example app: removed unused `expo-router`/`expo-linking` (removes the vulnerable
  `decode-uri-component` from the app bundle) and the dead webpack config.

### Changed
- Dev tooling aligned with Expo SDK 54 (`expo-module-scripts` 5, ESLint 9 flat config).
