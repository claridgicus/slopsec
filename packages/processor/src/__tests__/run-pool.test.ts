import { describe, expect, it } from "vitest";
import { RunPool } from "../run-pool.js";

/** Starts `count` jobs that each wait to be released. */
function jobs(pool: RunPool, owner: string, count: number, started: string[]) {
  const release: (() => void)[] = [];
  const done = Array.from({ length: count }, () =>
    pool.run(owner, async () => {
      started.push(owner);
      await new Promise<void>((resolve) => release.push(resolve));
    }),
  );
  return { release, done };
}

const tick = () => new Promise((resolve) => setImmediate(resolve));

describe("RunPool", () => {
  it("caps work across every owner and shares freed slots fairly", async () => {
    const pool = new RunPool({ concurrency: 2 });
    const started: string[] = [];
    const slop = jobs(pool, "slop", 4, started);
    const ci = jobs(pool, "ci-speed", 2, started);
    await tick();
    expect(started).toEqual(["slop", "slop"]);

    // "slop" still holds a slot, so the free one goes to the other goal.
    slop.release[0]();
    await tick();
    expect(started).toEqual(["slop", "slop", "ci-speed"]);

    let finished = false;
    const all = Promise.all([...slop.done, ...ci.done]).then(() => {
      finished = true;
    });
    while (!finished) {
      for (const release of [...slop.release, ...ci.release]) release();
      await tick();
    }
    await all;
    expect(started).toHaveLength(6);
  });

  it("frees the slot when work fails", async () => {
    const pool = new RunPool({ concurrency: 1 });
    await expect(pool.run("a", () => Promise.reject(new Error("no")))).rejects.toThrow("no");
    await expect(pool.run("b", async () => "ok")).resolves.toBe("ok");
  });

  it("stops at the combined cost", () => {
    const pool = new RunPool({ concurrency: 1, maxCostUsd: 1 });
    pool.addCost(0.6);
    expect(pool.signal.aborted).toBe(false);
    pool.addCost(0.6);
    expect(pool.signal.aborted).toBe(true);
    expect(pool.costLimitReached).toEqual({ limitUsd: 1, actualUsd: 1.2 });
  });

  it("stops every owner when the credential runs out, and keeps the first reason", () => {
    const pool = new RunPool({ concurrency: 1 });
    pool.stopForQuota({ source: "openai-quota", rawMessage: "first" });
    pool.stopForQuota({ source: "unknown", rawMessage: "second" });
    expect(pool.signal.aborted).toBe(true);
    expect(pool.quotaExhausted?.rawMessage).toBe("first");
  });

  it("runs one job at a time when the concurrency is not a number", () => {
    expect(new RunPool({ concurrency: Number.NaN }).concurrency).toBe(1);
  });
});
