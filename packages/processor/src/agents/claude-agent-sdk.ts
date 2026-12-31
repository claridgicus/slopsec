import { query, type SandboxSettings, type SDKResultMessage } from "@anthropic-ai/claude-agent-sdk";
import { LATEST_MODELS } from "@slopsec/core";
import {
  type AgentPhase,
  attributionHeaders,
  backoff,
  buildInvestigatePrompt,
  buildRevalidatePrompt,
  classifyQuotaError,
  finishInvestigation,
  finishRevalidation,
  isGatewayBaseUrl,
  isTransientError,
  MAX_ATTEMPTS,
  QuotaExhaustedError,
} from "./shared.js";
import type {
  AgentPlugin,
  AgentProgress,
  BatchMeta,
  InvestigateOutput,
  InvestigateParams,
  RevalidateOutput,
  RevalidateParams,
  SetupTaskParams,
} from "./types.js";

/**
 * Optional path to the Claude Code native binary. The SDK normally
 * resolves this from its bundled platform-specific optional
 * dependencies, but pnpm sometimes ships incomplete content for
 * platform variants it didn't fetch (the Linux-x64-musl shell exists
 * but its `claude` binary is absent). Setting this env var lets CI
 * point at a separately-installed `@anthropic-ai/claude-code` and
 * sidestep the resolution path entirely.
 */
const CLAUDE_CODE_EXECUTABLE = process.env.CLAUDE_CODE_EXECUTABLE;

/**
 * Variables the Claude Code CLI / spawned shell legitimately needs.
 * Same defense as the codex allowlist: prompt-injection via repository
 * content cannot ask the agent to `cat /proc/self/environ` and read
 * GITHUB_TOKEN, AWS_*, etc. when none of those reach the spawn env.
 *
 * The Claude SDK's `query()` accepts an `env` option that REPLACES
 * process.env in the spawned `claude` child. We construct a minimal
 * environment from this allowlist plus the credentials Claude actually
 * needs to authenticate.
 */
const CLAUDE_ENV_ALLOWLIST = new Set<string>([
  "PATH",
  "HOME",
  "USER",
  "LOGNAME",
  "SHELL",
  "TERM",
  "TZ",
  "LANG",
  "LANGUAGE",
  "LC_ALL",
  "LC_CTYPE",
  "LC_MESSAGES",
  "LC_COLLATE",
  "LC_NUMERIC",
  "LC_TIME",
  "TMPDIR",
  "TMP",
  "TEMP",
  "PWD",
  "NODE_PATH",
  "NODE_OPTIONS",
  "NPM_CONFIG_USERCONFIG",
  "DEBUG_CLAUDE_AGENT_SDK",
  "CLAUDE_CODE_ENTRYPOINT",
  "CLAUDE_CODE_DEBUG_LOGS_DIR",
]);

/**
 * Sandbox settings for the local run. The Claude Agent SDK can wrap the
 * spawned `claude` CLI in an OS-level sandbox (bubblewrap on Linux,
 * sandbox-exec/Seatbelt on macOS) so the agent's Bash tool can't escape
 * the host process — defense in depth on top of `permissionMode:
 * "dontAsk"` and the `allowedTools` allowlist.
 *
 * - In-VM (SLOPSEC_INSIDE_SANDBOX=1): no nested sandbox. The Vercel
 *   Sandbox microVM is the real boundary, and a nested OS sandbox just
 *   adds failure modes.
 * - Local: enable, auto-allow Bash without prompting, and degrade
 *   gracefully if the OS sandbox dependency is missing instead of
 *   hard-failing the run (`failIfUnavailable: false`). No filesystem or
 *   network restrictions are layered on top — the agent already only
 *   gets Read/Glob/Grep/Bash and `permissionMode: "dontAsk"` keeps
 *   everything quiet.
 */
function buildSandbox(): SandboxSettings | undefined {
  if (process.env.SLOPSEC_INSIDE_SANDBOX === "1") return undefined;
  return {
    enabled: true,
    autoAllowBashIfSandboxed: true,
    failIfUnavailable: false,
  };
}

