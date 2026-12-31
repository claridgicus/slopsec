import fs from "node:fs";
import path from "node:path";
import { dataDir, ensureProject } from "@slopsec/core";
import { BOLD, CYAN, DIM, GREEN, RESET, YELLOW } from "../formatters.js";
import { requireExistingDir } from "../require-dir.js";
import { validateProjectId } from "../resolve-project-id.js";
import { INFO_SETUP_INCOMPLETE_MARKER, SUMMARY_HEADINGS } from "../setup/project-summary.js";

export const PROJECTS_INSERT_MARKER = "// <slopsec:projects-insert-above>";

const CONFIG_FILENAMES = [
  "slopsec.config.ts",
  "slopsec.config.mjs",
  "slopsec.config.js",
  "slopsec.config.cjs",
];

/** Walk up from `start` looking for a slopsec config file. */
function findWorkspaceRoot(start: string): string | undefined {
  let dir = path.resolve(start);
  while (true) {
    for (const name of CONFIG_FILENAMES) {
      if (fs.existsSync(path.join(dir, name))) return dir;
    }
    const parent = path.dirname(dir);
    if (parent === dir) return undefined;
    dir = parent;
  }
}

interface RegisterResult {
  id: string;
  targetRel: string;
  targetAbs: string;
  configPath: string;
  setupMdPath: string;
  infoMdPath: string;
}

/**
 * Register a project in an existing slopsec workspace. Shared by `init`
 * (called once for the first project, after the workspace skeleton is in
 * place) and `init-project` (called against an existing workspace).
 *
 * Writes:
 *   - data/<id>/project.json (via ensureProject — also auto-detects githubUrl)
 *   - data/<id>/INFO.md (placeholder template)
 *   - data/<id>/SETUP.md (per-project agent setup prompt)
 *   - appends `{ id, root }` to projects[] in slopsec.config.ts
 */
export function registerProject(opts: {
  workspaceDir: string;
  targetRoot: string;
  id?: string;
  force?: boolean;
}): RegisterResult {
  const workspaceDir = fs.realpathSync(path.resolve(opts.workspaceDir));
  const targetAbs = requireExistingDir(opts.targetRoot, "<target-root>");
  const id = validateProjectId(opts.id ?? path.basename(targetAbs));
  // Normalize to POSIX separators: `targetRel` gets written into
  // slopsec.config.ts (committed to VCS) and SETUP.md, so a Windows
  // contributor adding a project would otherwise produce `..\foo\bar`
  // that's ugly cross-platform and noisy in diffs. Both Node path APIs
  // accept "/" on Windows.
  const targetRel = path.relative(workspaceDir, targetAbs).split(path.sep).join("/");

  const configPath = findConfigInWorkspace(workspaceDir);
  if (!configPath) {
    throw new Error(
      `Could not find slopsec.config.ts in ${workspaceDir}.\n` +
        `  init-project must run inside a workspace created by \`slopsec init\`.`,
    );
  }

  const projectDataDir = path.join(workspaceDir, dataDir(id));
  const dataExists = fs.existsSync(projectDataDir) && fs.readdirSync(projectDataDir).length > 0;
  const inConfig = configIncludesProjectId(configPath, id);
  if ((dataExists || inConfig) && !opts.force) {
    throw new Error(
      `Project "${id}" already exists in this workspace ` +
        `(${dataExists ? "data dir" : "config"} occupied).\n` +
        `  Pass --force to overwrite, or pick a different --id.`,
    );
  }

  // Run all writes from the workspace root so SLOPSEC_DATA_ROOT-relative
  // paths via `dataDir(id)` land correctly. Restore on exit.
  const originalCwd = process.cwd();
  try {
    process.chdir(workspaceDir);
    ensureProject(id, targetAbs);
    const projectDir = dataDir(id);
    fs.mkdirSync(projectDir, { recursive: true });
    const infoMdPath = path.join(projectDir, "INFO.md");
    if (!fs.existsSync(infoMdPath) || opts.force) {
      fs.writeFileSync(infoMdPath, infoMdTemplate(id));
    }
    const setupMdPath = path.join(projectDir, "SETUP.md");
    fs.writeFileSync(setupMdPath, setupMdTemplate(id, targetRel));

    insertProjectIntoConfig(configPath, id, targetRel);

    return {
      id,
      targetRel,
      targetAbs,
      configPath,
      setupMdPath: path.resolve(setupMdPath),
      infoMdPath: path.resolve(infoMdPath),
    };
  } finally {
    process.chdir(originalCwd);
  }
}

function findConfigInWorkspace(workspaceDir: string): string | undefined {
  for (const name of CONFIG_FILENAMES) {
    const p = path.join(workspaceDir, name);
    if (fs.existsSync(p)) return p;
  }
  return undefined;
}

function configIncludesProjectId(configPath: string, id: string): boolean {
  const src = fs.readFileSync(configPath, "utf-8");
  const re = new RegExp(`id:\\s*["'\`]${escapeRegex(id)}["'\`]`);
  return re.test(src);
}

