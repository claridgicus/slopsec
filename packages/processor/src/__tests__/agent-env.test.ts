import { describe, expect, it } from "vitest";
import { buildClaudeEnv } from "../agents/claude-agent-sdk.js";
import { buildCodexEnv, buildProviderConfig } from "../agents/codex-sdk.js";

describe("buildProviderConfig", () => {
  it("accepts a base URL with or without /v1", () => {
    for (const url of ["http://127.0.0.1:8317", "http://127.0.0.1:8317/v1/"]) {
      expect(buildProviderConfig(url).base_url).toBe("http://127.0.0.1:8317/v1");
    }
    expect(buildProviderConfig(undefined).base_url).toBeUndefined();
  });
});

describe("agent subprocess environment", () => {
  const BASE = [
    ..."PATH HOME USER LOGNAME SHELL TERM TZ LANG LANGUAGE LC_ALL LC_PAPER".split(" "),
    ..."TMPDIR TMP TEMP PWD NODE_PATH NODE_OPTIONS NPM_CONFIG_USERCONFIG".split(" "),
    "DEBUG_CLAUDE_AGENT_SDK",
  ];
  const CLAUDE = ["CLAUDE_CODE_ENTRYPOINT", "CLAUDE_CODE_DEBUG_LOGS_DIR"];
  const CODEX = "RUST_LOG RUST_BACKTRACE CODEX_HOME CODEX_REAL_BIN CODEX_STDERR_LOG".split(" ");
  const SECRETS = ["GITHUB_TOKEN", "AWS_SECRET_ACCESS_KEY", "NPM_TOKEN", "OPENAI_API_KEY"];

  it("passes each backend exactly its allowlisted variables", () => {
    const original = process.env;
    process.env = Object.fromEntries(
      [...BASE, ...CLAUDE, ...CODEX, ...SECRETS].map((key) => [key, "x"]),
    );
    try {
      expect(Object.keys(buildClaudeEnv()).sort()).toEqual([...BASE, ...CLAUDE].sort());
      expect(Object.keys(buildCodexEnv({ EXTRA: "1" })).sort()).toEqual(
        [...BASE, ...CODEX, "EXTRA"].sort(),
      );
    } finally {
      process.env = original;
    }
  });
});
