import { getEventListeners } from "node:events";
import * as os from "node:os";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { FOCUSES } from "../prompt/focuses.js";

// Each query() call takes the next scripted message list.
const scripts: Array<Array<Record<string, unknown>>> = [];
const prompts: string[] = [];
const controllers: Array<AbortController | undefined> = [];

vi.mock("@anthropic-ai/claude-agent-sdk", () => ({
  query: ({ prompt, options }: { prompt: string; options: Record<string, any> }) => {
    prompts.push(prompt);
    controllers.push(options.abortController);
    const messages = scripts.shift() ?? [];
    return (async function* () {
      for (const m of messages) {
        if (m.type === "throw") throw new Error(String(m.message));
        yield m;
      }
    })();
  },
}));

vi.mock("../agents/shared.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../agents/shared.js")>();
  return { ...actual, backoff: async () => {} };
});

const { ClaudeAgentSdkPlugin, runClaudeSetupTask } = await import("../agents/claude-agent-sdk.js");
const { QuotaExhaustedError, REFUSAL_FOLLOWUP_PROMPT } = await import("../agents/shared.js");

const PHASES = ["investigate", "revalidate"] as const;
type Phase = (typeof PHASES)[number];

const ANSWERS: Record<Phase, string> = {
  investigate: '[{"filePath":"a.ts","findings":[]}]',
  revalidate: '[{"findingId":"F1","verdict":"true-positive","reasoning":"r"}]',
};

const batch = [
  {
    filePath: "a.ts",
    findings: [
      {
        findingId: "finding_1",
        severity: "HIGH",
        category: "c",
        title: "t",
        description: "d",
        lineNumbers: [1],
        recommendation: "r",
        confidence: "high",
      },
    ],
  } as any,
];

function answer(result: string, extra: Record<string, unknown> = {}) {
  return [
    { type: "system", subtype: "init", session_id: "session-1" },
    {
      type: "assistant",
      message: { content: [{ type: "tool_use", name: "Bash", input: { command: "ls" } }] },
    },
    {
      type: "result",
      subtype: "success",
      is_error: false,
      result,
      session_id: "session-1",
      num_turns: 1,
      duration_api_ms: 5,
      total_cost_usd: 0.25,
      usage: { input_tokens: 10, output_tokens: 4, cache_read_input_tokens: 3 },
      ...extra,
    },
  ];
}

const noRefusal = () => answer('{"refused": false}');

/** An API failure as the SDK reports it: a "success" result, then a throw. */
function apiError(text: string, status: number | null) {
  return [
    ...answer(text, { is_error: true, api_error_status: status }),
    { type: "throw", message: `Claude Code returned an error result: ${text}` },
  ];
}

async function run(phase: Phase, signal?: AbortSignal) {
  const agent = new ClaudeAgentSdkPlugin();
  const common = { batch, projectRoot: os.tmpdir(), projectInfo: "", config: {}, signal };
  const gen: AsyncGenerator<any, any> =
    phase === "investigate"
      ? agent.investigate({ ...common, focus: FOCUSES.slop, promptTemplate: "" })
      : agent.revalidate({ ...common, focus: FOCUSES.slop });
  const messages: string[] = [];
  for (;;) {
    const step = await gen.next();
    if (step.done) return { messages, output: step.value };
    messages.push(step.value.message);
  }
}

beforeEach(() => {
  scripts.length = 0;
  prompts.length = 0;
  controllers.length = 0;
});

