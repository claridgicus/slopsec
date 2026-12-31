import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildClaudeEnv } from "../agents/claude-agent-sdk.js";
import { buildCodexEnv, buildGatewayProviderConfig } from "../agents/codex-sdk.js";

// App Attribution wiring per backend: gateway-bound requests carry
// http-referer + x-title; direct-provider requests carry nothing.
// (The version-stamped title itself is covered in shared.test.ts.)

const KEYS = [
  "ANTHROPIC_API_KEY",
  "ANTHROPIC_AUTH_TOKEN",
  "ANTHROPIC_BASE_URL",
  "ANTHROPIC_CUSTOM_HEADERS",
  "CLAUDE_CODE_OAUTH_TOKEN",
] as const;
const saved: Record<string, string | undefined> = {};

beforeEach(() => {
  for (const k of KEYS) saved[k] = process.env[k];
  for (const k of KEYS) delete process.env[k];
});
afterEach(() => {
  for (const k of KEYS) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
});

describe("buildClaudeEnv attribution", () => {
  it("sets ANTHROPIC_CUSTOM_HEADERS when the base URL is the gateway", () => {
    process.env.ANTHROPIC_BASE_URL = "https://ai-gateway.vercel.sh";
    process.env.ANTHROPIC_AUTH_TOKEN = "vck_x";
    const env = buildClaudeEnv();
    expect(env.ANTHROPIC_CUSTOM_HEADERS).toContain(
      "http-referer: https://github.com/claridgicus/slopsec",
    );
    expect(env.ANTHROPIC_CUSTOM_HEADERS).toMatch(/x-title: slopsec/);
  });

  it("omits ANTHROPIC_CUSTOM_HEADERS for direct-Anthropic runs", () => {
    process.env.ANTHROPIC_BASE_URL = "https://api.anthropic.com";
    process.env.ANTHROPIC_API_KEY = "sk-ant-x";
    expect(buildClaudeEnv().ANTHROPIC_CUSTOM_HEADERS).toBeUndefined();
  });

  it("omits ANTHROPIC_CUSTOM_HEADERS when no base URL is set (subscription mode)", () => {
    expect(buildClaudeEnv().ANTHROPIC_CUSTOM_HEADERS).toBeUndefined();
  });

  it("appends to a user-supplied ANTHROPIC_CUSTOM_HEADERS instead of clobbering", () => {
    process.env.ANTHROPIC_BASE_URL = "https://ai-gateway.vercel.sh";
    process.env.ANTHROPIC_CUSTOM_HEADERS = "x-custom: keep-me";
    const value = buildClaudeEnv().ANTHROPIC_CUSTOM_HEADERS ?? "";
    expect(value).toContain("x-custom: keep-me");
    expect(value).toContain("http-referer: https://github.com/claridgicus/slopsec");
    expect(value.indexOf("x-custom")).toBe(0);
  });

  it("lets a user-set attribution header win over ours", () => {
    process.env.ANTHROPIC_BASE_URL = "https://ai-gateway.vercel.sh";
    process.env.ANTHROPIC_CUSTOM_HEADERS = "X-Title: my-own-app";
    const value = buildClaudeEnv().ANTHROPIC_CUSTOM_HEADERS ?? "";
    expect(value).toContain("X-Title: my-own-app");
    // Our x-title must not be added alongside the user's (name match is
    // case-insensitive); http-referer is still ours to add.
    expect(value.match(/x-title/gi)).toHaveLength(1);
    expect(value).toContain("http-referer: https://github.com/claridgicus/slopsec");
  });
});

describe("buildGatewayProviderConfig attribution", () => {
  it("adds http_headers for the gateway base URL (either form)", () => {
    for (const url of ["https://ai-gateway.vercel.sh", "https://ai-gateway.vercel.sh/v1"]) {
      const config = buildGatewayProviderConfig(url);
      expect(config.base_url).toBe("https://ai-gateway.vercel.sh/v1");
      expect(config.http_headers).toMatchObject({
        "http-referer": "https://github.com/claridgicus/slopsec",
      });
    }
  });

  it("omits http_headers for direct-provider base URLs", () => {
    const config = buildGatewayProviderConfig("https://api.openai.com/v1");
    expect(config.http_headers).toBeUndefined();
  });

  it("omits http_headers when no base URL is configured", () => {
    expect(buildGatewayProviderConfig(undefined).http_headers).toBeUndefined();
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
