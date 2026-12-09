import { Platform } from "react-native";

import { getNativeSeriesValue } from "../constants";
import { toPrinterError } from "../errors";
import * as Epson from "../index";
import { __resetSessionForTests } from "../session";
import { getPrinterSeriesByName } from "../utils";
import { validateImage, validateTarget } from "../validation";
import { resetSim, sim } from "./fakeNative";

jest.mock(
  "../ReactNativeEpsonEposModule",
  () => require("./fakeNative").fakeNativeModule,
);

beforeEach(() => {
  resetSim();
  __resetSessionForTests();
});

describe("printer series", () => {
  it("maps series names to the native Epson values of the platform", () => {
    expect(getNativeSeriesValue("SERIES_TM_T20")).toBe(6);
    expect(getNativeSeriesValue("SERIES_TM_T88")).toBe(12);
    expect(getNativeSeriesValue("SERIES_TM_M30III")).toBe(
      Platform.OS === "android" ? 32 : 29,
    );
    expect(getNativeSeriesValue("SERIES_TM_M50")).toBe(
      Platform.OS === "android" ? 24 : 23,
    );
  });

  it("passes the right series to the native setupPrinter", async () => {
    await Epson.setupPrinter({ target: "TCP:10.0.0.5" });
    // Previously 8 (= TM-T70) was sent for the TM-T20 default.
    expect(sim.series).toBe(6);
  });

  it.each([
    ["TM-m30III", "SERIES_TM_M30III"],
    ["TM-m30II", "SERIES_TM_M30II"],
    ["TM-m30", "SERIES_TM_M30"],
    ["TM-T88VII", "SERIES_TM_T88VII"],
    ["TM-T88VI", "SERIES_TM_T88"],
    ["TM-L100", "SERIES_TM_L100"],
    ["TS-100", "SERIES_TS_100"],
    ["TM-T20III", "SERIES_TM_T20"],
    ["TM-U220B", "SERIES_TM_U220"],
    ["TM-m55", "SERIES_TM_M55"],
    ["Unknown printer", "SERIES_TM_T20"],
    [undefined, "SERIES_TM_T20"],
  ])("infers %s as %s", (name, series) => {
    expect(getPrinterSeriesByName(name as string)).toBe(series);
  });
});

describe("input validation", () => {
  it.each([
    [[256]],
    [[-1]],
    [[1.5]],
    [[]],
    [["1"]],
    [new Array(1024 * 1024 + 1).fill(0)],
  ])("rejects invalid raw data %#", async (data) => {
    await Epson.setupPrinter({ target: "TCP:10.0.0.5" });
    await expect(Epson.sendRawData(data as number[])).rejects.toMatchObject({
      code: "ERR_INVALID_ARGUMENT",
    });
    expect(sim.calls).not.toContain("sendRawData");
  });

  it("rejects an invalid discovery port type instead of crashing natively", async () => {
    await expect(Epson.discoverPrinters("WIFI" as never)).rejects.toMatchObject(
      {
        code: "ERR_INVALID_ARGUMENT",
      },
    );
    expect(sim.calls).not.toContain("discoverPrinters");
  });

  it("validates targets", () => {
    expect(validateTarget("t", " TCP:10.0.0.5 ")).toBe("TCP:10.0.0.5");
    expect(() => validateTarget("t", "10.0.0.5")).toThrow();
    expect(() => validateTarget("t", "")).toThrow();
    expect(() => validateTarget("t", "TCP:10.0.0.5 extra")).toThrow();
  });

  it("strips data URIs from images and bounds their size", () => {
    expect(
      validateImage("data:image/png;base64,QUJD\nRA==", 10.7, 20).base64,
    ).toBe("QUJDRA==");
    expect(() => validateImage("QUJDRA==", 100000, 20)).toThrow();
    expect(() => validateImage("not base64!", 10, 20)).toThrow();
  });

  it("clamps setTimeout to the Epson range", () => {
    Epson.setTimeout(10);
    expect(sim.timeout).toBe(1000);
    Epson.setTimeout(Number.NaN);
    expect(sim.timeout).toBe(5000);
  });
});

describe("error normalization", () => {
  it("extracts Epson codes from Android messages", () => {
    const error = toPrinterError(
      new Error(
        "Call to function 'X.connect' has been rejected.\n→ Caused by: ERR_IN_USE",
      ),
      "connect",
    );
    expect(error.code).toBe("ERR_IN_USE");
    expect(error.retryable).toBe(true);
  });

  it("maps iOS library codes", () => {
    const native = Object.assign(new Error("did fail to send data"), {
      code: "ERROR_COMMAND_SEND_DATA",
    });
    expect(toPrinterError(native, "sendData").code).toBe("ERR_SEND_FAILED");
  });

  it("does not confuse ERR_CONNECT with longer codes", () => {
    expect(toPrinterError(new Error("ERR_CONNECT_FAILED"), "x").code).toBe(
      "ERR_CONNECT_FAILED",
    );
    expect(toPrinterError(new Error("ERR_PARAM"), "x").retryable).toBe(false);
  });
});