describe.each(PHASES)("Claude %s", (phase) => {
  it("returns the answer with its usage and asks about refusals", async () => {
    scripts.push(answer(ANSWERS[phase]), noRefusal());
    const { output } = await run(phase);
    expect(output.results ?? output.verdicts).toHaveLength(1);
    expect(output.meta).toMatchObject({
      durationApiMs: 5,
      numTurns: 1,
      costUsd: 0.25,
      agentSessionId: "session-1",
      usage: {
        inputTokens: 10,
        outputTokens: 4,
        cacheReadInputTokens: 3,
        cacheCreationInputTokens: 0,
      },
      refusal: { refused: false },
    });
    expect(prompts.slice(1)).toEqual([REFUSAL_FOLLOWUP_PROMPT]);
  });

  it.each([
    ["API Error: Overloaded", 529],
    ["API Error: Server is temporarily limiting requests (not your usage limit)", 429],
  ])("retries an API error reported as a success: %s", async (text, status) => {
    scripts.push(apiError(text, status), answer(ANSWERS[phase]), noRefusal());
    const { messages, output } = await run(phase);
    expect(output.results ?? output.verdicts).toHaveLength(1);
    expect(messages.some((m) => m.startsWith("Retrying") && m.includes(text))).toBe(true);
    expect(messages.some((m) => /non-JSON/.test(m))).toBe(false);
  });

  it("retries when the agent is killed", async () => {
    scripts.push(
      [{ type: "throw", message: "Claude Code process exited with code 143" }],
      answer(ANSWERS[phase]),
      noRefusal(),
    );
    const { output } = await run(phase);
    expect(output.results ?? output.verdicts).toHaveLength(1);
  });

  it("doesn't retry a killed agent after an abort", async () => {
    const message = "Claude Code process exited with code 143";
    scripts.push([{ type: "throw", message }], answer(ANSWERS[phase]));
    await expect(run(phase, AbortSignal.abort())).rejects.toThrow(/after 1 attempt\(s\).*143/);
    expect(prompts).toHaveLength(1);
  });

  it("stops on a quota error reported as a success", async () => {
    scripts.push(apiError("Credit balance is too low", 400));
    await expect(run(phase)).rejects.toMatchObject({
      name: "QuotaExhaustedError",
      source: "anthropic-credits",
    });
    expect(prompts).toHaveLength(1);
  });

  it("stops on the SDK's billing_error tag", async () => {
    scripts.push([{ type: "assistant", error: "billing_error", message: { content: [] } }]);
    await expect(run(phase)).rejects.toBeInstanceOf(QuotaExhaustedError);
    expect(prompts).toHaveLength(1);
  });

  it("reports the SDK's own reason when a run fails", async () => {
    scripts.push([
      {
        type: "result",
        subtype: "error_max_turns",
        is_error: true,
        errors: ["Reached maximum number of turns (150)"],
      },
    ]);
    await expect(run(phase)).rejects.toThrow(/Reached maximum number of turns \(150\)/);
    expect(prompts).toHaveLength(1);
  });

  it("gives up after three transient failures", async () => {
    for (let n = 0; n < 3; n++) scripts.push(apiError("API Error: Overloaded", 529));
    await expect(run(phase)).rejects.toThrow(/after 3 attempt\(s\).*529/);
    expect(prompts).toHaveLength(3);
  });

  it("cancels the query when the run is aborted, then stops listening", async () => {
    const run1 = new AbortController();
    scripts.push(answer(ANSWERS[phase]), noRefusal());
    await run(phase, run1.signal);
    expect(controllers[0]?.signal.aborted).toBe(false);
    expect(getEventListeners(run1.signal, "abort")).toHaveLength(0);

    scripts.push(answer(ANSWERS[phase]), noRefusal());
    await run(phase, AbortSignal.abort());
    expect(controllers[2]?.signal.aborted).toBe(true);
  });

  it("asks for JSON again when the answer is prose", async () => {
    scripts.push(answer("All good."), answer(ANSWERS[phase]), noRefusal());
    const { output } = await run(phase);
    expect(output.results ?? output.verdicts).toHaveLength(1);
    expect(prompts[1]).toContain("previous response was not valid JSON");
  });

  it("does not take an API error for a repaired answer or a refusal", async () => {
    scripts.push(answer(ANSWERS[phase]), apiError("I cannot reach the API", 529));
    const { output } = await run(phase);
    expect(output.meta.refusal).toBeUndefined();
  });
});

describe("runClaudeSetupTask", () => {
  it("fails with the API error instead of returning it as the analysis", async () => {
    scripts.push(apiError("API Error: Overloaded", 529));
    await expect(
      runClaudeSetupTask({ prompt: "p", projectRoot: os.tmpdir(), config: {} }),
    ).rejects.toThrow("HTTP 529: API Error: Overloaded");
  });
});
