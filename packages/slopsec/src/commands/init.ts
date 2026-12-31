import fs from "node:fs";
import path from "node:path";
import {
  dataDir,
  ensureProject,
  getConfigPath,
  projectConfigPath,
  setLoadedConfig,
} from "@slopsec/core";
import { listFocuses } from "@slopsec/processor";
import { DEFAULT_MODEL_ROUTE } from "../auth/cliproxy.js";
import {
  type ModelProfile,
  parseModelProfile,
  promptForModelSelection,
  resolveLatestModel,
  resolveModelProfile,
} from "../auth/model-picker.js";
import type { ModelRoute } from "../auth/model-route.js";
import { promptForModelRoute } from "../auth/model-route-prompt.js";
import { ensureVercelLink, readWorkspaceLink } from "../auth/vercel-link.js";
import { focusNames } from "../focus.js";
import { BOLD, DIM, GREEN, RESET, YELLOW } from "../formatters.js";
import { findConfigIn, loadConfig } from "../load-config.js";
import { requireExistingDir } from "../require-dir.js";
import { validateProjectId } from "../resolve-project-id.js";
import { type GoalResult, runSetupWorkflow } from "../setup/coordinator.js";
import { promptForFocus } from "../setup/focus-prompt.js";
import type { SupportedPackageManager } from "../setup/install.js";
import { shouldUseHeadlessMode } from "../setup/interaction.js";
import { acquireSetupLock } from "../setup/lock.js";
import { runSetupNextStep, type SetupNextStep } from "../setup/next-step.js";
import {
  hasCompletedAnalysis,
  persistedModelRoute,
  recordInitialModelRoute,
} from "../setup/persisted-route.js";
import { buildSetupPlan } from "../setup/plan.js";
import { deterministicVercelProjectName } from "../setup/project-name.js";
import {
  parseSetupOutputMode,
  type SetupOutputMode,
  SetupProtocolError,
  setSetupDocumentationWorkspace,
} from "../setup/protocol.js";
import { createSetupReporter, printSetupSummary } from "../setup/reporter.js";
import type { SetupThrough } from "../setup/state.js";
import {
  persistWorkspaceConfigFocus,
  readWorkspaceConfigFocus,
} from "../setup/workspace-config.js";
import { getSlopsecWorkspaceDependency } from "../version.js";
import { PROJECTS_INSERT_MARKER, printAgentPrompt, registerProject } from "./init-project.js";

const IGNORED_WORKSPACE_ENTRIES = new Set([".git", ".DS_Store"]);

export interface InitOpts {
  workspace?: string;
  targetRoot?: string;
  id?: string;
  force?: boolean;
  scaffoldOnly?: boolean;
  skipInstall?: boolean;
  packageManager?: SupportedPackageManager;
  agent?: string;
  model?: string;
  modelProfile?: ModelProfile | string;
  thinkingLevel?: string;
  modelRoute?: ModelRoute;
  headless?: boolean;
  nonInteractive?: boolean;
  yes?: boolean;
  teamId?: string;
  vercelProjectId?: string;
  vercelProjectName?: string;
  concurrency?: number;
  noTui?: boolean;
  output?: SetupOutputMode | string;
  plan?: boolean;
  through?: SetupThrough;
  focus?: string;
  limit?: number;
  maxCostUsd?: number;
  maxDurationMs?: number;
}

