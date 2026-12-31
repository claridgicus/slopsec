import { EventEmitter } from "node:events";
import { stripVTControlCharacters } from "node:util";
import { render, renderToString } from "ink";
import { createElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Dashboard, prepareTerminalInput, type TuiSnapshot } from "../setup/tui.js";

afterEach(() => vi.useRealTimers());

describe("setup TUI", () => {
  it("refs and resumes stdin before handing the terminal to readline", () => {
    const input = {
      setRawMode: vi.fn(),
      ref: vi.fn(),
      resume: vi.fn(),
    };

    prepareTerminalInput(input);

    expect(input.setRawMode).toHaveBeenCalledWith(false);
    expect(input.ref).toHaveBeenCalledOnce();
    expect(input.resume).toHaveBeenCalledOnce();
  });

  it("renders phase state, current metrics, and sanitized log lines", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-08-03T12:02:14Z"));
    const snapshot: TuiSnapshot = {
      projectId: "vercel-sql",
      focuses: ["slop", "ci-speed", "backlog"],
      startedAt: new Date("2026-08-03T12:00:00Z").getTime(),
      phases: {
        install: { status: "complete", durationMs: 7_000 },
        queue: { status: "running" },
      },
      activePhase: "queue",
      activeMessage: "Queueing",
      metrics: { slop: "22 files, 4 to review" },
      logs: [{ id: 1, level: "info", message: "queued src/a.ts" }],
      logOffset: 0,
      verbose: false,
    };

    const output = renderToString(
      createElement(Dashboard, {
        snapshot,
        onScroll: () => undefined,
        onFollow: () => undefined,
        onVerbose: () => undefined,
      }),
      { columns: 100 },
    );

    expect(output).toContain("slopsec 3 goals · vercel-sql");
    expect(output).toContain("✓ Install");
    expect(output).toContain("● Queue files");
    expect(output).toContain("slop: 22 files, 4 to review");
    expect(output).toContain("queued src/a.ts");
  });

  it("fills the terminal height and keeps the log viewport full when scrolled", () => {
    const snapshot: TuiSnapshot = {
      projectId: "tall-terminal",
      focuses: ["slop"],
      startedAt: Date.now(),
      phases: { process: { status: "running" } },
      activePhase: "process",
      activeMessage: "Reviewing files",
      metrics: {},
      // Debug lines are hidden, so they must not count when scrolling.
      logs: Array.from({ length: 80 }, (_, index) => ({
        id: index + 1,
        level: index < 40 ? ("debug" as const) : ("info" as const),
        message: index < 40 ? "hidden" : `log ${index - 39}.`,
      })),
      logOffset: 0,
      verbose: false,
    };
    const draw = (logOffset: number) =>
      renderToString(
        createElement(Dashboard, {
          snapshot: { ...snapshot, logOffset },
          onScroll: () => undefined,
          onFollow: () => undefined,
          onVerbose: () => undefined,
          terminalSize: { columns: 100, rows: 32 },
        }),
        { columns: 100 },
      );

    const output = draw(0);

    expect(output.split("\n")).toHaveLength(32);
    expect(output).not.toContain("log 20.");
    expect(output).toContain("log 21.");
    expect(output).toContain("log 40.");

    const top = draw(80);
    expect(top).toContain("log 1.");
    expect(top).toContain("log 20.");
    expect(top).not.toContain("log 21.");
  });

  it("replaces the live panels with results and next steps when the run finishes", () => {
    const output = renderResults(0);

    expect(output.split("\n")).toHaveLength(28);
    expect(output).toContain("✓ Done in 2m 14s");
    expect(output).toContain("48 potential findings in 75 files");
    expect(output).toContain("HIGH 35  MED 13");
    expect(output).not.toContain("LOW");
    expect(output).toContain("slop: 40");
    expect(output).toContain("ci-speed: 8");
    expect(output).toContain("gpt-5.6-sol · xhigh · $41.27");
    expect(output).toContain("❯ Revalidate the findings (recommended)");
    expect(output).toContain("  Fix them with your coding agent");
    expect(output).toContain("  Exit");
    expect(output).toContain("Findings come from one pass");
    expect(output).toContain("↑/↓ select · Enter confirm · q exit");
    expect(output).not.toContain("Logs");
    expect(output).not.toContain("Ctrl-C cancel safely");
  });

  it("explains the selected next step", () => {
    const output = renderResults(1);

    expect(output).toContain("❯ Fix them with your coding agent");
    expect(output).toContain("Prints a prompt to paste into");
    expect(output).not.toContain("come from one pass");
  });

  it("reports how far the visible logs can scroll", async () => {
    const stdin = new FakeStdin();
    const onScroll = vi.fn();
    const instance = render(
      createElement(Dashboard, {
        snapshot: {
          ...resultsSnapshot(0),
          results: undefined,
          // 28 rows leave space for 17 of these.
          logs: Array.from({ length: 18 }, (_, id) => ({
            id,
            level: "info" as const,
            message: "log",
          })),
          logOffset: 1,
        },
        onScroll,
        onFollow: () => undefined,
        onVerbose: () => undefined,
        terminalSize: { columns: 100, rows: 28 },
      }),
      {
        stdin: stdin as unknown as NodeJS.ReadStream,
        stdout: new FakeStdout() as unknown as NodeJS.WriteStream,
        exitOnCtrlC: false,
        patchConsole: false,
      },
    );

    try {
      stdin.press("\u001B[A");
      await vi.waitFor(() => expect(onScroll).toHaveBeenLastCalledWith(1, 1));
      stdin.press("\u001B[B");
      await vi.waitFor(() => expect(onScroll).toHaveBeenLastCalledWith(-1, 1));
    } finally {
      instance.unmount();
    }
  });

  it("selects and confirms a next step from the keyboard without cancelling the run", async () => {
    const stdin = new FakeStdin();
    const onCancel = vi.fn();
    const onScroll = vi.fn();
    const onSelect = vi.fn();
    const onChoose = vi.fn();
    const instance = render(
      createElement(Dashboard, {
        snapshot: resultsSnapshot(1),
        onCancel,
        onScroll,
        onFollow: () => undefined,
        onVerbose: () => undefined,
        onSelect,
        onChoose,
        terminalSize: { columns: 100, rows: 28 },
      }),
      {
        stdin: stdin as unknown as NodeJS.ReadStream,
        stdout: new FakeStdout() as unknown as NodeJS.WriteStream,
        exitOnCtrlC: false,
        patchConsole: false,
      },
    );

    try {
      stdin.press("\u001B[A");
      await vi.waitFor(() => expect(onSelect).toHaveBeenLastCalledWith(-1));
      stdin.press("\u001B[B");
      await vi.waitFor(() => expect(onSelect).toHaveBeenLastCalledWith(1));
      stdin.press("\r");
      await vi.waitFor(() => expect(onChoose).toHaveBeenLastCalledWith("fix"));
      for (const key of ["q", "\u0003", "\u001B"]) {
        onChoose.mockClear();
        stdin.press(key);
        await vi.waitFor(() => expect(onChoose).toHaveBeenCalledWith("exit"));
      }
      expect(onScroll).not.toHaveBeenCalled();
      expect(onCancel).not.toHaveBeenCalled();
    } finally {
      instance.unmount();
    }
  });
});

