import { describe, expect, it } from "vitest";
import { formatDuration, severityColor } from "../formatters.js";

describe("severityColor", () => {
  it("returns yellow for HIGH", () => {
    expect(severityColor("HIGH")).toBe("\x1b[33m");
  });

  it("returns cyan for MEDIUM", () => {
    expect(severityColor("MEDIUM")).toBe("\x1b[36m");
  });

  it("returns bright black for LOW", () => {
    expect(severityColor("LOW")).toBe("\x1b[90m");
  });
});

describe("formatDuration", () => {
  it("formats seconds", () => {
    expect(formatDuration(5000)).toBe("5s");
    expect(formatDuration(59000)).toBe("59s");
  });

  it("formats minutes and seconds", () => {
    expect(formatDuration(90_000)).toBe("1m 30s");
    expect(formatDuration(3_540_000)).toBe("59m 0s");
  });

  it("formats hours", () => {
    expect(formatDuration(3_661_000)).toBe("1h 1m");
  });

  it("formats milliseconds", () => {
    expect(formatDuration(450)).toBe("450ms");
  });

  it("formats zero", () => {
    expect(formatDuration(0)).toBe("0s");
  });
});
