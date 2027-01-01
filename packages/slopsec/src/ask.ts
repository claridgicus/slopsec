import type { Interface } from "node:readline/promises";
import { RESET, YELLOW } from "./formatters.js";

/** Ask until `parse` accepts the answer. It rejects one by throwing what to do instead. */
export async function askUntilValid<T>(
  prompt: Pick<Interface, "question">,
  question: string,
  parse: (answer: string) => T,
): Promise<T> {
  for (;;) {
    const answer = (await prompt.question(question)).trim();
    try {
      return parse(answer);
    } catch (error) {
      console.log(`${YELLOW}${error instanceof Error ? error.message : String(error)}${RESET}`);
    }
  }
}
