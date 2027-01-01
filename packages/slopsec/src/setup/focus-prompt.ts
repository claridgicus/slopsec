import fs from "node:fs";
import path from "node:path";
import { createInterface } from "node:readline/promises";
import { listFocuses } from "@slopsec/processor";
import { askUntilValid } from "../ask.js";
import { filesForFocus, focusNames, resolveFocus } from "../focus.js";
import { BOLD, DIM, GREEN, RESET, YELLOW } from "../formatters.js";

/** Above this, one run is long and costly enough to ask how much to review. */
const ASK_ABOVE_FILES = 100;

const CLEAR_LINE = "\r\x1b[2K";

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
}): Promise<{ focus: string; limit?: number; files: Map<string, string[]> }> {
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
    const focus = await askUntilValid(
      prompt,
      `\nGoals, such as 1 or 1,3 or all${hint}: `,
      (answer) => parseFocusAnswer(answer || (options.current ?? ""), names),
    );

    const goals = focusNames(focus);
    console.log(`${GREEN}✓${RESET} Goals: ${BOLD}${goals.join(", ")}${RESET}`);
    const found = await listGoalFiles(goals, options);
    const counts = [...found].map(([name, paths]) => ({ name, files: paths.length }));
    const covered = counts.filter(({ files }) => files > 0);
    for (const { name } of counts.filter(({ files }) => files === 0)) {
      const message = `No files match "${name}". ${EMPTY_FOCUS_HINT[name] ?? ""}`.trim();
      if (covered.length === 0) throw new Error(message);
      console.log(`${YELLOW}Skipping:${RESET} ${message}`);
    }
    const total = covered.reduce((sum, { files }) => sum + files, 0);
    if (options.limit || total <= ASK_ABOVE_FILES) {
      console.log(`${GREEN}✓${RESET} Found ${total} ${total === 1 ? "file" : "files"}`);
      return { focus, limit: options.limit, files: found };
    }
    console.log("\nFiles to review. Each one is read by the model, once for each goal:");
    for (const { name, files } of covered) {
      console.log(`  ${BOLD}${name.padEnd(width)}${RESET}  ${files}`);
    }
    const amount = await askUntilValid(
      prompt,
      `How many to review now${covered.length > 1 ? " for each goal" : ""}? Re-run to continue with the rest [all]: `,
      (answer) => {
        if (!answer || answer === "all") return "all";
        if (!/^[1-9]\d*$/.test(answer)) throw new Error("Enter a number of files, or all");
        return answer;
      },
    );
    if (amount === "all") {
      console.log(`${GREEN}✓${RESET} Reviewing all files`);
      return { focus, files: found };
    }
    console.log(
      `${GREEN}✓${RESET} Reviewing up to ${amount} ${amount === "1" ? "file" : "files"}${covered.length > 1 ? " for each goal" : ""}`,
    );
    return { focus, limit: Number(amount), files: found };
  } finally {
    prompt.close();
  }
}

/** List the files each goal covers. A large repository takes seconds for each goal. */
export async function listGoalFiles(
  goals: string[],
  options: { projectId: string; projectRoot: string; workspaceDir: string },
): Promise<Map<string, string[]>> {
  const files = new Map<string, string[]>();
  const showProgress = Boolean(process.stdout.isTTY);
  for (const [index, name] of goals.entries()) {
    if (showProgress) {
      const step = goals.length > 1 ? ` (${index + 1} of ${goals.length})` : "";
      process.stdout.write(`${CLEAR_LINE}${DIM}Finding files for ${name}${step}...${RESET}`);
    }
    files.set(
      name,
      await inWorkspace(options.workspaceDir, () =>
        filesForFocus(resolveFocus(options.projectId, name), options.projectRoot),
      ),
    );
  }
  if (showProgress) process.stdout.write(CLEAR_LINE);
  return files;
}

/** Data paths, and so the project's ignorePaths, resolve against the workspace. */
export function inWorkspace<T>(workspaceDir: string, work: () => T): T {
  const target = path.resolve(workspaceDir);
  if (!fs.existsSync(target)) return work();
  const originalCwd = process.cwd();
  const restore = () => process.chdir(originalCwd);
  process.chdir(target);
  let result: T;
  try {
    result = work();
  } catch (error) {
    restore();
    throw error;
  }
  if (result instanceof Promise) return result.finally(restore) as T;
  restore();
  return result;
}

/** Ask before a run that costs money. */
export async function confirmStart(): Promise<boolean> {
  const prompt = createInterface({ input: process.stdin, output: process.stdout });
  try {
    for (;;) {
      const answer = (await prompt.question("\nStart the review? [Y/n]: ")).trim().toLowerCase();
      if (["", "y", "yes"].includes(answer)) return true;
      if (["n", "no"].includes(answer)) return false;
    }
  } finally {
    prompt.close();
  }
}
