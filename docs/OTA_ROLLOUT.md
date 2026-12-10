# Delivering the printing reliability fix via OTA

Version 0.14.0 changes **only JavaScript** (`src/`). `android/` and `ios/` are
byte-identical to 0.13.0 (commit `7c1104f`), so apps can receive the fix through an
EAS Update without a new store build.

## Why it is OTA-safe

- The library's JS is bundled into each app's JS bundle; the native module API it calls
  (function names and argument types) is unchanged.
- No new native dependencies were added.
- The JS also runs on binaries built with the older pin `eb2448e` (Epson SDK 2.33.1):
  the native glue code is identical, and the printer-series constants are the same in
  SDK 2.33.1 and 2.35.0 (checked against `ePOS2.h` and `ePOS2.jar`).
- Runtime versions: the consumer apps use `appVersion` or an explicit
  `runtimeVersion`, so bumping this package does not change their runtime.
  **If an app switches to `runtimeVersion: { policy: "fingerprint" }`**, note that
  Expo's fingerprint includes this package's `version`. That app would then need a new
  binary.

## Adopting it in an app

1. Point the dependency at the new commit (or tag):
   ```json
   "react-native-epson-epos": "github:MultiSafepay/react-native-epson-epos#<commit>"
   ```
2. **No code changes are required.** The existing low-level API (`setupPrinter`,
   `connect`, `sendData`, `disconnect`, ...) keeps its signatures and error shapes and
   gets these fixes automatically:
   - The correct printer model is sent to the SDK (previously most models were wrong).
   - `connect()` is idempotent, and "already connected" no longer fails.
   - `printerIsConnected()` reports the real state (the native flag was wrong).
   - Re-selecting the same printer keeps the connection; switching printers no longer
     leaks the old one.
   - All calls are serialized, so concurrent jobs never mix their commands.
   - A send waits until the previous job has finished printing, and so does
     `disconnect()`.
   - `sendData()` connects automatically when needed.
   - Inputs are validated (this closes the native crash paths).
3. **Recommended:** replace app-side connection and retry logic with `printerManager`
   (see the README). App-side retry loops with fixed 2-second sleeps, and
   "disconnect → setupPrinter → connect" recovery, are what made reconnects take
   several seconds. Remove them when migrating.
4. Publish: `eas update --channel <channel> --message "Epson printing reliability"`.
   Use a staged rollout (`eas channel:rollout`) for a few restaurants first.

## Testing in the example app

The example app runs the fix through both the new `printerManager` and the legacy
low-level API ("Legacy API print" button). The OTA panel shows whether the running
bundle is embedded or an OTA update.

### 1. Baseline binary (native code as shipped today)

The library's native code is unchanged on this branch. The example app, however, is on
Expo SDK 58 here (SDK 54 on `main`), because SDK 54 apps no longer build with Xcode 27
(see "Building with Xcode 27" below). Its `runtimeVersion` is `2.0.0`, so updates from
this branch are never served to old SDK 54 example binaries.

Build the baseline from the **first commit of this branch that upgrades the example**,
with the library JS reverted to `main`, so the binary runs today's behaviour:

```sh
git checkout feature/printing-reliability-ota
git checkout main -- src && cd example && npm ci
eas build --profile production --platform android   # APK, channel "production"
# iOS: same profile, then install it through TestFlight
cd .. && git checkout HEAD -- src                     # restore the fix
```

Install it on a tablet on the same network as an Ethernet Epson printer, and reproduce
the issue with the old behaviour (print several times, unplug the printer, and so on).

### 2. Publish the fix as an update

```sh
git checkout feature/printing-reliability-ota && cd example && npm ci
eas update --channel production --message "Epson reliability fix"
```

In the app, tap **Check for OTA update** (or restart it twice). The panel must show
`Bundle: OTA <id>`.

### Building with Xcode 27

EAS now builds with Xcode 27, which only supports iOS 15+. On Expo SDK 54-56 the build
fails with:

> The iOS Simulator deployment target 'IPHONEOS_DEPLOYMENT_TARGET' is set to 12.0 ...
> (in target 'ReachabilitySwift-ReachabilitySwift' from project 'Pods')

`ReachabilitySwift` comes from `expo-updates`; its resource bundle keeps the pod's own
iOS 12 target. `expo-modules-autolinking` 57.0.18+ (Expo SDK 57+) raises it during
`pod install`. Apps that use this library and `expo-updates` need SDK 57+ (or an EAS
image with Xcode 26 or older) to build with Xcode 27.

On SDK 58 (Android Gradle Plugin 9), library modules no longer generate `BuildConfig`,
and this library's Android code reads `BuildConfig.DEBUG` (N17). Add the config plugin
`example/plugins/withEpsonAndroidBuildConfig.js` to the app (copy it and list it in
`plugins` in `app.json`) until a native release removes that reference.

