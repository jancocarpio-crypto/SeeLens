import { describe, expect, it } from "vitest";
import { formatTime, safeFileName } from "@/components/recorder/format";

describe("formatTime", () => {
  it("formats as HH:MM:SS", () => {
    expect(formatTime(0)).toBe("00:00:00");
    expect(formatTime(3_725_400)).toBe("01:02:05");
  });
});
describe("safeFileName", () => {
  it("removes invalid characters and falls back", () => {
    expect(safeFileName("a/b:c")).toBe("a-b-c");
    expect(safeFileName("  ")).toBe("grabacion");
  });
});
