import { FC, useRef, useState } from "react";
import * as React from "react";
import { Text, View } from "react-native";
import * as EpsonSDK from "react-native-epson-epos";

import {
  Button,
  Card,
  formatDuration,
  ProgressBar,
  Segmented,
  Stat,
} from "../../../components/ui";
import { colors } from "../../../theme";
import { Image } from "../image";

const { printerManager } = EpsonSDK;

const COUNTS = [5, 10, 15, 20] as const;

const MODES = [
  { label: "Printer manager", value: "queued" },
  { label: "Legacy API", value: "legacy" },
] as const;

/** Jobs kept queued at all times in "queued" mode: the printer never idles. */
const QUEUE_WINDOW = 10;

type Mode = "queued" | "legacy";

/**
 * Scales the wait between tickets (printerManager `settleFactor`). The library
 * waits for an estimated print time before sending the next ticket, because a
 * send while the printer is still printing fails with ERR_PROCESSING. Lower
 * values are faster; "Off" relies on retries alone.
 */
const PACING = [
  { label: "Safe", value: 1 },
  { label: "0.5×", value: 0.5 },
  { label: "0.25×", value: 0.25 },
  { label: "Off", value: 0 },
] as const;

interface BurstProgress {
  runId: string;
  mode: Mode;
  total: number;
  sent: number;
  printed: number;
  failed: number;
  retries: number;
  startedAt: number;
  finishedAt: number | null;
  jobMs: number[];
  failures: string[];
  stopped: boolean;
}

interface Props {
  hasPrinter: boolean;
  withLogo: boolean;
  /** Prepares the low-level API (setupPrinter) for the selected printer. */
  setupLegacy: () => Promise<void>;
  log: (level: EpsonSDK.LogLevel, message: string, data?: object) => void;
}

const ITEMS = [
  ["2x Margherita", "17.00"],
  ["1x Quattro formaggi", "11.50"],
  ["3x Coca-Cola", "7.50"],
  ["1x Tiramisu", "6.00"],
  ["2x Espresso", "4.40"],
];

/** A receipt-sized ticket, numbered so gaps or duplicates show on paper. */
function burstTicket(
  runId: string,
  n: number,
  total: number,
  withLogo: boolean
): EpsonSDK.PrintCommand[] {
  const lines = ITEMS.map(
    ([item, price]) => `${item.padEnd(32 - price.length)}${price}\n`
  ).join("");
  return [
    { type: "align", align: "center" },
    ...(withLogo
      ? [
          {
            type: "image" as const,
            base64: Image.base64,
            width: Image.width,
            height: Image.height,
          },
        ]
      : []),
    { type: "textSize", width: 2, height: 2 },
    { type: "text", text: `#${n} / ${total}\n` },
    { type: "textSize", width: 1, height: 1 },
    {
      type: "text",
      text: `Burst ${runId} · ${new Date().toLocaleTimeString()}\n`,
    },
    { type: "align", align: "left" },
    { type: "text", text: `${"-".repeat(32)}\n${lines}${"-".repeat(32)}\n` },
    { type: "text", text: `${"TOTAL".padEnd(27)}46.40\n` },
    { type: "feed", lines: 2 },
    { type: "cut" },
  ];
}

/** Same ticket through the low-level API that existing apps use. */
async function printLegacyTicket(commands: EpsonSDK.PrintCommand[]) {
  await EpsonSDK.connect();
  await EpsonSDK.clearBuffer();
  for (const command of commands) {
    switch (command.type) {
      case "text":
        await EpsonSDK.addText(command.text);
        break;
      case "align":
        await EpsonSDK.addTextAlign(command.align);
        break;
      case "textSize":
        await EpsonSDK.addTextSize(command.width, command.height);
        break;
      case "feed":
        await EpsonSDK.addFeedLine(command.lines);
        break;
      case "image":
        await EpsonSDK.addImage(command);
        break;
      case "cut":
        await EpsonSDK.addCut();
        break;
    }
  }
  await EpsonSDK.sendData();
}

const percentile = (values: number[], p: number) => {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))];
};

/**
 * Saturates the printer with numbered tickets and reports what happened.
 * Check the paper: every number from 1 to N must be there exactly once.
 */