export async function initCommand(opts: InitOpts) {
  // Defaults: scaffold `.slopsec/` inside the current codebase, with the
  // codebase itself as the first project. Override either by passing
  // explicit positional args.
  const workspaceArg = opts.workspace ?? ".slopsec";
  const targetArg = opts.targetRoot ?? ".";

  const workspaceDir = path.resolve(process.cwd(), workspaceArg);
  setSetupDocumentationWorkspace(workspaceDir);
  // `dataDir` and custom focuses live in this workspace's config, which loads
  // once slopsec is installed. One found above the current directory may
  // belong to another workspace.
  const configPath = getConfigPath();
  if (configPath && path.dirname(configPath) !== workspaceDir) setLoadedConfig({ projects: [] });
  if (
    findConfigIn(workspaceDir) &&
    fs.existsSync(path.join(workspaceDir, "node_modules/slopsec"))
  ) {
    await loadConfig(workspaceDir);
  }
  const slopsecDependency = getSlopsecWorkspaceDependency();
  const headless = shouldUseHeadlessMode(opts);
  const outputMode = parseSetupOutputMode(opts.output);
  let targetAbs: string;
  targetAbs = requireExistingDir(targetArg, "<target-root>");

  if (opts.plan) {
    const projectId = validateProjectId(opts.id ?? path.basename(targetAbs));
    const plan = await buildSetupPlan({
      workspaceDir,
      projectRoot: targetAbs,
      projectId,
      packageManager: opts.packageManager,
      modelRoute: opts.modelRoute,
      modelProfile: parseModelProfile(opts.modelProfile),
      model: opts.model,
      agent: opts.agent,
      thinkingLevel: opts.thinkingLevel,
      focus: opts.focus ?? readWorkspaceConfigFocus(workspaceDir),
      yes: opts.yes,
      teamId: opts.teamId,
      vercelProjectId: opts.vercelProjectId,
      deterministicProjectName:
        opts.vercelProjectName ?? deterministicVercelProjectName(projectId, targetAbs),
    });
    console.log(JSON.stringify(plan, null, outputMode === "jsonl" ? undefined : 2));
    return;
  }

  let resuming = false;
  if (fs.existsSync(workspaceDir)) {
    const meaningful = fs
      .readdirSync(workspaceDir)
      .filter((e) => !IGNORED_WORKSPACE_ENTRIES.has(e));
    if (meaningful.length > 0) {
      const resumeId = validateProjectId(opts.id ?? path.basename(targetAbs));
      const projectPath = path.resolve(workspaceDir, projectConfigPath(resumeId));
      resuming =
        fs.existsSync(path.join(workspaceDir, "slopsec.config.ts")) && fs.existsSync(projectPath);
      if (resuming) {
        let registeredRoot: unknown;
        try {
          registeredRoot = JSON.parse(fs.readFileSync(projectPath, "utf8"))?.rootPath;
        } catch {
          if (!opts.force) {
            throw new Error(
              `Project registration is corrupt: ${projectPath}\n` +
                `Rerun with --force to repair this generated file.`,
            );
          }
        }
        if (typeof registeredRoot !== "string" || !registeredRoot) {
          if (!opts.force) {
            throw new Error(
              `Project registration is missing rootPath: ${projectPath}\n` +
                `Rerun with --force to repair this generated file.`,
            );
          }
          const originalCwd = process.cwd();
          try {
            process.chdir(workspaceDir);
            registeredRoot = ensureProject(resumeId, targetAbs).rootPath;
          } finally {
            process.chdir(originalCwd);
          }
        }
        if (typeof registeredRoot !== "string" || !registeredRoot) {
          throw new Error(`Could not repair project registration: ${projectPath}`);
        }
        const canonicalRegisteredRoot = fs.existsSync(registeredRoot)
          ? fs.realpathSync(registeredRoot)
          : path.resolve(registeredRoot);
        if (canonicalRegisteredRoot !== targetAbs) {
          throw new Error(
            `Cannot resume project "${resumeId}" with a different target root.\n` +
              `  Registered: ${canonicalRegisteredRoot}\n` +
              `  Requested:  ${targetAbs}\n` +
              `Use a different workspace or project id for the other checkout.`,
          );
        }
      }
      if (!resuming && !opts.force) {
        throw new Error(
          `Workspace directory is not empty: ${workspaceDir}\n` +
            `Use --force to write into a non-empty directory.`,
        );
      }
    }
  }

  // Workspace skeleton: empty config (with marker), README, AGENTS, env.
  fs.mkdirSync(workspaceDir, { recursive: true });
  writeFile(
    workspaceDir,
    "package.json",
    packageJson(workspacePackageName(workspaceDir), slopsecDependency),
  );
  reconcileLocalSlopsecDependency(workspaceDir, slopsecDependency);
  // Sever .slopsec/ from any ancestor monorepo. npm and yarn walk up looking
  // for a `package.json` with `workspaces` defined; pnpm walks up looking
  // for a `pnpm-workspace.yaml`. Both stop at the first hit, so dropping a
  // pnpm-workspace.yaml here (and an empty `workspaces: []` in package.json,
  // see packageJson()) makes `.slopsec/` its own root regardless of what
  // the parent repo defines. Lets `npm/yarn/pnpm install` from `.slopsec/`
  // manage only this directory's deps.
  writeFile(workspaceDir, "pnpm-workspace.yaml", pnpmWorkspaceYaml());
  writeFile(workspaceDir, "slopsec.config.ts", emptyConfigTs());
  writeFile(workspaceDir, "AGENTS.md", workspaceAgentsMd());
  writeFile(workspaceDir, ".gitignore", gitignore());

  // Register the first project via the shared code path. Same writes
  // `init-project` would do: data/<id>/{project.json,INFO.md,SETUP.md}
  // and append to projects[].
  let registered: ReturnType<typeof registerProject>;
  if (resuming) {
    const id = validateProjectId(opts.id ?? path.basename(targetAbs));
    registered = {
      id,
      targetRel: path.relative(workspaceDir, targetAbs).split(path.sep).join("/"),
      targetAbs,
      configPath: path.join(workspaceDir, "slopsec.config.ts"),
      setupMdPath: path.resolve(workspaceDir, dataDir(id), "SETUP.md"),
      infoMdPath: path.resolve(workspaceDir, dataDir(id), "INFO.md"),
    };
  } else {
    registered = registerProject({
      workspaceDir,
      targetRoot: targetAbs,
      id: opts.id,
      force: opts.force,
    });
  }

  // README references the project, so write it AFTER registration.
  writeFile(workspaceDir, "README.md", readmeMd(registered.id, registered.targetRel));

  const wsRel = path.relative(process.cwd(), workspaceDir) || ".";
  if (!opts.scaffoldOnly) {
    const interactive = !headless && Boolean(process.stdin.isTTY && process.stdout.isTTY);
    let focus = opts.focus;
    let limit = opts.limit;
    if (!focus && interactive && !opts.yes) {
      ({ focus, limit } = await promptForFocus({
        projectId: registered.id,
        projectRoot: registered.targetAbs,
        workspaceDir,
        current: readWorkspaceConfigFocus(workspaceDir),
        limit,
      }));
    }
    if (focus) focusNames(focus);
    else focus = readWorkspaceConfigFocus(workspaceDir);
    if (!focus) throw focusRequired();
    const focuses = focusNames(focus);
    persistWorkspaceConfigFocus(workspaceDir, focus);
    let modelRoute = opts.modelRoute;
    let agent = opts.agent;
    let model = opts.model;
    let thinkingLevel = opts.thinkingLevel;
    // Until setup has used a model, a resumed run asks again. The first run may
    // have stopped before the model prompt, or picked one that doesn't work.
    const choosing = !resuming || !hasCompletedAnalysis(workspaceDir, registered.id);
    if (!modelRoute && choosing && interactive) {
      const choice = await promptForModelRoute();
      modelRoute = choice.route;
      agent ??= choice.defaultAgent;
    }
    recordInitialModelRoute(workspaceDir, modelRoute);
    if (!model && choosing && interactive) {
      const choice = await promptForModelSelection({
        route: modelRoute ?? DEFAULT_MODEL_ROUTE,
        agent,
      });
      agent = choice.agent;
      model = choice.model;
      thinkingLevel ??= choice.thinkingLevel;
    }
    if (!model && choosing && headless) {
      const profile = parseModelProfile(opts.modelProfile);
      if (!profile && !opts.yes) {
        throw new SetupProtocolError({
          code: "MODEL_SELECTION_REQUIRED",
          message:
            "Choose a model profile for the first headless setup, or pass --yes to use the newest model.",
          missingInputs: ["model.profile"],
          choices: [
            { value: "best", label: "Best benchmark score", recommended: true },
            { value: "value", label: "Best score within 2.5× relative benchmark cost" },
            { value: "budget", label: "Lowest-cost recommended combination" },
          ],
          actions: [
            {
              id: "select-model-profile",
              description: "Resume with a benchmark-backed model profile.",
              resumeArgs: ["--model-profile", "<choice>"],
            },
            {
              id: "accept-defaults",
              description: "Use the newest model and deterministic project defaults.",
              resumeArgs: ["--yes"],
            },
          ],
        });
      }
      const choice = profile
        ? await resolveModelProfile({ profile, route: modelRoute ?? DEFAULT_MODEL_ROUTE, agent })
        : await resolveLatestModel({ route: modelRoute ?? DEFAULT_MODEL_ROUTE, agent });
      agent = choice.agent;
      model = choice.model;
      thinkingLevel ??= choice.thinkingLevel;
    }
    // Complete interactive project selection before Ink ever takes ownership
    // of the terminal. Besides producing a cleaner onboarding sequence, this
    // avoids transferring stdin between two independent prompt runtimes.
    //
    // Local-subscription and proxy routes need no platform link, so skip it rather
    // than prompt for the Vercel login the user just declined. On resume the
    // route comes from the login checkpoint, or from the generated config when
    // setup was interrupted before login; the prompt above is first-run only.
    const linkRoute =
      modelRoute ?? persistedModelRoute(workspaceDir, registered.id) ?? DEFAULT_MODEL_ROUTE;
    if (
      linkRoute.mode !== "local" &&
      linkRoute.mode !== "proxy" &&
      interactive &&
      !(await readWorkspaceLink(workspaceDir))
    ) {
      await ensureVercelLink({
        workspaceDir,
        interactive: true,
        env: process.env,
        teamId: opts.teamId,
        projectId: opts.vercelProjectId,
        onLog: (message) => console.log(message),
      });
    }
    const releaseSetupLock = acquireSetupLock(workspaceDir);
    const abortController = new AbortController();
    let reporter: Awaited<ReturnType<typeof createSetupReporter>> | undefined;
    let nextStep: SetupNextStep | undefined;
    let goals: GoalResult[] = [];
    try {
      reporter = await createSetupReporter({
        workspaceDir,
        projectId: registered.id,
        noTui: opts.noTui,
        focuses,
        outputMode,
        onCancel: () => abortController.abort(),
      });
      if (!reporter.interactive && outputMode === "human") {
        console.log(
          `${GREEN}✓${RESET} ${resuming ? "Resuming" : "Created"} ${BOLD}${workspaceDir}${RESET}`,
        );
        console.log(
          `  ${DIM}First project:${RESET} ${BOLD}${registered.id}${RESET} → ${registered.targetRel}\n`,
        );
        if (slopsecDependency.startsWith("file:")) {
          console.log(`  ${DIM}Local package:${RESET} ${slopsecDependency}\n`);
        }
      }
      const result = await runSetupWorkflow({
        workspaceDir,
        projectId: registered.id,
        projectRoot: registered.targetAbs,
        agent,
        model,
        thinkingLevel,
        modelRoute,
        packageManager: opts.packageManager,
        skipInstall: opts.skipInstall,
        nonInteractive: headless,
        teamId: opts.teamId,
        vercelProjectId: opts.vercelProjectId,
        allowProjectCreate: opts.yes,
        vercelProjectName:
          opts.vercelProjectName ?? deterministicVercelProjectName(registered.id, targetAbs),
        concurrency: opts.concurrency,
        through: opts.through,
        focus,
        limit,
        maxCostUsd: opts.maxCostUsd,
        maxDurationMs: opts.maxDurationMs,
        signal: abortController.signal,
        reporter,
      });
      goals = result.goals;
      if (result.process && !headless && !opts.yes) {
        // Setup is done, so the open results screen must not block another run.
        releaseSetupLock();
        nextStep = await reporter.chooseNextStep?.(result);
      }
      await reporter.close("success");
      printSetupSummary(result, {
        workspaceDir,
        projectId: registered.id,
        logPath: reporter.logPath,
        outputMode,
        nextStep,
      });
    } catch (error) {
      await reporter?.close(abortController.signal.aborted ? "cancelled" : "error");
      if (reporter?.logPath && outputMode === "human") {
        console.error(`Full setup log: ${reporter.logPath}`);
      }
      throw error;
    } finally {
      releaseSetupLock();
    }
    runSetupNextStep(nextStep, { workspaceDir, projectId: registered.id, goals });
    return;
  }

  console.log(
    `${GREEN}✓${RESET} ${resuming ? "Resuming" : "Created"} ${BOLD}${workspaceDir}${RESET}`,
  );
  console.log(
    `  ${DIM}First project:${RESET} ${BOLD}${registered.id}${RESET} → ${registered.targetRel}\n`,
  );

  console.log("Scaffold-only setup complete. Next:\n");
  if (wsRel !== ".") console.log(`  cd ${wsRel}`);
  console.log(`  npm install                           ${DIM}# installs slopsec${RESET}`);
  console.log(
    `  ${DIM}# Start CLIProxyAPI, or choose another credential with slopsec init --model-auth${RESET}`,
  );
  console.log();
  console.log(
    `  ${YELLOW}Paste this into your coding agent${RESET} ${DIM}(Claude Code, Cursor, Codex, OpenCode, Pi, etc.):${RESET}`,
  );
  console.log();
  printAgentPrompt(registered.id, registered.targetRel);
  console.log();
  console.log(`  Then run:`);
  console.log(
    `    npx slopsec scan --focus <names>      ${DIM}# slopsec focuses lists them${RESET}`,
  );
  console.log(`    npx slopsec process --focus <names>`);
  console.log();
  console.log(`  ${DIM}# --project-id is auto-resolved while there's only one project.${RESET}`);
  console.log(`  ${DIM}# Register another codebase later: slopsec init-project <root>${RESET}`);
}

