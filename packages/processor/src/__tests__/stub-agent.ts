import type { AgentPlugin, InvestigateParams, RevalidateParams } from "../agents/types.js";

/**
 * Test fixture: deterministic AgentPlugin that records calls and returns
 * canned data. Lets `process()` / `revalidate()` run end-to-end without
 * any AI provider.
 *
 * Customise per-batch behaviour by passing `investigateImpl` /
 * `revalidateImpl` callbacks; the defaults emit one HIGH finding per
 * file and a `true-positive` verdict per finding.
 */
interface StubAgentOptions {
  investigateImpl?: (
    params: InvestigateParams,
  ) => ReturnType<NonNullable<AgentPlugin["investigate"]>>;
  revalidateImpl?: (params: RevalidateParams) => ReturnType<NonNullable<AgentPlugin["revalidate"]>>;
}

interface StubAgentCallLog {
  investigateCalls: InvestigateParams[];
  revalidateCalls: RevalidateParams[];
}

export class StubAgent implements AgentPlugin {
  readonly type = "stub";
  readonly calls: StubAgentCallLog = { investigateCalls: [], revalidateCalls: [] };

  constructor(private readonly opts: StubAgentOptions = {}) {}

  async *investigate(params: InvestigateParams) {
    this.calls.investigateCalls.push(params);
    if (this.opts.investigateImpl) {
      return yield* this.opts.investigateImpl(params);
    }
    return {
      results: params.batch.map((rec) => ({
        filePath: rec.filePath,
        findings: [
          {
            severity: "HIGH" as const,
            category: "dead-code",
            title: `stub finding for ${rec.filePath}`,
            description: "stub investigation result",
            lineNumbers: [1],
            recommendation: "stub: fix it",
            confidence: "medium" as const,
          },
        ],
      })),
      meta: { durationMs: 1 },
    };
  }

  async *revalidate(params: RevalidateParams) {
    this.calls.revalidateCalls.push(params);
    if (this.opts.revalidateImpl) {
      return yield* this.opts.revalidateImpl(params);
    }
    return {
      verdicts: params.batch.flatMap((rec) =>
        rec.findings.map((f) => ({
          filePath: rec.filePath,
          title: f.title,
          verdict: "true-positive" as const,
          reasoning: "stub: confirmed",
        })),
      ),
      meta: { durationMs: 1 },
    };
  }
}
