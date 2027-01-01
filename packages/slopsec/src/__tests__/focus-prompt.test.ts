import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const answers: string[] = [];
const output: string[] = [];

vi.mock("node:readline/promises", () => ({
  createInterface: () => ({
    question: async () => {
      output.push("<answer>");
      return answers.shift() ?? "";
    },
    close: () => {},
  }),
}));
vi.mock("../focus.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../focus.js")>()),
  filesForFocus: async ({ focus }: { focus: string }) => {
    output.push(`<listing ${focus}>`);
    return Array.from({ length: 80 }, (_, i) => `${i}.ts`);
  },
}));

const { promptForModelRoute } = await import("../auth/model-route-prompt.js");
const { confirmStart, promptForFocus } = await import("../setup/focus-prompt.js");

let dir: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "slopsec-focus-prompt-"));
  answers.length = 0;
  output.length = 0;
  vi.spyOn(console, "log").mockImplementation((line = "") => void output.push(String(line)));
  vi.spyOn(process.stdout, "write").mockImplementation((text) => {
    output.push(String(text));
    return true;
  });
});
afterEach(() => {
  vi.restoreAllMocks();
  fs.rmSync(dir, { recursive: true, force: true });
});

const stdoutIsTTY = process.stdout.isTTY;
beforeEach(() => {
  process.stdout.isTTY = true;
});
afterEach(() => {
  process.stdout.isTTY = stdoutIsTTY;
});

const ask = () => promptForFocus({ projectId: "app", projectRoot: dir, workspaceDir: dir });
const position = (text: string) => output.findIndex((line) => line.includes(text));

it("confirms the goals and names each one before listing its files", async () => {
  answers.push("slop,ci-speed", "20");
  await expect(ask()).resolves.toMatchObject({ focus: "slop,ci-speed", limit: 20 });
  const steps = [
    "<answer>",
    "slop, ci-speed",
    "Finding files for slop (1 of 2)",
    "<listing slop>",
    "Finding files for ci-speed (2 of 2)",
    "<listing ci-speed>",
    "Files to review",
    "Reviewing up to 20 files for each goal",
  ].map(position);
  expect(steps).not.toContain(-1);
  expect(steps).toEqual([...steps].sort((a, b) => a - b));
});

it("says how many files it found when it has nothing else to ask", async () => {
  answers.push("slop");
  await expect(ask()).resolves.toMatchObject({ focus: "slop", limit: undefined });
  expect(position("Found 80 files")).toBeGreaterThan(position("<listing slop>"));
});

it.each([
  [["n"], false],
  [[""], true],
  [["what", "yes"], true],
])("reads %j as an answer to starting the review", async (typed, expected) => {
  answers.push(...typed);
  await expect(confirmStart()).resolves.toBe(expected);
});

it("asks again after an empty or wrong answer", async () => {
  answers.push("", "sloop", "slop,ci-speed", "lots", "20");
  await expect(ask()).resolves.toMatchObject({ focus: "slop,ci-speed", limit: 20 });
  expect(output.filter((line) => line.includes("Choose goals from 1 to"))).toHaveLength(2);
  expect(output.filter((line) => line.includes("Enter a number of files"))).toHaveLength(1);
});

it("asks for the key's variable again without printing what was typed", async () => {
  answers.push("9", "2", "sk-not-a-name", "MY_KEY");
  await expect(promptForModelRoute()).resolves.toMatchObject({
    route: { provider: "openai", apiKeyEnv: "MY_KEY" },
  });
  expect(output.join("\n")).not.toContain("sk-not-a-name");
});