/**
 * Build the minimal env passed to the Claude Code child process.
 * Allowlist + the credential routing the SDK was about to read off
 * `process.env` itself. Anything else (CI tokens, cloud creds, custom
 * vars) is dropped.
 *
 * Exported for tests.
 */
export function buildClaudeEnv(): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (typeof v !== "string") continue;
    if (CLAUDE_ENV_ALLOWLIST.has(k) || k.startsWith("LC_")) {
      env[k] = v;
    }
  }
  // Forward only the credential routing pair the SDK needs to auth.
  // ANTHROPIC_AUTH_TOKEN + ANTHROPIC_BASE_URL is the gateway pair;
  // ANTHROPIC_API_KEY covers direct-Anthropic. CLAUDE_CODE_OAUTH_TOKEN
  // is the subscription-mode token. Forwarding only these (rather
  // than wholesale process.env) means the agent's Bash sees just
  // these specific values — no GITHUB_TOKEN, AWS_*, etc.
  for (const k of [
    "ANTHROPIC_API_KEY",
    "ANTHROPIC_AUTH_TOKEN",
    "ANTHROPIC_BASE_URL",
    "CLAUDE_CODE_OAUTH_TOKEN",
  ]) {
    const v = process.env[k];
    if (typeof v === "string") env[k] = v;
  }
  // Gateway-bound runs carry the App Attribution headers via the CLI's
  // ANTHROPIC_CUSTOM_HEADERS (newline-separated `Name: Value` pairs).
  // The value is constructed here rather than allowlisted from
  // process.env wholesale, so repo-content prompt injection can't
  // smuggle arbitrary headers through the environment — but a header
  // the user explicitly set in their own ANTHROPIC_CUSTOM_HEADERS wins
  // over ours.
  if (isGatewayBaseUrl(env.ANTHROPIC_BASE_URL)) {
    const userValue = process.env.ANTHROPIC_CUSTOM_HEADERS ?? "";
    const userNames = new Set(
      userValue
        .split("\n")
        .map((line) => line.slice(0, line.indexOf(":")).trim().toLowerCase())
        .filter(Boolean),
    );
    const ours = Object.entries(attributionHeaders())
      .filter(([name]) => !userNames.has(name))
      .map(([name, value]) => `${name}: ${value}`);
    const combined = [userValue, ...ours].filter(Boolean).join("\n");
    if (combined) env.ANTHROPIC_CUSTOM_HEADERS = combined;
  }
  return env;
}

type ClaudeEffort = "low" | "medium" | "high" | "max";

/**
 * Map the harness-neutral thinkingLevel to the Claude SDK's effort scale.
 * Applies to the main investigate/revalidate runs only; special-purpose
 * follow-up calls (refusal report, JSON repair) keep their own settings.
 */
function resolveMainRunEffort(config: Record<string, unknown>): ClaudeEffort {
  const level = config.thinkingLevel;
  if (level === "minimal" || level === "low") return "low";
  if (level === "medium" || level === "high") return level;
  return "max"; // xhigh and unset both mean full effort
}

/**
 * Why a query ended without a usable answer, or undefined when it has one.
 * API failures arrive as subtype `success` with `is_error` set and the error
 * text in `result`, so the subtype alone is not enough. The HTTP status goes
 * first because the text doesn't always say whether a retry can help.
 */
function resultError(msg: SDKResultMessage): string | undefined {
  if (msg.subtype !== "success") return msg.errors.join("; ") || msg.subtype;
  if (!msg.is_error) return undefined;
  const text = msg.result || "unknown";
  return msg.api_error_status ? `HTTP ${msg.api_error_status}: ${text}` : text;
}

async function runToollessFollowUp(
  sessionId: string,
  model: string,
  projectRoot: string,
  prompt: string,
): Promise<string | undefined> {
  let raw = "";
  try {
    for await (const message of query({
      prompt,
      options: {
        cwd: projectRoot,
        allowedTools: [],
        permissionMode: "dontAsk",
        maxTurns: 1,
        model,
        resume: sessionId,
        thinking: { type: "adaptive" },
        effort: "low",
        ...(CLAUDE_CODE_EXECUTABLE ? { pathToClaudeCodeExecutable: CLAUDE_CODE_EXECUTABLE } : {}),
        env: buildClaudeEnv(),
        sandbox: buildSandbox(),
      },
    })) {
      const msg = message as Record<string, any>;
      if (msg.type === "result") {
        if (resultError(msg as SDKResultMessage)) return undefined;
        raw = String(msg.result ?? "");
      }
    }
  } catch {
    return undefined;
  }

  return raw;
}

