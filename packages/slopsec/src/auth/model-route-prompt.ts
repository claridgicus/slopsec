import { createInterface } from "node:readline/promises";
import { askUntilValid } from "../ask.js";
import { CLIPROXY_DEFAULT_BASE_URL, DEFAULT_MODEL_ROUTE } from "./cliproxy.js";
import type { ModelRoute } from "./model-route.js";

export interface InteractiveModelChoice {
  route: ModelRoute;
  defaultAgent?: "codex" | "claude";
}

export async function promptForModelRoute(): Promise<InteractiveModelChoice> {
  const prompt = createInterface({ input: process.stdin, output: process.stdout });
  try {
    console.log("\nChoose how Slopsec should access an AI model:");
    console.log(`  1. CLIProxyAPI on this machine, ${CLIPROXY_DEFAULT_BASE_URL} (recommended)`);
    console.log("  2. My OpenAI API key");
    console.log("  3. My Anthropic API key");
    console.log("  4. Use local subscriptions (claude/codex already logged in on this machine)");
    const answer = await askUntilValid(prompt, "\nModel access [1]: ", (typed) => {
      const choice = typed || "1";
      if (!/^[1-4]$/.test(choice)) throw new Error("Enter a number from 1 to 4");
      return choice;
    });
    if (answer === "1") return { route: DEFAULT_MODEL_ROUTE };
    if (answer === "4") return { route: { mode: "local", provider: "local" } };
    const openai = answer === "2";
    const defaultEnv = openai ? "OPENAI_API_KEY" : "ANTHROPIC_API_KEY";
    const apiKeyEnv = await askUntilValid(
      prompt,
      `Credential environment variable [${defaultEnv}]: `,
      (typed) => {
        const name = typed || defaultEnv;
        // Don't repeat the answer: it may be the key itself.
        if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) {
          throw new Error(`Enter the name of the variable, such as ${defaultEnv}, not the key`);
        }
        return name;
      },
    );
    return {
      route: {
        mode: "direct",
        provider: openai ? "openai" : "anthropic",
        apiKeyEnv,
      },
      defaultAgent: openai ? "codex" : "claude",
    };
  } finally {
    prompt.close();
  }
}
