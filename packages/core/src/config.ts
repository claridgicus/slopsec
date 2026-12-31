import type {
  AgentPluginRef,
  ExecutorProvider,
  NotifierPlugin,
  OwnershipProvider,
  PeopleProvider,
  SlopsecPlugin,
} from "./plugin.js";
import type { Severity } from "./types.js";

export type ModelAuthMode = "proxy" | "gateway" | "direct" | "custom" | "local";
export type CredentialHeaderScheme = "bearer" | "raw";

/** How to find a model credential. Never holds the credential itself. */
export interface ModelRoute {
  mode: ModelAuthMode;
  provider: string;
  apiKeyEnv?: string;
  baseUrl?: string;
  /** Required for custom routes. Contains no secret. */
  credentialHeader?: { name: string; scheme: CredentialHeaderScheme };
  /** Backward-compatible flat spelling used by early config scaffolds. */
  authHeader?: string;
  authScheme?: CredentialHeaderScheme;
}

/** A project the user wants to scan. */
export interface ProjectDeclaration {
  id: string;
  /** Absolute or relative path to the codebase root. */
  root: string;
  /** `https://github.com/owner/repo/blob/branch`. Detected from the git remote when omitted. */
  githubUrl?: string;
  /** Markdown injected into the AI prompt as repo context (replaces INFO.md). */
  infoMarkdown?: string;
  /** Free-form text appended to the AI prompt for this project. */
  promptAppend?: string;
  /** Path prefixes that should be processed before others. */
  priorityPaths?: string[];
}

/**
 * One thing to pursue across a codebase. Every stage that prompts a model (investigate, revalidate,
 * triage) substitutes these fields into its prompt. The JSON output
 * contract stays in code, so a focus can't break parsing.
 */
export interface FocusDefinition {
  /** Shown by `slopsec focuses`. */
  summary: string;
  /** Tag that opens every finding's description, e.g. "COMPUTE WINS". */
  label: string;
  /** Who the agent is and what it is trying to achieve. */
  role: string;
  /** Markdown: what to look for. */
  lookFor: string;
  /** Finding categories and what each one covers. */
  categories: Record<string, string>;
  /** Markdown: the evidence a finding needs before it is worth reporting. */
  evidence: string;
  /** Markdown: what to leave alone. */
  ignore: string;
  /** Severities the agent may use, and what each means for this focus. */
  severities: Partial<Record<Severity, string>>;
  /** Markdown: what `recommendation` must contain. */
  recommendation: string;
  /** Markdown: how revalidation should try to prove a finding wrong. */
  disprove: string;
  /** Files to investigate, as globs relative to the project root. */
  files: { include: string[]; exclude?: string[] };
}

export interface SlopsecConfig {
  projects: ProjectDeclaration[];
  plugins?: SlopsecPlugin[];
  /** Custom focuses by name. An entry with a built-in's name replaces it. */
  focuses?: Record<string, FocusDefinition>;
  /** Used when `--focus` is omitted: a name, several separated by commas, or `all`. */
  defaultFocus?: string;
  defaultAgent?: string;
  /** Default model selected during setup; CLI --model overrides it. */
  defaultModel?: string;
  /** Harness-neutral effort level selected with the default model. */
  defaultThinkingLevel?: string;
  /** Non-secret default model credential route. Secret values stay in env/.env.local. */
  ai?: ModelRoute;
  /** Data directory, relative to the config file (default: `./data`). `SLOPSEC_DATA_ROOT` wins. */
  dataDir?: string;
}

/** Identity helper that gives users autocomplete on the config object. */
export function defineConfig(config: SlopsecConfig): SlopsecConfig {
  return config;
}

/**
 * Merged view of every plugin's contributions. Built once at CLI startup.
 *
 * Resolution rules:
 * - agents / notifiers: additive across plugins.
 * - ownership / people / executor: last plugin to declare the slot wins.
 *   This lets a more specific plugin override a default.
 */
export class PluginRegistry {
  agents: AgentPluginRef[] = [];
  notifiers: NotifierPlugin[] = [];
  ownership?: OwnershipProvider;
  people?: PeopleProvider;
  executor?: ExecutorProvider;
  commands: Array<(program: unknown) => void> = [];

  add(plugin: SlopsecPlugin): void {
    if (plugin.agents) this.agents.push(...plugin.agents);
    if (plugin.notifiers) this.notifiers.push(...plugin.notifiers);
    if (plugin.ownership) this.ownership = plugin.ownership;
    if (plugin.people) this.people = plugin.people;
    if (plugin.executor) this.executor = plugin.executor;
    if (plugin.commands) this.commands.push(plugin.commands);
  }
}

// --- Singleton accessor used by commands at runtime ---

let _registry: PluginRegistry = new PluginRegistry();
let _config: SlopsecConfig | undefined;
let _configPath: string | undefined;

export function getRegistry(): PluginRegistry {
  return _registry;
}

export function getConfig(): SlopsecConfig | undefined {
  return _config;
}

/** Absolute path to the loaded config file, or `undefined` if no config loaded. */
export function getConfigPath(): string | undefined {
  return _configPath;
}

/** Wired up by the CLI bootstrap after a config file has been loaded. */
export function setLoadedConfig(config: SlopsecConfig, configPath?: string): void {
  _config = config;
  _configPath = configPath;
  _registry = new PluginRegistry();
  for (const plugin of config.plugins ?? []) {
    _registry.add(plugin);
  }
}

/** Lookup a project by id, falling back to undefined. */
export function findProject(id: string): ProjectDeclaration | undefined {
  return _config?.projects.find((p) => p.id === id);
}
