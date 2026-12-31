/**
 * Newest models checked to work with each agent, used when nothing else
 * chooses one. On the CLIProxyAPI route, slopsec asks the proxy instead, so a
 * newer model is picked up there without changing this list.
 */
export const LATEST_MODELS = {
  claude: "claude-opus-5-6",
  codex: "gpt-6.3-astra",
  /** Triage only sorts finding text, so it uses a cheaper model. */
  triage: "claude-sonnet-5-6",
} as const;