export async function runClaudeSetupTask(params: SetupTaskParams): Promise<string> {
  const model = (params.config.model as string) ?? LATEST_MODELS.claude;
  const abortController = new AbortController();
  const abort = () => abortController.abort();
  if (params.signal) {
    if (params.signal.aborted) abort();
    else params.signal.addEventListener("abort", abort, { once: true });
  }
  let resultText = "";
  try {
    params.onProgress?.({
      type: "started",
      message: `Understanding repository with Claude (${model})`,
    });
    for await (const message of query({
      prompt: params.prompt,
      options: {
        cwd: params.projectRoot,
        allowedTools: ["Read", "Glob", "Grep"],
        permissionMode: "dontAsk",
        maxTurns: (params.config.maxTurns as number) ?? 40,
        model,
        thinking: { type: "adaptive" },
        effort: resolveMainRunEffort(params.config),
        ...(CLAUDE_CODE_EXECUTABLE ? { pathToClaudeCodeExecutable: CLAUDE_CODE_EXECUTABLE } : {}),
        env: buildClaudeEnv(),
        sandbox: buildSandbox(),
        abortController,
      },
    })) {
      const msg = message as Record<string, any>;
      if (msg.type === "assistant") {
        const toolUses = msg.message?.content?.filter((b: any) => b.type === "tool_use") ?? [];
        for (const tool of toolUses) {
          const input = tool.input ?? {};
          const target = input.file_path || input.pattern || "";
          params.onProgress?.({
            type: "tool_use",
            message: `${tool.name}${target ? `: ${String(target).split("/").slice(-3).join("/")}` : ""}`,
          });
        }
      } else if (msg.type === "result") {
        const failure = resultError(msg as SDKResultMessage);
        if (failure) throw new Error(failure);
        resultText = String(msg.result ?? "");
      }
    }
  } finally {
    params.signal?.removeEventListener("abort", abort);
  }
  if (!resultText.trim()) throw new Error("Claude produced no setup result");
  params.onProgress?.({ type: "complete", message: "Repository setup analysis complete" });
  return resultText.trim();
}

interface ClaudeRun {
  resultText: string;
  sessionId: string | undefined;
  sdkMeta: Partial<BatchMeta>;
  durationMs: number;
  turnCount: number;
  toolUseCount: number;
}

/**
 * Run one prompt to a final answer, retrying transient failures. Throws when
 * no attempt produces one: an empty answer must not look like a clean run
 * that found nothing.
 */
