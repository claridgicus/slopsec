import fs from "node:fs";
import path from "node:path";
import { createInterface } from "node:readline/promises";
import { projectConfigPath } from "@slopsec/core";
import { listFocuses } from "@slopsec/processor";
import { filesForFocus, focusNames, resolveFocus } from "../focus.js";
import { BOLD, DIM, RESET, YELLOW } from "../formatters.js";

/** Above this, one run is long and costly enough to ask how much to review. */
const ASK_ABOVE_FILES = 100;

export const EMPTY_FOCUS_HINT: Record<string, string> = {
  backlog: "Export the issues and pull requests to .backlog/ first; see docs/focuses.md.",
};

/** Turn "1,3", "slop ci-speed", or "all" into a `--focus` value. */
export function parseFocusAnswer(answer: string, names: string[]): string {
  const picked = answer.split(/[\s,]+/).filter(Boolean);
  if (picked.includes("all")) return "all";
  const chosen = picked.map((item) =>
    /^\d+$/.test(item) ? names[Number(item) - 1] : names.find((name) => name === item),
  );
  if (chosen.length === 0 || chosen.includes(undefined)) {
    throw new Error(`Choose goals from 1 to ${names.length}, type their names, or type all`);
  }
  return [...new Set(chosen)].join(",");
}

/** Ask what this run should pursue. `current` is the choice from last time. */
export async function promptForFocus(options: {
  projectId: string;
  projectRoot: string;
  workspaceDir: string;
  current?: string;
  limit?: number;
}): Promise<{ focus: string; limit?: number }> {
  const choices = Object.entries(listFocuses());
  const names = choices.map(([name]) => name);
  const width = Math.max(...names.map((name) => name.length));
  console.log("\nWhat should slopsec look for?");
  for (const [index, [name, { summary }]] of choices.entries()) {
    console.log(
      `  ${String(index + 1).padStart(2)}. ${BOLD}${name.padEnd(width)}${RESET}  ${summary}`,
    );
  }
  console.log(`${DIM}Goals you pick together run at the same time.${RESET}`);
  const prompt = createInterface({ input: process.stdin, output: process.stdout });
  try {
    const hint = options.current ? ` [${options.current}]` : "";
    const answer = await prompt.question(`\nGoals, such as 1 or 1,3 or all${hint}: `);
    const focus = parseFocusAnswer(answer.trim() || (options.current ?? ""), names);

    const counts: { name: string; files: number }[] = [];
    for (const name of focusNames(focus)) {
      counts.push({ name, files: await countFiles(name, options) });
    }
    const covered = counts.filter(({ files }) => files > 0);
    for (const { name } of counts.filter(({ files }) => files === 0)) {
      const message = `No files match "${name}". ${EMPTY_FOCUS_HINT[name] ?? ""}`.trim();
      if (covered.length === 0) throw new Error(message);
      console.log(`${YELLOW}Skipping:${RESET} ${message}`);
    }
    const total = covered.reduce((sum, { files }) => sum + files, 0);
    if (options.limit || total <= ASK_ABOVE_FILES) return { focus, limit: options.limit };
    console.log("\nFiles to review. Each one is read by the model, once for each goal:");
    for (const { name, files } of covered) {
      console.log(`  ${BOLD}${name.padEnd(width)}${RESET}  ${files}`);
    }
    const amount = (
      await prompt.question(
        `How many to review now${covered.length > 1 ? " for each goal" : ""}? Re-run to continue with the rest [all]: `,
      )
    ).trim();
    if (!amount || amount === "all") return { focus };
    if (!/^[1-9]\d*$/.test(amount)) throw new Error("Enter a number of files, or all");
    return { focus, limit: Number(amount) };
  } finally {
    prompt.close();
  }
}

/** Data paths, and so the project's ignorePaths, resolve against the workspace. */
async function countFiles(
  focus: string,
  options: { projectId: string; projectRoot: string; workspaceDir: string },
): Promise<number> {
  const originalCwd = process.cwd();
  process.chdir(path.resolve(options.workspaceDir));
  try {
    const { projectId: own } = resolveFocus(options.projectId, focus);
    // Before a focus first runs, its config is still the base project's.
    const projectId = fs.existsSync(projectConfigPath(own)) ? own : options.projectId;
    return (await filesForFocus(focus, projectId, options.projectRoot)).length;
  } finally {
    process.chdir(originalCwd);
  }
}