function resultsSnapshot(selected: number): TuiSnapshot {
  const startedAt = new Date("2026-08-03T12:00:00Z").getTime();
  return {
    projectId: "app",
    focuses: ["slop", "ci-speed"],
    startedAt,
    phases: { process: { status: "complete", durationMs: 120_000 } },
    metrics: {},
    logs: [{ id: 1, level: "info", message: "Review completed (2m 0s)" }],
    logOffset: 0,
    verbose: false,
    results: {
      summary: {
        findingCount: 48,
        analysisCount: 75,
        findingsBySeverity: { HIGH: 35, MEDIUM: 13 },
        costUsd: 41.27,
      },
      goals: [
        ["slop", 40],
        ["ci-speed", 8],
      ].map(([name, findingCount]) => ({
        name: String(name),
        projectId: `app--${name}`,
        remainingFiles: 0,
        process: {
          findingCount: Number(findingCount),
          analysisCount: 1,
          findingsBySeverity: {},
          costUsd: 0,
        },
      })),
      agent: { type: "codex", model: "gpt-5.6-sol", thinkingLevel: "xhigh" },
      finishedAt: startedAt + 134_000,
      selected,
    },
  };
}

function renderResults(selected: number): string {
  return stripVTControlCharacters(
    renderToString(
      createElement(Dashboard, {
        snapshot: resultsSnapshot(selected),
        onScroll: () => undefined,
        onFollow: () => undefined,
        onVerbose: () => undefined,
        terminalSize: { columns: 100, rows: 28 },
      }),
      { columns: 100 },
    ),
  );
}

class FakeStdin extends EventEmitter {
  isTTY = true;
  private data: string | null = null;
  setEncoding() {}
  setRawMode() {}
  resume() {}
  pause() {}
  ref() {}
  unref() {}
  read() {
    const data = this.data;
    this.data = null;
    return data;
  }
  press(data: string) {
    this.data = data;
    this.emit("readable");
  }
}

class FakeStdout extends EventEmitter {
  columns = 100;
  rows = 28;
  write() {
    return true;
  }
}