On SDK 58, `eas build` may print `Unknown option "unstable_hedgeCacheReadsAfterMs"`.
It is harmless: EAS CLI validates `metro.config.js` with the top-level `metro-config`,
which is React Native CLI's Metro 0.87 instead of Expo's 0.88. The example removes it
with an npm override: `"@react-native/community-cli-plugin": { "metro": "0.88.1" }`
(update it with each Expo SDK upgrade).

### 3. Manual test plan (real printer, Ethernet)

| # | Scenario | Expected |
|---|---|---|
| 1 | Select printer → Connect | "last connect" under ~1 s (TCP) or ~2 s (TCPS) |
| 2 | Print test page 20× in a row | 20 tickets, 0 failures |
| 3 | Burst test: 20 tickets (Printer manager) | `Printed 20`, `Failed 0`; on paper, #1 to #20 of the run, in order, each exactly once |
| 4 | Burst test: 20 tickets, Legacy API | same as 3, through the API existing apps use |
| 4b | Burst test: 20 tickets, wait 0.5×, then 0.25×, then Off | same as 3; note tickets/min and retries for each (see below) |
| 4c | Burst test: 20 tickets, unplug Ethernet for 10 s mid-run | finishes after retries; check the paper for duplicates (a ticket can print twice if the connection drops right after the printer received it) |
| 5 | Unplug the printer's Ethernet for 10 s, plug it back, print | prints after automatic retries (status shows `recovering`) |
| 6 | Power-cycle the printer, print as soon as it is ready | prints; retries visible in stats |
| 7 | Change the printer's IP (DHCP), print | rediscovery finds it by MAC and prints |
| 8 | Leave the app idle for 2 min, print | prints (reconnects after the idle disconnect) |
| 9 | Two tablets, same printer, alternate prints | both print; if one gets `ERR_IN_USE`, lower `idleDisconnectMs` |
| 10 | Legacy API print, then the manager print, alternating | both work and share the connection |
| 11 | Open drawer right after a print | drawer opens, receipt is **not** printed again |
| 12 | Send raw `27, 64`, then `999` | first succeeds; second is rejected (`ERR_INVALID_ARGUMENT`, no crash) |

The burst test numbers every ticket (`#n / N`) and labels it with a run id, so missing
or duplicated tickets are visible on paper. It reports tickets/min and job times
(p50/p95); **Stop** stops sending new tickets (up to 10 already queued still print).

**Wait between tickets.** After each send the library waits for an estimated print time
before sending the next ticket, because a send during printing fails with
`ERR_PROCESSING`. The estimate (`src/printTime.ts`) is the paper length of the ticket
divided by the print speed, plus 300 ms per job and 340 ms per cut. The default speed,
125 mm/s, gives the same wait as the previous release (300 ms + 30 ms per line + 1 ms per
image dot row + 500 ms per cut): a receipt with the logo waits about 1.8 s. TM-P mobile
printers (100 mm/s) wait longer; impact printers keep the 6x wait of the previous
release. Rated speeds are not used to shorten it, because
printers run below their rated speed on dense images and an early send costs a retry
and a reconnect.

`printerManager` also sends the tickets queued for the same printer while the previous
one prints in one send (up to `maxBatchJobs`, default 5, and `maxBatchPrintMs`,
default 6 s), so a burst waits once per batch instead of once per ticket. If a batched
send fails and is retried, all its tickets print again (scenario 4c). The legacy API
does not batch.

Scenario 4b finds the lowest factor that prints without retries (run it with
`maxBatchJobs: 1` to measure the per-ticket wait alone). Apps can then shorten the wait
with `printerManager.configure({ printSpeedMmPerSec: 125 / factor })`, or with
`settleFactor`, which also scales the fixed costs. A 1,500-row receipt on a printer
measured at 250 mm/s waits about 1.5 s instead of 2.3 s.

Tune `idleDisconnectMs` from scenario 9. Use `0` (keep the connection open) when each
printer is used by only one terminal, which gives the fastest prints.

### Connection times measured (TM-m30III, Ethernet, iPad simulator)

| Target | Connect |
|---|---|
| `TCP:192.168.6.240` | 0.54 s |
| `TCP:<MAC>` | 0.58 s |
| `TCPS:<MAC>[local_printer]` | 1.3–3.4 s |
| `TCPS:192.168.6.240` | always fails (`ERROR_COMMAND_CONNECT`) |

Encrypted connections (`TCPS`) take seconds because of the TLS handshake, and they
only work with the MAC-based target returned by discovery. With "Keep connection open"
(`idleDisconnectMs: 0`) this cost is paid once, not per ticket.

## Rollback

Republish the previous update group to the channel
(`eas update:republish --group <previous-group-id>`). No binary change is involved.
