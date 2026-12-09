import { Platform } from "react-native";

/** The app is light-only (`userInterfaceStyle: "light"`), so a static palette is enough. */
export const colors = {
  background: "#F2F2F7",
  card: "#FFFFFF",
  label: "#1C1C1E",
  secondaryLabel: "#6E6E73",
  tertiaryLabel: "#AEAEB2",
  separator: "#E5E5EA",
  fill: "#EEEEF3",
  accent: "#0A6CFF",
  accentSoft: "#E6F0FF",
  success: "#28A745",
  warning: "#F08C00",
  danger: "#E5383B",
  dangerSoft: "#FDECEC",
  purple: "#8E44EC",
  gray: "#8E8E93",
};

export const radius = { card: 18, control: 12 };

export const fonts = {
  mono: Platform.select({ ios: "Menlo", default: "monospace" }),
};

export const cardShadow = "0 1px 3px rgba(0, 0, 0, 0.06)";