async function* runClaudeQuery(params: {
  phase: AgentPhase;
  prompt: string;
  model: string;
  config: Record<string, unknown>;
  projectRoot: string;
  signal?: AbortSignal;
}): AsyncGenerator<AgentProgress, ClaudeRun> {
  const { phase, prompt, model, config, projectRoot, signal } = params;
  const noun = phase === "revalidate" ? "revalidation " : "";
  // The SDK takes an AbortController, not a signal. The processor aborts the
  // signal when another batch runs out of quota, and passing that on cancels
  // the in-flight request instead of waiting for the next message.
  const abortController = new AbortController();
  const abort = () => abortController.abort();
  if (signal?.aborted) abort();
  else signal?.addEventListener("abort", abort, { once: true });

  const startTime = Date.now();
  let lastError = "";
  try {
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
      if (attempt > 1) {
        yield {
          type: "thinking",
          message: `Retrying ${noun}batch after transient error (attempt ${attempt}/${MAX_ATTEMPTS}): ${lastError.slice(0, 200)}`,
        };
        lastError = "";
      }
      let sessionId: string | undefined;
      let resultText = "";
      let turnCount = 0;
      let toolUseCount = 0;
      let sdkMeta: Partial<BatchMeta> = {};
      let failure: string | undefined;

      try {
        for await (const message of query({
          prompt,
          options: {
            cwd: projectRoot,
            allowedTools: ["Read", "Glob", "Grep", "Bash"],
            permissionMode: "dontAsk",
            maxTurns: (config.maxTurns as number) ?? 150,
            model,
            thinking: { type: "adaptive" },
            effort: resolveMainRunEffort(config),
            ...(CLAUDE_CODE_EXECUTABLE
              ? { pathToClaudeCodeExecutable: CLAUDE_CODE_EXECUTABLE }
              : {}),
            env: buildClaudeEnv(),
            sandbox: buildSandbox(),
            abortController,
          },
        })) {
          const msg = message as Record<string, any>;

          // The SDK tags billing failures (`SDKAssistantMessageError`), which
          // beats guessing from the text. Checked outside the inner
          // try/catch, which swallows errors to keep the message loop going.
          if (msg.error === "billing_error") {
            throw new QuotaExhaustedError("anthropic-credits", "SDK error tag: billing_error");
          }

          try {
            switch (msg.type) {
              case "system":
                if (msg.subtype === "init") {
                  sessionId = msg.session_id;
                }
                break;

              case "assistant": {
                turnCount++;
                const elapsed = ((Date.now() - startTime) / 1000).toFixed(0);
                const toolUses =
                  msg.message?.content?.filter((b: any) => b.type === "tool_use") ?? [];
                for (const tu of toolUses) {
                  toolUseCount++;
                  const input = tu.input ?? {};
                  const target = input.file_path || input.pattern || input.command || "";
                  const short =
                    typeof target === "string" ? target.split("/").slice(-3).join("/") : "";
                  yield {
                    type: "tool_use",
                    message: `${tu.name}${short ? `: ${short}` : ""}`,
                  };
                }
                if (toolUses.length === 0) {
                  yield {
                    type: "thinking",
                    message: `Turn ${turnCount} (${elapsed}s, ${toolUseCount} tool calls)`,
                  };
                }
                break;
              }

              case "tool_progress":
                yield {
                  type: "tool_use",
                  message: `${msg.tool_name} (${msg.elapsed_time_seconds?.toFixed(0) ?? "?"}s)`,
                };
                break;

              case "tool_use_summary":
                yield { type: "thinking", message: msg.summary };
                break;

              case "result":
                failure = resultError(msg as SDKResultMessage);
                if (!failure) {
                  resultText = msg.result;
                  sdkMeta = {
                    durationApiMs: msg.duration_api_ms,
                    numTurns: msg.num_turns,
                    costUsd: msg.total_cost_usd,
                    agentSessionId: msg.session_id,
                  };
                  if (msg.usage) {
                    sdkMeta.usage = {
                      inputTokens: msg.usage.input_tokens ?? 0,
                      outputTokens: msg.usage.output_tokens ?? 0,
                      cacheReadInputTokens: msg.usage.cache_read_input_tokens ?? 0,
                      cacheCreationInputTokens: msg.usage.cache_creation_input_tokens ?? 0,
                    };
                  }
                } else {
                  lastError = failure;
                  yield { type: "error", message: `Agent error: ${lastError.slice(0, 300)}` };
                }
                break;
            }
          } catch (msgErr) {
            yield {
              type: "error",
              message: `Error processing SDK message: ${msgErr instanceof Error ? msgErr.message : String(msgErr)}`,
            };
          }
        }
      } catch (sdkErr) {
        // The SDK also throws after a failed result, without the HTTP status.
        lastError = failure ?? (sdkErr instanceof Error ? sdkErr.message : String(sdkErr));
        yield { type: "error", message: `Agent SDK error: ${lastError.slice(0, 300)}` };
      }

      if (resultText) {
        const durationMs = Date.now() - startTime;
        return { resultText, sessionId, sdkMeta, durationMs, turnCount, toolUseCount };
      }
      // Quota beats every other classification: a 429 here can mean an empty
      // wallet, and retrying hits the same wall. Throw so the processor can
      // abort the other in-flight batches.
      const quotaSource = classifyQuotaError(lastError, "claude");
      if (quotaSource) {
        throw new QuotaExhaustedError(quotaSource, lastError);
      }
      if (attempt >= MAX_ATTEMPTS || !isTransientError(lastError)) break;
      await backoff(attempt);
    }
  } finally {
    signal?.removeEventListener("abort", abort);
  }

  throw new Error(
    `Claude Agent SDK produced no ${noun}result after ${MAX_ATTEMPTS} attempt(s). ` +
      `Last error: ${lastError || "(none captured)"}.`,
  );
}

