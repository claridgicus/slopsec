import { getConfig } from "@slopsec/core";
import { listFocuses } from "@slopsec/processor";
import { focusNames } from "../focus.js";
import { BOLD, DIM, RESET } from "../formatters.js";

export function focusesCommand(): void {
  const chosen = getConfig()?.defaultFocus;
  const defaults = new Set(chosen ? focusNames(chosen) : []);
  const focuses = Object.entries(listFocuses());
  const width = Math.max(...focuses.map(([name]) => name.length));
  for (const [name, { summary }] of focuses) {
    const mark = defaults.has(name) ? ` ${DIM}(default)${RESET}` : "";
    console.log(`  ${BOLD}${name.padEnd(width)}${RESET}  ${summary}${mark}`);
  }
  console.log(`\nRun several at once with --focus <name>,<name>, or every one with --focus all.`);
}
