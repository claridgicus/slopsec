import { expect, it } from "vitest";
import { buildConfig } from "../commands/sandbox-process.js";

it("reads passthrough flags written as --flag=value", () => {
  const args = ["--limit=50", "--agent=claude", "--filter=src/", "--min-severity=high", "--force"];
  expect(buildConfig("revalidate", "app", { args })).toMatchObject({
    limit: 50,
    agentType: "claude-agent-sdk",
    filter: "src/",
    minSeverity: "HIGH",
    force: true,
    extraArgs: args,
  });
});