export class ClaudeAgentSdkPlugin implements AgentPlugin {
  type = "claude-agent-sdk";

  async *investigate(params: InvestigateParams): AsyncGenerator<AgentProgress, InvestigateOutput> {
    const { batch, projectRoot, promptTemplate, projectInfo, config, focus, signal, projectId } =
      params;
    const model = (config.model as string) ?? LATEST_MODELS.claude;

    yield {
      type: "started",
      message: `Investigating ${batch.length} file(s) with Claude Agent SDK (${model})`,
    };

    const { resultText, sessionId, sdkMeta, durationMs, turnCount, toolUseCount } =
      yield* runClaudeQuery({
        phase: "investigate",
        prompt: buildInvestigatePrompt({ promptTemplate, projectInfo, batch, focus }),
        model,
        config,
        projectRoot,
        signal,
      });
    const { results, refusal } = yield* finishInvestigation({
      resultText,
      batch,
      focus,
      followUp: sessionId
        ? (p) => runToollessFollowUp(sessionId, model, projectRoot, p)
        : undefined,
      agentLabel: "Claude",
      agentType: this.type,
      projectId,
    });

    const costStr = sdkMeta.costUsd != null ? ` $${sdkMeta.costUsd.toFixed(3)}` : "";
    const tokensStr = sdkMeta.usage
      ? ` ${sdkMeta.usage.inputTokens + sdkMeta.usage.outputTokens} tokens`
      : "";
    yield {
      type: "complete",
      message: `Investigation complete (${(durationMs / 1000).toFixed(1)}s, ${turnCount} turns, ${toolUseCount} tool calls${costStr}${tokensStr}${refusal?.refused ? " ⚠️  refusal" : ""})`,
    };

    return { results, meta: { durationMs, ...sdkMeta, refusal } };
  }

  async *revalidate(params: RevalidateParams): AsyncGenerator<AgentProgress, RevalidateOutput> {
    const {
      batch,
      projectRoot,
      projectInfo,
      config,
      focus,
      force = false,
      onlyFindingIds,
      signal,
      projectId,
    } = params;
    const model = (config.model as string) ?? LATEST_MODELS.claude;
    const { prompt, expected } = buildRevalidatePrompt({
      batch,
      projectRoot,
      projectInfo,
      focus,
      force,
      onlyFindingIds: onlyFindingIds ? new Set(onlyFindingIds) : undefined,
    });

    yield {
      type: "started",
      message: `Revalidating ${expected.length} finding(s) across ${batch.length} file(s)`,
    };

    const { resultText, sessionId, sdkMeta, durationMs, turnCount } = yield* runClaudeQuery({
      phase: "revalidate",
      prompt,
      model,
      config,
      projectRoot,
      signal,
    });
    const { refusal, ...outcome } = yield* finishRevalidation({
      resultText,
      batch,
      focus,
      expected,
      followUp: sessionId
        ? (p) => runToollessFollowUp(sessionId, model, projectRoot, p)
        : undefined,
      agentLabel: "Claude",
      agentType: this.type,
      projectId,
    });

    const costStr = sdkMeta.costUsd != null ? ` $${sdkMeta.costUsd.toFixed(3)}` : "";
    yield {
      type: "complete",
      message: `Revalidation complete (${(durationMs / 1000).toFixed(1)}s, ${turnCount} turns${costStr}, ${outcome.verdicts.length} verdicts${refusal?.refused ? " ⚠️  refusal" : ""})`,
    };

    return { ...outcome, meta: { durationMs, ...sdkMeta, refusal } };
  }
}
