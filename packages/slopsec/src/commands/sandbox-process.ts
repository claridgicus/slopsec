import { positiveInteger, severity } from "../cli-options.js";
import { readFocusedProject, resolveFocus } from "../focus.js";
import { BOLD, CYAN, DIM, GREEN, RED, RESET } from "../formatters.js";
import {
  applyConfiguredModelRoute,
  assertAgentCredential,
  assertSandboxCredential,
} from "../preflight.js";
import { resolveAgentType } from "../resolve-agent-type.js";
import { resolveProjectId } from "../resolve-project-id.js";
import { checkStatus, collect, launch, orchestrate } from "../sandbox/orchestrator.js";
import type { SandboxConfig, SandboxSubcommand } from "../sandbox/types.js";

export const VALID_COMMANDS: SandboxSubcommand[] = [
  "process",
  "revalidate",
  "triage",
  "scan",
  "report",
];

interface SandboxOpts {
  projectId?: string;
  focus?: string;
  sandboxes?: number;
  vcpus?: number;
  snapshotId?: string;
  keepAlive?: boolean;
  detach?: boolean;
  runId?: string;
  timeout?: number;
  spawnRate?: number;
  args?: string[];
}

/** Split `--flag=value` into two arguments, the form the helpers below look for. */
function splitFlagValues(args: string[]): string[] {
  return args.flatMap((arg) => {
    const eq = arg.startsWith("--") ? arg.indexOf("=") : -1;
    return eq === -1 ? [arg] : [arg.slice(0, eq), arg.slice(eq + 1)];
  });
}

/**
 * Extract a value for a named flag from the passthrough args array.
 * e.g. extractFlag(["--limit", "50", "--force"], "--limit") => "50"
 */
function extractFlag(args: string[], flag: string): string | undefined {
  const idx = args.indexOf(flag);
  if (idx === -1 || idx + 1 >= args.length) return undefined;
  const val = args[idx + 1];
  if (val.startsWith("--")) return undefined;
  return val;
}

function hasFlag(args: string[], flag: string): boolean {
  return args.includes(flag);
}

/**
 * Extract `--reinvestigate` in its optional-arg form. Returns:
 *   undefined — flag not present
 *   true      — flag present with no value (bare)
 *   number    — flag present with a positive integer value (--reinvestigate 2)
 */
function extractReinvestigate(args: string[]): boolean | number | undefined {
  const idx = args.indexOf("--reinvestigate");
  if (idx === -1) return undefined;
  const val = args[idx + 1];
  if (val && !val.startsWith("--")) {
    return positiveInteger("--reinvestigate")(val);
  }
  return true;
}

export const DEFAULT_SPAWN_RATE = 10;

/**
 * Read the passthrough flags the orchestrator needs. The workers check every
 * flag again, but only once their sandboxes are running and billed, so all the
 * counts are checked here.
 */
export function buildConfig(
  subcommand: SandboxSubcommand,
  projectId: string,
  opts: SandboxOpts,
): SandboxConfig {
  const args = opts.args ?? [];
  const flags = splitFlagValues(args);
  const count = (flag: string) => {
    const value = extractFlag(flags, flag);
    return value === undefined ? undefined : positiveInteger(flag)(value);
  };
  count("--batch-size");
  count("--max-turns");
  const minSeverity = extractFlag(flags, "--min-severity");
  const concurrency = count("--concurrency") ?? 4;
  // Auto-derive vCPUs from concurrency if not explicitly set (max 8, must be even)
  const vcpus = opts.vcpus ?? Math.min(Math.ceil(concurrency / 2) * 2, 8);
  const agentType = resolveAgentType(extractFlag(flags, "--agent"));
  return {
    projectId,
    command: subcommand,
    sandboxCount: opts.sandboxes ?? 1,
    vcpus,
    limit: count("--limit"),
    agentType,
    aiApiKeyEnv: extractFlag(flags, "--ai-api-key-env"),
    aiBaseUrl: extractFlag(flags, "--ai-base-url"),
    snapshotId: opts.snapshotId,
    keepAlive: opts.keepAlive ?? false,
    reinvestigate: extractReinvestigate(flags) ?? false,
    force: hasFlag(flags, "--force"),
    minSeverity: minSeverity === undefined ? undefined : severity("--min-severity")(minSeverity),
    filter: extractFlag(flags, "--filter"),
    timeout: opts.timeout ?? 5 * 60 * 60 * 1000,
    spawnRate: opts.spawnRate ?? DEFAULT_SPAWN_RATE,
    extraArgs: args,
  };
}

function makeLogger(startTime: number) {
  return (msg: string) => {
    const elapsed = ((Date.now() - startTime) / 1000).toFixed(0);
    console.log(`${DIM}[${elapsed}s]${RESET} ${msg}`);
  };
}

