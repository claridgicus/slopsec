import { describe, expect, it } from "vitest";
import {
  formatSetupErrorHuman,
  SetupProtocolError,
  setSetupDocumentationWorkspace,
  setupErrorExitCode,
  setupErrorPayload,
} from "../setup/protocol.js";

describe("headless setup protocol", () => {
  it("serializes actionable needs-input errors", () => {
    const error = new SetupProtocolError({
      code: "LOGIN_REQUIRED",
      message: "Log in first.",
      missingInputs: ["login"],
      actions: [{ id: "login", description: "Log in.", commands: ["claude login"] }],
    });

    expect(setupErrorExitCode(error)).toBe(2);
    expect(setupErrorPayload(error)).toMatchObject({
      type: "needs_input",
      code: "LOGIN_REQUIRED",
    });
    expect(formatSetupErrorHuman(error)).toContain("claude login");
  });

  it("uses a distinct exit code for resumable limits", () => {
    expect(
      setupErrorExitCode(
        new SetupProtocolError({ code: "COST_LIMIT_REACHED", message: "Stopped", kind: "limit" }),
      ),
    ).toBe(3);
  });

  it("points agents at documentation installed in the isolated workspace", () => {
    setSetupDocumentationWorkspace("/tmp/example/.slopsec");
    const error = new SetupProtocolError({ code: "SETUP_STOPPED", message: "Stopped" });
    const payload = setupErrorPayload(error);

    expect(payload.documentation).toMatchObject({
      skill: "/tmp/example/.slopsec/node_modules/slopsec/SKILL.md",
      gettingStarted: "/tmp/example/.slopsec/node_modules/slopsec/dist/docs/getting-started.md",
    });
    expect(formatSetupErrorHuman(error)).toContain(
      "cat '/tmp/example/.slopsec/node_modules/slopsec/SKILL.md'",
    );
  });
});
