import type { Severity } from "@slopsec/core";

// Parsers for option values. Each one names its flag, so the message says
// which value to correct.

/** For counts, where 0 or a typo would otherwise mean "no limit". */
export function positiveInteger(flag: string): (value: string) => number {
  return (value) => {
    if (!/^[1-9]\d*$/.test(value)) {
      throw new Error(`${flag} must be a positive whole number, got "${value}"`);
    }
    return Number(value);
  };
}

/** For flags that document 0 as a setting of its own. */
export function nonNegativeInteger(flag: string): (value: string) => number {
  return (value) => {
    if (!/^(0|[1-9]\d*)$/.test(value)) {
      throw new Error(`${flag} must be 0 or a positive whole number, got "${value}"`);
    }
    return Number(value);
  };
}

export function severity(flag: string): (value: string) => Severity {
  return (value) => {
    const upper = value.toUpperCase();
    if (upper === "HIGH" || upper === "MEDIUM" || upper === "LOW") return upper;
    throw new Error(`${flag} must be HIGH, MEDIUM, or LOW, got "${value}"`);
  };
}
