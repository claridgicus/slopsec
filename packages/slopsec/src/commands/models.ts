import fs from "node:fs";
import path from "node:path";
import { getConfig } from "@slopsec/core";
import { CLIPROXY_PROVIDER, cliproxyBaseUrl, fetchProxyModels } from "../auth/cliproxy.js";
import { groupProxyModels, printProxyModels, promptForProxyModel } from "../auth/model-picker.js";
import type { ModelRoute } from "../auth/model-route.js";
import { findConfigFile } from "../load-config.js";
import { resolveAgentType } from "../resolve-agent-type.js";
import { readSetupState, writeSetupState } from "../setup/state.js";
import { saveModelSelection } from "../setup/workspace-config.js";

interface ModelsCommandOptions {
  list?: boolean;
  json?: boolean;
  agent?: string;
  aiBaseUrl?: string;
  aiApiKeyEnv?: string;
}

function proxyRoute(options: ModelsCommandOptions): ModelRoute {
  const configured = getConfig()?.ai as ModelRoute | undefined;
  const saved = configured?.mode === "proxy" ? configured : undefined;
  const apiKeyEnv = options.aiApiKeyEnv ?? saved?.apiKeyEnv;
  return {
    mode: "proxy",
    provider: CLIPROXY_PROVIDER,
    baseUrl: cliproxyBaseUrl(options.aiBaseUrl ?? saved?.baseUrl),
    ...(apiKeyEnv ? { apiKeyEnv } : {}),
  };
}

export async function modelsCommand(options: ModelsCommandOptions): Promise<void> {
  if (options.agent && !["claude", "claude-agent-sdk", "codex", "pi"].includes(options.agent)) {
    throw new Error("--agent must be claude, codex, or pi");
  }
  const route = proxyRoute(options);
  const current = getConfig()?.defaultModel;
  const configFile = findConfigFile(process.cwd());
  const canPrompt = Boolean(process.stdin.isTTY && process.stdout.isTTY);

  if (options.json || options.list || !canPrompt || !configFile) {
    const groups = groupProxyModels(await fetchProxyModels(route), options.agent);
    if (options.json) {
      const models = groups.flatMap((group) =>
        group.models.map((model) => ({ ...model, agent: group.agent })),
      );
      console.log(JSON.stringify(models, null, 2));
      return;
    }
    printProxyModels(groups, { current });
    if (!options.list && !configFile) {
      console.log("\nNo slopsec.config.ts here. Run this in a slopsec workspace to save a choice.");
    }
    return;
  }

  const choice = await promptForProxyModel({ route, agent: options.agent, current });
  const agentType = resolveAgentType(choice.agent);
  saveModelSelection(configFile, { ...choice, route, agentType });

  // A resumed setup reads the model and route from its checkpoint first, and
  // would write the old choice back to the config.
  const originalCwd = process.cwd();
  process.chdir(path.dirname(configFile));
  try {
    for (const project of getConfig()?.projects ?? []) {
      const state = readSetupState(project.id);
      if (!state) continue;
      state.agent = {
        type: agentType,
        model: choice.model,
        ...(choice.thinkingLevel ? { thinkingLevel: choice.thinkingLevel } : {}),
      };
      if (state.connection) state.connection = { ...state.connection, route };
      writeSetupState(state);
    }
  } finally {
    process.chdir(originalCwd);
  }
  console.log(
    `\nSaved to ${path.relative(originalCwd, fs.realpathSync(configFile)) || configFile}: ${choice.model} with ${choice.agent}, ${choice.thinkingLevel} thinking.`,
  );
}