const BurstPanel: FC<Props> = ({ hasPrinter, withLogo, setupLegacy, log }) => {
  const [count, setCount] = useState<number>(10);
  const [mode, setMode] = useState<Mode>("queued");
  const [pacing, setPacing] = useState<number>(1);
  const [progress, setProgress] = useState<BurstProgress | null>(null);
  const stopRef = useRef(false);
  const runRef = useRef<BurstProgress | null>(null);
  const running = !!progress && progress.finishedAt === null;

  const update = (patch: (p: BurstProgress) => Partial<BurstProgress>) => {
    if (!runRef.current) return;
    runRef.current = { ...runRef.current, ...patch(runRef.current) };
    setProgress(runRef.current);
  };

  const start = async () => {
    const runId = Math.random().toString(36).slice(2, 6).toUpperCase();
    const retriesBefore = printerManager.getState().stats.retries;
    stopRef.current = false;
    runRef.current = {
      runId,
      mode,
      total: count,
      sent: 0,
      printed: 0,
      failed: 0,
      retries: 0,
      startedAt: Date.now(),
      finishedAt: null,
      jobMs: [],
      failures: [],
      stopped: false,
    };
    setProgress(runRef.current);
    log("info", `🔥 Burst ${runId}: ${count} tickets, ${mode} mode, wait ${pacing}×`);

    const onDone = (_n: number, ms: number) =>
      update((p) => ({ printed: p.printed + 1, jobMs: [...p.jobMs, ms] }));
    const onFail = (n: number, error: unknown) => {
      const e = error as EpsonSDK.EpsonPrinterError;
      const reason = `#${n}: ${e.code ?? "ERROR"} ${e.message}`;
      log("error", `❌ Burst ${runId} ${reason}`);
      update((p) => ({ failed: p.failed + 1, failures: [...p.failures, reason] }));
    };

    try {
      if (mode === "queued") {
        // Keep QUEUE_WINDOW jobs queued until all are sent (or Stop is pressed).
        let next = 1;
        const worker = async () => {
          while (next <= count && !stopRef.current) {
            const n = next++;
            update((p) => ({ sent: p.sent + 1 }));
            try {
              const result = await printerManager.print(
                burstTicket(runId, n, count, withLogo)
              );
              onDone(n, result.durationMs);
            } catch (error) {
              onFail(n, error);
            }
          }
        };
        await Promise.all(
          Array.from({ length: Math.min(QUEUE_WINDOW, count) }, worker)
        );
      } else {
        // Back to back, as fast as the app can call the low-level API.
        await setupLegacy();
        for (let n = 1; n <= count && !stopRef.current; n++) {
          update((p) => ({ sent: p.sent + 1 }));
          const startedAt = Date.now();
          try {
            await printLegacyTicket(burstTicket(runId, n, count, withLogo));
            onDone(n, Date.now() - startedAt);
          } catch (error) {
            onFail(n, error);
          }
        }
      }
    } catch (error) {
      onFail(0, error);
    } finally {
      const retries = printerManager.getState().stats.retries - retriesBefore;
      update(() => ({
        retries,
        stopped: stopRef.current,
        finishedAt: Date.now(),
      }));
      const done = runRef.current!;
      log(
        done.failed ? "warn" : "info",
        `${done.failed ? "⚠️" : "✅"} Burst ${runId} finished`,
        {
          printed: done.printed,
          failed: done.failed,
          notSent: done.total - done.sent,
          retries,
          seconds: Math.round((Date.now() - done.startedAt) / 100) / 10,
        }
      );
    }
  };

  const elapsedMs = progress
    ? (progress.finishedAt ?? Date.now()) - progress.startedAt
    : 0;
  const perMinute =
    progress && elapsedMs > 0
      ? Math.round((progress.printed * 60000) / elapsedMs)
      : 0;
  const done = progress ? progress.printed + progress.failed : 0;
  const state = !progress
    ? null
    : running
      ? "Running"
      : progress.stopped
        ? "Stopped"
        : progress.failed
          ? "Finished with failures"
          : "Finished";

  return (
    <Card
      title="Burst test"
      subtitle="Saturate the printer with numbered tickets"
    >
      <Segmented
        options={COUNTS.map((value) => ({ label: `${value}`, value }))}
        value={count}
        onChange={setCount}
        disabled={running}
      />
      <Segmented
        options={MODES}
        value={mode}
        onChange={setMode}
        disabled={running}
      />
      <View style={{ gap: 6 }}>
        <Text style={{ fontSize: 13, color: colors.secondaryLabel }}>
          Wait between tickets
        </Text>
        <Segmented
          options={PACING}
          value={pacing}
          onChange={(value) => {
            setPacing(value);
            printerManager.configure({ settleFactor: value });
            log("info", `Wait between tickets: ${value}× the estimated print time`);
          }}
          disabled={running}
        />
      </View>
      <Text style={{ fontSize: 13, color: colors.secondaryLabel }}>
        {mode === "legacy"
          ? "Tickets are sent back to back with connect, add* and sendData, like existing apps do."
          : `Tickets go through printerManager with ${QUEUE_WINDOW} always queued, so the printer never idles.`}
      </Text>
      {running ? (
        <Button
          title="Stop"
          variant="destructive"
          onPress={() => {
            stopRef.current = true;
          }}
        />
      ) : (
        <Button
          title={`Print ${count} tickets`}
          variant="primary"
          disabled={!hasPrinter}
          onPress={start}
        />
      )}
      {progress && (
        <View style={{ gap: 12 }}>
          <View style={{ gap: 6 }}>
            <View style={{ flexDirection: "row", justifyContent: "space-between" }}>
              <Text style={{ fontSize: 14, fontWeight: "600", color: colors.label }}>
                {state}
              </Text>
              <Text
                selectable
                style={{
                  fontSize: 14,
                  color: colors.secondaryLabel,
                  fontVariant: ["tabular-nums"],
                }}
              >
                Run {progress.runId} · {done} / {progress.total}
              </Text>
            </View>
            <ProgressBar
              value={done / progress.total}
              color={progress.failed ? colors.warning : colors.accent}
            />
          </View>
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
            <Stat label="Printed" value={progress.printed} tone={colors.success} />
            <Stat
              label="Failed"
              value={progress.failed}
              tone={progress.failed ? colors.danger : undefined}
            />
            <Stat label="Retries" value={progress.retries} />
            <Stat label="Tickets/min" value={perMinute} />
            <Stat label="Job p50" value={formatDuration(percentile(progress.jobMs, 0.5))} />
            <Stat label="Job p95" value={formatDuration(percentile(progress.jobMs, 0.95))} />
          </View>
          {progress.failures.length > 0 && (
            <Text selectable style={{ fontSize: 13, color: colors.danger }}>
              {progress.failures.slice(-5).join("\n")}
            </Text>
          )}
          {progress.finishedAt !== null && (
            <Text style={{ fontSize: 13, color: colors.secondaryLabel }}>
              Check the paper: tickets #1 to #{progress.sent} of run {progress.runId},
              each exactly once and in order.
            </Text>
          )}
        </View>
      )}
    </Card>
  );
};

export default BurstPanel;