/** Without a terminal there is nobody to ask, and a guess would cost money. */
function focusRequired(): SetupProtocolError {
  return new SetupProtocolError({
    code: "FOCUS_REQUIRED",
    message: "Choose what to look for with --focus <names>, or --focus all.",
    missingInputs: ["focus"],
    choices: Object.entries(listFocuses()).map(([value, { summary }]) => ({
      value,
      label: summary,
    })),
    actions: [
      {
        id: "select-focus",
        description: "Resume with one or more goals, separated by commas.",
        resumeArgs: ["--focus", "<names>"],
      },
    ],
  });
}

function writeFile(dir: string, name: string, content: string) {
  const p = path.join(dir, name);
  if (fs.existsSync(p)) return;
  fs.writeFileSync(p, content);
}

/**
 * npm rejects package names starting with a dot. `.slopsec` (the default
 * workspace dir) would land that way; sanitize it.
 */
function workspacePackageName(workspaceDir: string): string {
  const base = path.basename(workspaceDir);
  return base.startsWith(".") ? "slopsec-workspace" : base;
}

function packageJson(name: string, slopsecDependency: string): string {
  // Published CLIs pin their exact package version. A bundle launched from a
  // source checkout points at that checkout instead, so one-command local
  // onboarding cannot accidentally install an older npm artifact that happens
  // to carry the same version number.
  return `${JSON.stringify(
    {
      name,
      version: "0.1.0",
      private: true,
      description: "slopsec workspace",
      type: "module",
      // Empty workspaces array marks this package.json as a workspace root
      // for npm and yarn — both walk up looking for a package.json that
      // declares `workspaces`, and stop at the first hit. Without this, a
      // parent monorepo's workspace would absorb `.slopsec/`.
      workspaces: [],
      // Pin the package manager for this workspace. Without this, pnpm
      // walks up looking for a `packageManager` field and adopts whatever
      // it finds in an ancestor — so a parent repo declaring
      // `"packageManager": "yarn@..."` makes `pnpm install` from
      // `.slopsec/` refuse to run. Setting it here stops the walk at the
      // workspace root.
      packageManager: detectPackageManager(),
      dependencies: { slopsec: slopsecDependency },
    },
    null,
    2,
  )}\n`;
}

