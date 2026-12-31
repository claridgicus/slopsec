import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FOCUSES } from "../prompt/focuses.js";

// Each startThread() call takes the next scripted event list.
const scripts: Array<Array<Record<string, unknown>>> = [];
const followUps: string[] = [];
const codexHomes: string[] = [];

vi.mock("@openai/codex-sdk", () => {
  class Codex {
    constructor(private options: { env: Record<string, string> }) {
      codexHomes.push(options.env.CODEX_HOME);
    }
    startThread() {
      const events = scripts.shift() ?? [];
      const { env } = this.options;
      return {
        id: "thread-1",
        runStreamed: async () => ({
          events: (async function* () {
            for (const e of events) {
              if (e.type === "throw") throw new Error(String(e.message));
              if (e.type === "stderr") {
                fs.writeFileSync(env.CODEX_STDERR_LOG, String(e.message));
                continue;
              }
              yield e;
            }
          })(),
        }),
      };
    }
    resumeThread() {
      return {
        run: async (prompt: string) => {
          followUps.push(prompt);
          return { finalResponse: '{"refused": false}' };
        },
      };
    }
  }
  return { Codex };
});

vi.mock("../agents/shared.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../agents/shared.js")>();
  return { ...actual, backoff: async () => {} };
});

const { CodexAgentSdkPlugin, codexIncompleteTurnReason } = await import("../agents/codex-sdk.js");
const { REFUSAL_FOLLOWUP_PROMPT, ContentFilteredError } = await import("../agents/shared.js");

const FLAGGED =
  "This content was flagged for possible cybersecurity risk. If this seems wrong, try rephrasing your request.";
const batch = [
  { filePath: "a.ts", findings: [finding("finding_a")] } as any,
  { filePath: "b.ts", findings: [finding("finding_b")] } as any,
];

const PHASES = ["investigate", "revalidate"] as const;
type Phase = (typeof PHASES)[number];

const ANSWERS = {
  investigate: [
    { filePath: "a.ts", findings: [] },
    { filePath: "b.ts", findings: [] },
  ],
  revalidate: [
    { findingId: "F1", verdict: "true-positive", reasoning: "r" },
    { findingId: "F2", verdict: "fixed", reasoning: "r" },
  ],
};

function finding(findingId: string) {
  return {
    findingId,
    severity: "HIGH",
    category: "c",
    title: findingId,
    description: "d",
    lineNumbers: [1],
    recommendation: "r",
    confidence: "high",
  };
}

function progressThenFailure(message: string): Array<Record<string, unknown>> {
  return [
    { type: "thread.started", thread_id: "thread-1" },
    { type: "turn.started" },
    { type: "item.completed", item: { type: "command_execution", command: "cat a.ts" } },
    {
      type: "item.completed",
      item: {
        type: "agent_message",
        text: "The allowlist falls back to [] here; checking the caller next.",
      },
    },
    { type: "turn.failed", error: { message } },
  ];
}

function completedTurn(phase: Phase): Array<Record<string, unknown>> {
  return [
    { type: "thread.started", thread_id: "thread-2" },
    { type: "turn.started" },
    {
      type: "item.completed",
      item: {
        type: "agent_message",
        text: `\`\`\`json\n${JSON.stringify(ANSWERS[phase])}\n\`\`\``,
      },
    },
    {
      type: "turn.completed",
      usage: { input_tokens: 10, cached_input_tokens: 0, output_tokens: 5 },
    },
  ];
}

async function run(phase: Phase, signal?: AbortSignal) {
  const agent = new CodexAgentSdkPlugin();
  const params = {
    batch,
    projectRoot: os.tmpdir(),
    projectInfo: "",
    config: { model: "gpt-5.4" },
    projectId: "test",
    focus: FOCUSES.slop,
    signal,
  };
  const gen: AsyncGenerator<any, any> =
    phase === "investigate"
      ? agent.investigate({ ...params, promptTemplate: "" })
      : agent.revalidate(params);
  const progress: any[] = [];
  for (;;) {
    const step = await gen.next();
    if (step.done) return { progress, output: step.value };
    progress.push(step.value);
  }
}

/** The results or verdicts of a run. */
function answerOf(output: any) {
  return output.results ?? output.verdicts;
}

