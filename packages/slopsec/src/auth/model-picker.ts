import { createInterface } from "node:readline/promises";
import { LATEST_MODELS } from "@slopsec/core";
import { askUntilValid } from "../ask.js";
import { BOLD, CYAN, DIM, RESET } from "../formatters.js";
import { SetupProtocolError } from "../setup/protocol.js";
import { cliproxyBaseUrl, fetchProxyModels, type ProxyModel } from "./cliproxy.js";
import type { ModelRoute } from "./model-route.js";

export type ModelHarness = "codex" | "claude" | "pi";

export interface InteractiveModelSelection {
  agent: ModelHarness;
  model: string;
  thinkingLevel?: string;
}

function canonicalHarness(value: string | undefined): ModelHarness | undefined {
  if (value === "claude-agent-sdk" || value === "claude") return "claude";
  if (value === "codex" || value === "pi") return value;
  return undefined;
}

function compatibleHarness(route: ModelRoute, requested?: string): ModelHarness | undefined {
  if (route.mode === "direct") return route.provider === "anthropic" ? "claude" : "codex";
  if (route.mode === "custom") return "pi";
  return canonicalHarness(requested);
}

export function inferModelHarness(slug: string): ModelHarness {
  if (/^(?:openai\/|codex-)?gpt-/i.test(slug)) return "codex";
  if (/^(?:anthropic\/)?claude-/i.test(slug)) return "claude";
  return "pi";
}

function modelForHarness(slug: string, harness: ModelHarness): string {
  if (harness === "codex" && slug.startsWith("openai/")) return slug.slice("openai/".length);
  if (harness === "claude" && slug.startsWith("anthropic/")) {
    return slug.slice("anthropic/".length);
  }
  return slug;
}

function displayHarness(harness: ModelHarness): string {
  if (harness === "claude") return "Claude";
  if (harness === "codex") return "Codex";
  return "Pi";
}

export interface ProxyModelGroup {
  agent: ModelHarness;
  models: ProxyModel[];
}

/**
 * Group models by the agent that runs them best. Pi can run any of them, so
 * asking for Pi keeps the whole list.
 */
export function groupProxyModels(models: ProxyModel[], agent?: string): ProxyModelGroup[] {
  const requested = canonicalHarness(agent);
  if (requested === "pi") return [{ agent: "pi", models }];
  return (["claude", "codex", "pi"] as const)
    .filter((harness) => !requested || harness === requested)
    .map((harness) => ({
      agent: harness,
      models: models.filter((model) => inferModelHarness(model.id) === harness),
    }))
    .filter((group) => group.models.length > 0);
}

/**
 * Newest model for an agent, or for the first agent that has one. For Claude
 * that means the newest Opus, so a new Haiku doesn't become the default.
 */
export function newestProxyModel(
  models: ProxyModel[],
  agent?: string,
): InteractiveModelSelection | undefined {
  const [group] = groupProxyModels(models, agent);
  if (!group) return undefined;
  const opus = group.models.find((model) => model.id.startsWith("claude-opus-"));
  const model = (group.agent === "claude" && opus) || group.models[0];
  return { agent: group.agent, model: model.id };
}

/** Newest models by route, for setups that name no model. */
export async function resolveLatestModel(options: {
  route: ModelRoute;
  agent?: string;
  fetchImpl?: typeof fetch;
}): Promise<InteractiveModelSelection> {
  if (options.route.mode === "proxy") {
    const models = await fetchProxyModels(options.route, { fetchImpl: options.fetchImpl });
    const newest = newestProxyModel(models, options.agent);
    if (!newest) throw new Error(`CLIProxyAPI lists no models for --agent ${options.agent}`);
    return { ...newest, thinkingLevel: "medium" };
  }
  const [latest] = latestChoices(compatibleHarness(options.route, options.agent));
  if (latest) return latest;
  throw new SetupProtocolError({
    code: "MODEL_REQUIRED",
    message: "Pass --model <model>. slopsec has no default model for Pi on this route.",
    missingInputs: ["model"],
  });
}

function latestChoices(harness: ModelHarness | undefined): InteractiveModelSelection[] {
  return (["claude", "codex"] as const)
    .filter((agent) => !harness || harness === agent)
    .map((agent) => ({ agent, model: LATEST_MODELS[agent], thinkingLevel: "medium" }));
}