/**
 * A failed local run may already have installed the registry package before a
 * newer checkout learned to self-reference. Repair only local-checkout runs;
 * published CLIs must preserve intentional user dependency overrides.
 */
function reconcileLocalSlopsecDependency(workspaceDir: string, dependency: string): void {
  if (!dependency.startsWith("file:")) return;
  const pkgPath = path.join(workspaceDir, "package.json");
  const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf8"));
  if (pkg.dependencies?.slopsec === dependency) return;
  pkg.dependencies = { ...(pkg.dependencies ?? {}), slopsec: dependency };
  fs.writeFileSync(pkgPath, `${JSON.stringify(pkg, null, 2)}\n`);
}

/**
 * Best-effort `packageManager` value for the scaffolded package.json.
 *
 * Tries the running pnpm/npm/yarn version (via `npm_config_user_agent`,
 * which all three set when they spawn child processes). Falls back to a
 * known-stable pnpm version so the resulting package.json is always
 * valid even when init is run from a bare shell. Printed commands use npx,
 * which works whichever installer is used.
 */
function detectPackageManager(): string {
  const ua = process.env.npm_config_user_agent;
  if (ua) {
    const m = ua.match(/pnpm\/(\d+\.\d+\.\d+)/);
    if (m) return `pnpm@${m[1]}`;
  }
  // Recent pnpm 9 LTS — kept conservative; users with a newer pnpm
  // installed will see a Corepack mismatch warning but installs work.
  return "pnpm@9.15.4";
}