describe.each(PHASES)("codex %s with an incomplete turn", (phase) => {
  const created: string[] = [];

  beforeEach(() => {
    scripts.length = 0;
    followUps.length = 0;
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "slopsec-codex-user-"));
    fs.writeFileSync(path.join(home, "auth.json"), "{}");
    created.push(home);
    vi.stubEnv("CODEX_HOME", home);
    vi.stubEnv("OPENAI_API_KEY", "");
    vi.stubEnv("ANTHROPIC_AUTH_TOKEN", "");
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    for (const dir of created.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
  });

  it("hands a content-filter block to the processor instead of parsing progress notes", async () => {
    scripts.push(progressThenFailure(FLAGGED), completedTurn(phase));
    await expect(run(phase)).rejects.toBeInstanceOf(ContentFilteredError);
    // No same-batch retry and no JSON repair or refusal follow-up.
    expect(scripts).toHaveLength(1);
    expect(followUps).toEqual([]);
  });

  it("retries other incomplete turns on the same batch", async () => {
    scripts.push(progressThenFailure("upstream stream reset"), completedTurn(phase));
    const { progress, output } = await run(phase);
    expect(answerOf(output)).toEqual(ANSWERS[phase]);
    expect(progress.some((p) => /^Retrying /.test(p.message))).toBe(true);
    // Only the refusal check ran as a follow-up; no JSON repair of the partial turn.
    expect(followUps).toEqual([REFUSAL_FOLLOWUP_PROMPT]);
  });

  it("fails the batch when every attempt ends incomplete", async () => {
    scripts.push(
      progressThenFailure("upstream stream reset"),
      progressThenFailure("upstream stream reset"),
      progressThenFailure("upstream stream reset"),
    );
    await expect(run(phase)).rejects.toThrow(/did not complete after 3 attempt/);
    expect(scripts).toHaveLength(0);
  });

  it("stops with the abort reason instead of retrying", async () => {
    scripts.push([{ type: "throw", message: "The operation was aborted" }], completedTurn(phase));
    const reason = new Error("another batch ran out of quota");
    await expect(run(phase, AbortSignal.abort(reason))).rejects.toBe(reason);
    expect(scripts).toHaveLength(1);
  });

  it("treats a CLI exit before turn.completed as incomplete", async () => {
    const died = progressThenFailure(FLAGGED).slice(0, -1);
    died.push({ type: "throw", message: "Codex Exec exited with code 1" });
    scripts.push(died, completedTurn(phase));
    const { output } = await run(phase);
    expect(answerOf(output)).toHaveLength(2);
    expect(scripts).toHaveLength(0);
  });

  it("stops on a failed turn's quota error, not the exit error that follows it", async () => {
    scripts.push([
      { type: "turn.started" },
      { type: "turn.failed", error: { message: "insufficient_quota" } },
      { type: "throw", message: "Codex Exec exited with code 1" },
    ]);
    await expect(run(phase)).rejects.toMatchObject({
      name: "QuotaExhaustedError",
      source: "openai-quota",
    });
  });

  it("finds a quota error that only reached stderr, and removes the Codex home", async () => {
    scripts.push([
      { type: "turn.started" },
      { type: "stderr", message: "You've hit your usage limit" },
      { type: "turn.completed", usage: null },
    ]);
    await expect(run(phase)).rejects.toMatchObject({
      name: "QuotaExhaustedError",
      source: "openai-subscription",
    });
    expect(fs.existsSync(codexHomes.at(-1) ?? "")).toBe(false);
  });

  it("retries an empty turn, then fails with no result", async () => {
    const empty = () => [{ type: "turn.started" }, { type: "turn.completed", usage: null }];
    scripts.push(empty(), empty(), empty());
    await expect(run(phase)).rejects.toThrow(/no (revalidation )?result after 3 attempt/);
    expect(scripts).toHaveLength(0);
  });

  it("reports usage, cost, and the thread id of the completed turn", async () => {
    scripts.push(completedTurn(phase));
    const { output } = await run(phase);
    expect(output.meta).toMatchObject({
      numTurns: 1,
      agentSessionId: "thread-2",
      costUsd: (10 * 2.5 + 5 * 15) / 1_000_000,
      usage: { inputTokens: 10, outputTokens: 5, cacheReadInputTokens: 0 },
      refusal: { refused: false },
    });
  });

  it("keeps a completed turn's results when an earlier stream error mentioned the filter", async () => {
    const turn = completedTurn(phase);
    turn.splice(2, 0, { type: "error", message: FLAGGED });
    scripts.push(turn);
    const { output } = await run(phase);
    expect(answerOf(output)).toHaveLength(2);
  });
});

describe("codexIncompleteTurnReason", () => {
  it("is empty for a completed turn or a turn with no messages", () => {
    expect(
      codexIncompleteTurnReason({
        agentMessages: 2,
        turnCompleted: true,
        turnFailure: "",
        lastError: "",
      }),
    ).toBe("");
    expect(
      codexIncompleteTurnReason({
        agentMessages: 0,
        turnCompleted: false,
        turnFailure: "x",
        lastError: "",
      }),
    ).toBe("");
  });

  it("reports turn.failed even when turn.completed also arrived", () => {
    expect(
      codexIncompleteTurnReason({
        agentMessages: 1,
        turnCompleted: true,
        turnFailure: FLAGGED,
        lastError: FLAGGED,
      }),
    ).toBe(FLAGGED);
  });

  it("does not treat a recovered stream reconnect as a failure", () => {
    expect(
      codexIncompleteTurnReason({
        agentMessages: 1,
        turnCompleted: true,
        turnFailure: "",
        lastError: "Reconnecting... 1/5 (stream disconnected before completion)",
      }),
    ).toBe("");
  });
});
