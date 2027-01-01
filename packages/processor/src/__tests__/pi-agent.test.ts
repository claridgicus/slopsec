import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FOCUSES } from "../prompt/focuses.js";

interface Turn {
  events?: Array<Record<string, unknown>>;
  text?: string;
}

// Each session.prompt() call takes the next scripted turn.
const scripts: Turn[] = [];
const prompts: string[] = [];
const sessions: FakeSession[] = [];

class FakeSession {
  aborted = 0;
  disposed = 0;
  private text = "";
  private listeners = new Set<(event: any) => void>();

  subscribe(listener: (event: any) => void) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
  async prompt(prompt: string) {
    prompts.push(prompt);
    const turn = scripts.shift() ?? {};
    for (const event of turn.events ?? []) for (const l of this.listeners) l(event);
    this.text = turn.text ?? "";
  }
  async abort() {
    this.aborted++;
  }
  dispose() {
    this.disposed++;
  }
  getLastAssistantText() {
    return this.text;
  }
  getSessionStats() {
    return {
      assistantMessages: 2,
      cost: 0.5,
      sessionId: "session-1",
      tokens: { input: 10, output: 4, cacheRead: 3, cacheWrite: 1 },
    };
  }
  getActiveToolNames() {
    return ["read"];
  }
  setActiveToolsByName() {}
}

vi.mock("@earendil-works/pi-coding-agent", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@earendil-works/pi-coding-agent")>()),
  createAgentSession: async () => {
    const session = new FakeSession();
    sessions.push(session);
    return { session };
  },
}));

vi.mock("../agents/shared.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../agents/shared.js")>();
  return { ...actual, backoff: async () => {} };
});

const { PiAgentPlugin } = await import("../agents/pi-sdk.js");
const { REFUSAL_FOLLOWUP_PROMPT } = await import("../agents/shared.js");

const PHASES = ["investigate", "revalidate"] as const;
type Phase = (typeof PHASES)[number];

const ANSWERS: Record<Phase, string> = {
  investigate: '[{"filePath":"a.ts","findings":[]}]',
  revalidate: '[{"findingId":"F1","verdict":"true-positive","reasoning":"r"}]',
};
const NO_REFUSAL: Turn = { text: '{"refused": false}' };

function failedTurn(errorMessage: string): Turn {
  return {
    events: [
      { type: "message_end", message: { role: "assistant", stopReason: "error", errorMessage } },
    ],
  };
}

function start(phase: Phase, config: Record<string, unknown> = {}): AsyncGenerator<any, any> {
  const agent = new PiAgentPlugin();
  const params = {
    batch: [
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
    ],
    projectRoot: os.tmpdir(),
    projectInfo: "",
    config: {
      model: "test-model",
      aiProvider: "acme",
      aiBaseUrl: "https://acme.example/v1",
      aiApiKeyEnv: "ACME_MODEL_KEY",
      ...config,
    },
    focus: FOCUSES.slop,
  };
  return phase === "investigate"
    ? agent.investigate({ ...params, promptTemplate: "" })
    : agent.revalidate(params);
}

async function run(phase: Phase, config?: Record<string, unknown>) {
  const gen = start(phase, config);
  const messages: string[] = [];
  for (;;) {
    const step = await gen.next();
    if (step.done) return { messages, output: step.value };
    messages.push(step.value.message);
  }
}

describe.each(PHASES)("Pi %s", (phase) => {
  let agentDir: string;

  beforeEach(() => {
    scripts.length = 0;
    prompts.length = 0;
    sessions.length = 0;
    agentDir = fs.mkdtempSync(path.join(os.tmpdir(), "slopsec-pi-agent-"));
    vi.stubEnv("PI_CODING_AGENT_DIR", agentDir);
    vi.stubEnv("ACME_MODEL_KEY", "test");
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    fs.rmSync(agentDir, { recursive: true, force: true });
  });

  it("returns the answer with its usage and disposes of the session", async () => {
    scripts.push({ text: ANSWERS[phase] }, NO_REFUSAL);
    const { output } = await run(phase);
    expect(output.results ?? output.verdicts).toHaveLength(1);
    expect(output.meta).toMatchObject({
      numTurns: 2,
      costUsd: 0.5,
      agentSessionId: "session-1",
      usage: {
        inputTokens: 10,
        outputTokens: 4,
        cacheReadInputTokens: 3,
        cacheCreationInputTokens: 1,
      },
      refusal: { refused: false },
    });
    expect(prompts.slice(1)).toEqual([REFUSAL_FOLLOWUP_PROMPT]);
    expect(sessions.map((s) => s.disposed)).toEqual([1]);
  });

  it("stops at the turn limit without retrying", async () => {
    // One run of the agent loop starts once, then emits a turn per model call.
    // 500 also looks like an HTTP status, which must not trigger a retry.
    const turns = Array.from({ length: 501 }, () => ({ type: "turn_start" }));
    scripts.push({ events: [{ type: "agent_start" }, ...turns], text: "partial" });
    await expect(run(phase, { maxTurns: 500 })).rejects.toThrow(/exceeded max turns \(500\)/);
    expect(sessions.map((s) => s.aborted)).toEqual([1]);
    expect(sessions.map((s) => s.disposed)).toEqual([1]);
  });

  it("allows exactly the turn limit", async () => {
    const events = [{ type: "agent_start" }, { type: "turn_start" }, { type: "turn_start" }];
    scripts.push({ events, text: ANSWERS[phase] }, NO_REFUSAL);
    const { messages } = await run(phase, { maxTurns: 2 });
    expect(messages.at(-1)).toContain("2 turns");
  });

  it("retries a transient failure on a new session", async () => {
    scripts.push(failedTurn("529 overloaded"), { text: ANSWERS[phase] }, NO_REFUSAL);
    const { messages } = await run(phase);
    expect(messages.some((m) => /^Retrying Pi .*529 overloaded/.test(m))).toBe(true);
    expect(sessions.map((s) => s.disposed)).toEqual([1, 1]);
  });

  it("disposes of the session when quota runs out", async () => {
    scripts.push(failedTurn("insufficient_quota"));
    await expect(run(phase)).rejects.toMatchObject({ name: "QuotaExhaustedError" });
    expect(sessions.map((s) => s.disposed)).toEqual([1]);
  });

  it("disposes of the session when the caller stops reading", async () => {
    scripts.push({ events: [{ type: "turn_start" }], text: ANSWERS[phase] });
    const gen = start(phase);
    await gen.next(); // started
    await gen.next(); // turn 1
    await gen.return(undefined);
    expect(sessions.map((s) => s.disposed)).toEqual([1]);
  });

  it("asks for JSON again when the answer is prose", async () => {
    scripts.push({ text: "All good." }, { text: ANSWERS[phase] }, NO_REFUSAL);
    const { output } = await run(phase);
    expect(output.results ?? output.verdicts).toHaveLength(1);
    expect(prompts[1]).toContain("previous response was not valid JSON");
  });

  it("fails and disposes of the session when the repaired answer is prose too", async () => {
    scripts.push({ text: "All good." }, { text: "Still good." });
    await expect(run(phase)).rejects.toThrow(/JSON repair follow-up also failed/);
    expect(sessions.map((s) => s.disposed)).toEqual([1]);
  });
});