function pnpmWorkspaceYaml(): string {
  // Mirror of the `workspaces: []` in package.json, for pnpm. pnpm reads
  // this file (not package.json:workspaces) — empty `packages` list means
  // ".slopsec/ is its own workspace root with no members beyond itself."
  // pnpm 11+ fails installs on unapproved dependency build scripts; the
  // scripts in slopsec's dependency tree are not needed at runtime.
  return `packages: []\nstrictDepBuilds: false\n`;
}

/**
 * Empty config with the insert marker. `init-project` (and the same code
 * path called from `init`) appends new project entries above the marker.
 */
function emptyConfigTs(): string {
  return `import { defineConfig } from "slopsec/config";

export default defineConfig({
  projects: [
    ${PROJECTS_INSERT_MARKER}
  ],
});
`;
}

function readmeMd(id: string, targetRel: string): string {
  return `# slopsec workspace

This directory configures [slopsec](https://github.com/claridgicus/slopsec) for
the parent repository. Commit it so your team shares the project context.
Generated output is ignored by Git.

It reviews \`${id}\` (\`${targetRel}\`).

## Run a review

\`npx slopsec init\` created this workspace. Run it again from the parent
repository to choose other goals or to continue a review that stopped. From this
directory, \`npx slopsec setup\` continues with the saved goals.

\`\`\`bash
npx slopsec focuses                                # list the goals
npx slopsec scan        --focus slop,ci-speed      # queue files, no model
npx slopsec process     --focus slop,ci-speed      # review them, both at once
npx slopsec revalidate  --focus slop,ci-speed      # check the findings
npx slopsec report      --focus slop,ci-speed
npx slopsec export      --format md-dir --out ./findings
\`\`\`

Pass \`--focus all\` to pursue every goal. Leave out \`--focus\` to use
\`defaultFocus\` from \`slopsec.config.ts\`. Goals that run together share one
\`--concurrency\` limit.

## Add another project

\`\`\`bash
npx slopsec init-project ../some-other-package     # relative to this directory
\`\`\`

Pass \`--project-id <id>\` to the commands above once there are several projects.

## Layout

\`\`\`
slopsec.config.ts        Projects, default goals, and model
AGENTS.md                Pointer for coding agents
data/${id}/              Project registration and context
data/${id}--<goal>/      One directory for each goal
  INFO.md                Context added to every prompt; edit it, and commit it
  files/                 One JSON file for each reviewed source file (ignored)
  runs/  reports/        Run metadata and reports (ignored)
.env.local               Credentials (ignored)
\`\`\`

## Documentation

After \`npm install\`, start with \`node_modules/slopsec/SKILL.md\`. The full
docs are in \`node_modules/slopsec/dist/docs/\` and on
[GitHub](https://github.com/claridgicus/slopsec/tree/main/docs).
`;
}

function workspaceAgentsMd(): string {
  return `# Agent setup

This is a slopsec workspace. slopsec reviews a codebase for the goals you choose
and records findings with suggested fixes. It doesn't change the code.

- **Review a project, or continue a review**: run
  \`npx slopsec setup --focus <names>\`. \`npx slopsec focuses\` lists the goals.
- **Write project context by hand**: follow \`data/<id>/SETUP.md\`.
- **Add a project**: run \`npx slopsec init-project <root>\`.
- **Add a goal of your own**: read
  \`node_modules/slopsec/dist/docs/focuses.md\`.

The slopsec skill is at \`node_modules/slopsec/SKILL.md\` after
\`npm install\`. The full docs are in \`node_modules/slopsec/dist/docs/\`.
`;
}

function gitignore(): string {
  // Keep curated files (INFO.md, SETUP.md) tracked so teammates inherit
  // project context. Ignore the regenerable / heavy / sensitive bits.
  return `node_modules/
.env*.local
.vercel/
.slopsec-setup.lock

# Output of slopsec scan and process. INFO.md and SETUP.md stay tracked.
data/*/files/
data/*/runs/
data/*/reports/
data/*/project.json
data/*/setup/
`;
}
