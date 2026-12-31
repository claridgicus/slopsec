import { describe, expect, it } from "vitest";
import { nonNegativeInteger, positiveInteger, severity } from "../cli-options.js";

describe("option parsers", () => {
  it("accepts only positive whole numbers for counts and names the flag", () => {
    expect(positiveInteger("--limit")("50")).toBe(50);
    for (const value of ["0", "-1", "1.5", "abc", "5x", ""]) {
      expect(() => positiveInteger("--limit")(value)).toThrow(
        `--limit must be a positive whole number, got "${value}"`,
      );
    }
  });

  it("keeps 0 for flags that document it", () => {
    expect(nonNegativeInteger("--spawn-rate")("0")).toBe(0);
    expect(() => nonNegativeInteger("--spawn-rate")("abc")).toThrow(/--spawn-rate must be 0 or/);
  });

  it("normalizes severities and rejects unknown ones", () => {
    expect(severity("--min-severity")("high")).toBe("HIGH");
    expect(() => severity("--min-severity")("CRITICAL")).toThrow(
      '--min-severity must be HIGH, MEDIUM, or LOW, got "CRITICAL"',
    );
  });
});
