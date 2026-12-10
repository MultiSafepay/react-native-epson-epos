import { estimatePrintMs, statsForCommands } from "../printTime";

const receipt = statsForCommands([
  { type: "align", align: "center" },
  { type: "text", text: "Header\nAddress\n" },
  { type: "image", base64: "AAAA", width: 576, height: 1500 },
  { type: "feed", lines: 2 },
  { type: "cut" },
]);

/** Estimate of the previous release: 300 + 30/line + 1/dot row + 500/cut. */
const previousEstimate = 300 + 2 * 30 + 1500 + 2 * 30 + 500;

describe("estimatePrintMs", () => {
  it("matches the previous release by default", () => {
    expect(estimatePrintMs(receipt)).toBe(previousEstimate);
    expect(estimatePrintMs(receipt, { seriesName: "SERIES_TM_M30III" })).toBe(
      previousEstimate,
    );
  });

  it("is longer for slow mobile printers", () => {
    const mobile = estimatePrintMs(receipt, { seriesName: "SERIES_TM_P20" });
    expect(mobile).toBeGreaterThan(previousEstimate);
  });

  it("keeps the 6x estimate of the previous release for impact printers", () => {
    const ticket = statsForCommands([
      { type: "text", text: "line\n".repeat(20) },
      { type: "cut" },
    ]);
    for (const seriesName of ["SERIES_TM_U220", "SERIES_TM_U330"]) {
      expect(estimatePrintMs(ticket, { seriesName })).toBe(
        (300 + 20 * 30 + 500) * 6,
      );
    }
  });

  it("goes faster only with a measured speed", () => {
    const measured = estimatePrintMs(receipt, {
      seriesName: "SERIES_TM_M30III",
      mmPerSec: 250,
    });
    expect(measured).toBeLessThan(previousEstimate * 0.75);
  });

  it("counts taller text lines and honours the factor", () => {
    const small = statsForCommands([{ type: "text", text: "a\nb\n" }]);
    const big = statsForCommands([
      { type: "textSize", width: 2, height: 2 },
      { type: "text", text: "a\nb\n" },
    ]);
    expect(big.dots).toBeGreaterThan(small.dots);
    expect(estimatePrintMs(receipt, { factor: 0 })).toBe(0);
    expect(estimatePrintMs(receipt, { factor: 100 })).toBe(15000);
  });
});