function printResults(
  results: { success: boolean; sandboxIndex: number; filesProcessed: number; error?: string }[],
  startTime: number,
) {
  console.log();
  console.log(`${BOLD}Results:${RESET}`);
  let totalProcessed = 0;
  let totalErrors = 0;
  for (const r of results) {
    if (r.success) {
      const detail = r.filesProcessed > 0 ? `${r.filesProcessed} files` : "done";
      console.log(`  ${GREEN}sandbox-${r.sandboxIndex}${RESET}: ${detail}`);
      totalProcessed += r.filesProcessed;
    } else {
      console.log(`  ${RED}sandbox-${r.sandboxIndex}${RESET}: FAILED — ${r.error}`);
      totalErrors++;
    }
  }
  console.log();
  if (totalProcessed > 0) {
    console.log(`${BOLD}Total:${RESET} ${totalProcessed} files, ${totalErrors} sandbox(es) failed`);
  } else {
    console.log(
      `${BOLD}Total:${RESET} ${results.length - totalErrors} succeeded, ${totalErrors} failed`,
    );
  }
  console.log(
    `${DIM}Duration: ${((Date.now() - startTime) / 1000 / 60).toFixed(1)} minutes${RESET}`,
  );
}

/**
 * `sandbox <slopsec-command>` — run attached (default) or detached (--detach)
 */
export async function sandboxCommand(subcommand: string, opts: SandboxOpts) {
  if (subcommand === "collect") return sandboxCollectCommand(opts);
  if (subcommand === "status") return sandboxStatusCommand(opts);

  if (!VALID_COMMANDS.includes(subcommand as SandboxSubcommand)) {
    console.error(`Unknown sandbox subcommand: ${subcommand}`);
    console.error(`Valid commands: ${VALID_COMMANDS.join(", ")}, collect, status`);
    process.exit(1);
  }

  const resolved = resolveFocus(resolveProjectId(opts.projectId), opts.focus);
  const { projectId } = resolved;
  // Workers read the focus from project.json, which a local scan writes.
  readFocusedProject(resolved);
  const config = buildConfig(subcommand as SandboxSubcommand, projectId, opts);

  if (!config.aiApiKeyEnv && !config.aiBaseUrl) {
    const resolved = await applyConfiguredModelRoute(config.agentType ?? "codex", process.env, {
      inSandbox: true,
    });
    config.brokeredModelCredential = resolved?.broker;
    config.aiBaseUrl = resolved?.route.baseUrl;
  }

  // Preflight: fail fast with an actionable message before we spend ~30s
  // on a doomed bootstrap sandbox. The credential brokering path needs
  // both a Vercel auth token (to create the sandbox) and an AI token (to
  // inject into the firewall transform).
  assertSandboxCredential();
  if (!config.brokeredModelCredential) {
    assertAgentCredential(config.agentType, { inSandbox: true, aiApiKeyEnv: config.aiApiKeyEnv });
  }

  console.log(
    `${BOLD}Sandbox${RESET} — ${CYAN}${config.command}${RESET} — ${BOLD}${config.projectId}${RESET}`,
  );
  console.log(`  Sandboxes: ${config.sandboxCount} x ${config.vcpus} vCPUs`);
  if (config.limit) console.log(`  Limit: ${config.limit}`);
  if (config.filter) console.log(`  Filter: ${config.filter}`);
  if (opts.detach) console.log(`  ${CYAN}Detached mode — will exit after dispatch${RESET}`);
  if (config.extraArgs.length > 0) console.log(`  Passthrough: ${config.extraArgs.join(" ")}`);
  console.log();

  const startTime = Date.now();
  const onLog = makeLogger(startTime);

  if (opts.detach) {
    const runId = await launch(config, onLog);
    console.log();
    console.log(`${GREEN}Launched${RESET} run ${BOLD}${runId}${RESET}`);
    console.log(
      `  Status:  ${DIM}npx slopsec sandbox status --project-id ${config.projectId} --run-id ${runId}${RESET}`,
    );
    console.log(
      `  Collect: ${DIM}npx slopsec sandbox collect --project-id ${config.projectId} --run-id ${runId}${RESET}`,
    );
    return;
  }

  const results = await orchestrate(config, onLog);
  printResults(results, startTime);
}

async function sandboxCollectCommand(opts: SandboxOpts) {
  const { projectId } = resolveFocus(resolveProjectId(opts.projectId), opts.focus);
  if (!opts.runId) {
    console.log(`Use --run-id to specify which run to collect. Available runs:`);
    await checkStatus(projectId, undefined, console.log);
    return;
  }

  console.log(`${BOLD}Sandbox Collect${RESET} — ${BOLD}${projectId}${RESET} — run ${opts.runId}`);
  console.log();

  const startTime = Date.now();
  const results = await collect(projectId, opts.runId, makeLogger(startTime));
  printResults(results, startTime);
}

async function sandboxStatusCommand(opts: SandboxOpts) {
  const { projectId } = resolveFocus(resolveProjectId(opts.projectId), opts.focus);
  await checkStatus(projectId, opts.runId, console.log);
}