export function printProxyModels(
  groups: ProxyModelGroup[],
  options: { current?: string; numbered?: boolean } = {},
): void {
  let index = 0;
  for (const group of groups) {
    console.log(`\n  ${BOLD}${displayHarness(group.agent)}${RESET}`);
    for (const model of group.models) {
      index++;
      const number = options.numbered ? `${String(index).padStart(3)}. ` : "  ";
      const via = model.ownedBy ? `  ${DIM}${model.ownedBy}${RESET}` : "";
      const current = model.id === options.current ? `  ${CYAN}(current)${RESET}` : "";
      console.log(`  ${number}${model.id}${via}${current}`);
    }
  }
}

type Prompt = ReturnType<typeof createInterface>;

async function askThinkingLevel(prompt: Prompt): Promise<string> {
  return await askUntilValid(prompt, "Thinking level [medium]: ", (answer) => {
    const level = answer || "medium";
    if (!["minimal", "low", "medium", "high", "xhigh"].includes(level)) {
      throw new Error("Thinking level must be minimal, low, medium, high, or xhigh");
    }
    return level;
  });
}

/** Let the user pick from the models the running proxy lists. */
export async function promptForProxyModel(options: {
  route: ModelRoute;
  agent?: string;
  current?: string;
  fetchImpl?: typeof fetch;
}): Promise<InteractiveModelSelection> {
  const models = await fetchProxyModels(options.route, { fetchImpl: options.fetchImpl });
  const groups = groupProxyModels(models, options.agent);
  if (groups.length === 0) {
    throw new Error(`CLIProxyAPI lists no models for --agent ${options.agent}`);
  }
  console.log(`\nModels available from CLIProxyAPI at ${cliproxyBaseUrl(options.route.baseUrl)}:`);
  printProxyModels(groups, { current: options.current, numbered: true });
  const choices = groups.flatMap((group) =>
    group.models.map((model) => ({ agent: group.agent, model: model.id })),
  );
  const preferred = options.current ?? newestProxyModel(models, options.agent)?.model;
  const fallback = choices.findIndex((choice) => choice.model === preferred);
  const defaultAnswer = String(Math.max(fallback, 0) + 1);
  const prompt = createInterface({ input: process.stdin, output: process.stdout });
  try {
    const choice = await askUntilValid(
      prompt,
      `\nModel, by number or name [${defaultAnswer}]: `,
      (typed) => {
        const answer = typed || defaultAnswer;
        const found = /^\d+$/.test(answer)
          ? choices[Number(answer) - 1]
          : choices.find((candidate) => candidate.model === answer);
        if (!found) throw new Error(`CLIProxyAPI does not list "${answer}"`);
        return found;
      },
    );
    return { ...choice, thinkingLevel: await askThinkingLevel(prompt) };
  } finally {
    prompt.close();
  }
}

export async function promptForModelSelection(options: {
  route: ModelRoute;
  agent?: string;
  fetchImpl?: typeof fetch;
}): Promise<InteractiveModelSelection> {
  if (options.route.mode === "proxy") return promptForProxyModel(options);
  console.log("\nChoose the model Slopsec should use:");
  const requiredHarness = compatibleHarness(options.route, options.agent);
  const latest = latestChoices(requiredHarness);
  const prompt = createInterface({ input: process.stdin, output: process.stdout });
  try {
    for (const [index, choice] of latest.entries()) {
      console.log(
        `  ${index + 1}. ${BOLD}${choice.model}${RESET} · ${displayHarness(choice.agent)} · ${choice.thinkingLevel}  ${CYAN}latest${RESET}`,
      );
    }
    const customIndex = latest.length + 1;
    console.log(`  ${customIndex}. Type another model name`);
    const selected = await askUntilValid(prompt, "\nModel [1]: ", (answer) => {
      const number = Number(answer || "1");
      if (!Number.isInteger(number) || number < 1 || number > customIndex) {
        throw new Error(`Enter a number from 1 to ${customIndex}`);
      }
      return number;
    });
    if (selected < customIndex) return latest[selected - 1];

    const slug = await askUntilValid(prompt, "Model name: ", (answer) => {
      if (!answer || /\s/.test(answer)) throw new Error("Enter a model name without spaces");
      return answer;
    });
    let agent = requiredHarness ?? inferModelHarness(slug);
    if (!requiredHarness) {
      const inferred = agent;
      agent = await askUntilValid(
        prompt,
        `Agent harness (codex, claude, pi) [${inferred}]: `,
        (answer) => {
          const harness = canonicalHarness(answer || inferred);
          if (!harness) throw new Error("Agent harness must be codex, claude, or pi");
          return harness;
        },
      );
    }
    return {
      agent,
      model: modelForHarness(slug, agent),
      thinkingLevel: await askThinkingLevel(prompt),
    };
  } finally {
    prompt.close();
  }
}