function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function insertProjectIntoConfig(configPath: string, id: string, root: string): void {
  const src = fs.readFileSync(configPath, "utf-8");
  if (!src.includes(PROJECTS_INSERT_MARKER)) {
    throw new Error(
      `Marker "${PROJECTS_INSERT_MARKER}" not found in ${configPath}.\n` +
        `  init-project relies on this marker to know where to add the new project.\n` +
        `  Either add it back inside the projects[] array, or add the project entry by hand:\n` +
        `    { id: "${id}", root: ${JSON.stringify(root)} },`,
    );
  }
  // Preserve the marker's leading indent on the inserted line so the
  // appended entry sits at the same indent level.
  const replacer = (match: string) => {
    const m = match.match(/^([\t ]*)(.*)$/m);
    const indent = m?.[1] ?? "    ";
    return `${indent}{ id: ${JSON.stringify(id)}, root: ${JSON.stringify(root)} },\n${match}`;
  };
  const re = new RegExp(`^[\\t ]*${escapeRegex(PROJECTS_INSERT_MARKER)}.*$`, "m");
  const updated = src.replace(re, replacer);
  fs.writeFileSync(configPath, updated);
}

const SECTION_HINTS = [
  "<one paragraph: what the app does, its stack, and who uses it>",
  "<the commands, CI jobs, and services that matter, by name>",
  "<the 3-5 places that matter most for the goal>",
  "<3-5 things that look like problems but are deliberate, and where that is written down>",
];

function infoMdTemplate(id: string): string {
  const sections = SUMMARY_HEADINGS.map((heading, i) => `${heading}\n\n${SECTION_HINTS[i]}\n`);
  return `# ${id}

${INFO_SETUP_INCOMPLETE_MARKER}

> Replace each section and delete the comment above. Aim for 30-60 lines:
> this file goes into every review prompt.

${sections.join("\n")}`;
}

function setupMdTemplate(id: string, targetRel: string): string {
  return `# Agent setup for \`${id}\`

Project \`${id}\` is registered (target: \`${targetRel}\`).

\`npx slopsec setup --project-id ${id}\` writes the project context for you.
Follow these steps only to write it by hand.

1. Read \`node_modules/slopsec/SKILL.md\`. It lists the docs under
   \`node_modules/slopsec/dist/docs/\`.
2. Replace each section of \`data/${id}/INFO.md\` and delete the
   setup-incomplete comment. The file goes into every review prompt, so:
   - Aim for 30-60 lines. Give 3-5 examples for each section, not a full list.
   - Name functions, commands, and jobs. Leave out line numbers.
   - Write what a reviewer would get wrong without the file: measured costs and
     timings, constraints, and choices that are deliberate.

   Read \`${targetRel}/README.md\`, any \`AGENTS.md\` or \`CLAUDE.md\`, the package
   manifest, the CI configuration, and 5-10 representative files. Stop when you
   have enough.

Each goal copies the file the first time it is scanned. After that, edit
\`data/${id}--<goal>/INFO.md\` for context that only matters to that goal.

Then run:

\`\`\`bash
npx slopsec scan    --project-id ${id} --focus <names>
npx slopsec process --project-id ${id} --focus <names>
\`\`\`

You can delete this file once setup is complete.
`;
}

/* CLI entry point — commander enforces <target-root> presence via the
   command spec, so we don't re-validate it here. */
export function initProjectCommand(opts: {
  targetRoot?: string;
  id?: string;
  force?: boolean;
}): void {
  const workspaceDir = findWorkspaceRoot(process.cwd());
  if (!workspaceDir) {
    console.error(
      `No .slopsec/ workspace found in or above ${process.cwd()}.\n` +
        `  Run \`slopsec init\` from your repo root first, then cd into .slopsec/\n` +
        `  before adding more projects.`,
    );
    process.exit(1);
  }
  if (!opts.targetRoot) {
    // Defensive: commander should have caught this. Keeps the type checker happy.
    process.exit(1);
  }

  let result: RegisterResult;
  try {
    result = registerProject({
      workspaceDir,
      targetRoot: opts.targetRoot,
      id: opts.id,
      force: opts.force,
    });
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(1);
  }

  console.log(
    `${GREEN}✓${RESET} Added project ${BOLD}${result.id}${RESET} → ${result.targetRel}\n`,
  );
  console.log(
    `  ${YELLOW}Paste this into your coding agent${RESET} ${DIM}(Claude Code, Cursor, Codex, OpenCode, Pi, etc.):${RESET}`,
  );
  console.log();
  printAgentPrompt(result.id, result.targetRel);
  console.log();
  console.log(
    `  Then run: ${DIM}npx slopsec scan --project-id ${result.id} --focus <names>${RESET}`,
  );
}

/** A prompt that has a coding agent fill in INFO.md. */
export function printAgentPrompt(id: string, targetRel: string): void {
  const lines = [
    `Read node_modules/slopsec/SKILL.md to understand the tool. Then`,
    `read data/${id}/SETUP.md and follow it: open ${targetRel}, skim`,
    `its README, AGENTS.md or CLAUDE.md, CI configuration, and a few`,
    `representative files, then replace each section of`,
    `data/${id}/INFO.md. Keep it to 30-60 lines: it goes into every`,
    `review prompt. Name functions and commands, but no line numbers.`,
  ];
  for (const line of lines) console.log(`    ${CYAN}${line}${RESET}`);
}
