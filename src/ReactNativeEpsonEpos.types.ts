export type ChangeEventPayload = {
  value: string;
};

export type ReactNativeEpsonEposViewProps = {
  name: string;
};

export type PrinterSeriesName =
  | "SERIES_TM_M10"
  | "SERIES_TM_M30"
  | "SERIES_TM_M30II"
  | "SERIES_TM_M30III"
  | "SERIES_TM_P20"
  | "SERIES_TM_P60"
  | "SERIES_TM_P60II"
  | "SERIES_TM_P80"
  | "SERIES_TM_T20"
  | "SERIES_TM_T60"
  | "SERIES_TM_T70"
  | "SERIES_TM_T81"
  | "SERIES_TM_T82"
  | "SERIES_TM_T83"
  | "SERIES_TM_T88"
  | "SERIES_TM_T90"
  | "SERIES_TM_T90KP"
  | "SERIES_TM_U220"
  | "SERIES_TM_U330"
  | "SERIES_TM_L90"
  | "SERIES_TM_H6000"
  | "SERIES_TM_T83III"
  | "SERIES_TM_T100"
  | "SERIES_TS_100"
  | "SERIES_TM_M50"
  | "SERIES_TM_T88VII"
  | "SERIES_TM_L90LFC"
  | "SERIES_TM_L100"
  | "SERIES_TM_P20II"
  | "SERIES_TM_P80II"
  | "SERIES_TM_M50II"
  | "SERIES_TM_M55"
  | "SERIES_TM_U220II";

export type PrinterLanguage =
  | "LANG_EN"
  | "LANG_JA"
  | "LANG_ZH_CN"
  | "LANG_ZH_TW"
  | "LANG_KO"
  | "LANG_TH"
  | "LANG_VI"
  | "LANG_MULTI";

export type PrinterPortType = "ALL" | "LAN" | "BLUETOOTH" | "USB";
