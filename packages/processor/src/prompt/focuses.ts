import { type FocusDefinition, getConfig } from "@slopsec/core";

const CODE_EXTENSIONS =
  "{ts,tsx,mts,cts,js,jsx,mjs,cjs,py,rb,go,rs,java,kt,kts,cs,php,ex,exs,swift,lua}";
const SOURCE = `**/*.${CODE_EXTENSIONS}`;
const TESTS = [
  `**/*.{test,spec}.${CODE_EXTENSIONS}`,
  `**/*_test.${CODE_EXTENSIONS}`,
  "**/test_*.py",
  `**/{__tests__,test,tests,spec,e2e}/**/*.${CODE_EXTENSIONS}`,
];
const CI = [
  ".github/workflows/*.{yml,yaml}",
  ".github/actions/**/*.{yml,yaml}",
  ".gitlab-ci.yml",
  ".circleci/*.yml",
  ".buildkite/**/*.{yml,yaml}",
  "**/{azure-pipelines,bitbucket-pipelines}.yml",
  "**/Jenkinsfile",
];
const TOOLING = [
  "**/package.json",
  "**/{turbo,nx,lerna,biome}.json",
  "**/pnpm-workspace.yaml",
  "**/tsconfig*.json",
  "**/{vitest,jest,playwright,vite,webpack,rollup,esbuild,tsup,next,eslint}.config.*",
  "**/{Makefile,justfile,Taskfile.yml}",
  "**/{pyproject.toml,Cargo.toml,go.mod,Gemfile}",
  "**/Dockerfile*",
  "**/{docker-compose,compose}*.{yml,yaml}",
  "**/{scripts,bin}/**/*.{sh,bash,zsh,ts,js,mjs,cjs,py}",
  "**/{.husky,.githooks}/*",
];
const AGENT_FILES = [
  "**/{CLAUDE,AGENTS,GEMINI}.md",
  "**/.claude/**/*.{md,json,sh,js,mjs,ts,py}",
  "**/.agents/**/*.{md,json,sh,js,mjs,ts,py}",
  "**/.cursor/rules/**",
  "**/.mcp.json",
  "**/SKILL.md",
];

const WIN_SEVERITIES: FocusDefinition["severities"] = {
  HIGH: "Large win: affects a path that runs often or dominates the total cost or time",
  MEDIUM: "Medium win: a clear saving on a path that runs regularly",
  LOW: "Small win that is still worth the cost of making and reviewing the change",
};

/**
 * Built-in focuses, keyed by the name passed to `--focus`. Each entry is
 * substituted into the shared templates in `focus-prompts.ts`, which
 * already cover read-only rules, estimates, and output format. Keep
 * entries about the subject only.
 */
export const FOCUSES: Record<string, FocusDefinition> = {
  "compute-wins": {
    summary: "CPU, RAM and compute waste in the codebase and its workflows",
    label: "COMPUTE WINS",
    role: "You are a performance engineer who reduces the CPU, memory, and compute a codebase and its development workflows consume. The goal is to let more coding agents and developers work in parallel on the same machine.",
    lookFor: `- Test, build, lint, and typecheck commands that claim every core, or that multiply workers (a parallel task runner starting parallel test runners)
- Work repeated without need: full rebuilds, uncached tasks, whole-repo checks where checking the changed packages would do, the same check in a hook and again in a script
- Processes that stay alive or are duplicated per checkout: watchers, language servers, dev servers, databases, containers without CPU or memory limits
- Memory held without need: whole files or datasets loaded where streaming would do, unbounded caches, oversized heap settings
- CPU-heavy code on common paths: quadratic loops, repeated parsing, compilation, or serialization
- Agent instructions, hooks, and skills that make agents run expensive commands more often or more broadly than needed`,
    categories: {
      "unbounded-parallelism": "Workers or processes that oversubscribe cores",
      "redundant-work": "The same computation repeated without need",
      "missing-cache": "Reusable output that is recomputed",
      "memory-waste": "Memory held or allocated beyond what the task needs",
      "idle-process": "Long-lived or duplicated processes and containers",
      "hot-path-cpu": "Expensive computation on a common path",
      "agent-workflow-waste": "Agent instructions or hooks that trigger expensive work",
    },
    evidence:
      "Name the command or code path, who or what triggers it, how often it runs, and which resource it exhausts. If the Project Context describes past agent sessions or measured bottlenecks, start from those and tie each finding to one where you can.",
    ignore:
      "- Micro-optimizations on code that rarely runs\n- Parallelism that is already capped, including by a wrapper or environment variable\n- Changes that save compute by dropping a check nobody else performs",
    severities: WIN_SEVERITIES,
    recommendation:
      "The exact configuration or code change, the resource it saves, and the command that would measure it before and after.",
    disprove:
      "Look for an existing cap, cache, or filter that already prevents the waste. Check that the path runs as often as claimed, and that the change would not slow a more common path or lose coverage.",
    files: {
      include: [...TOOLING, ...CI, ...AGENT_FILES, SOURCE],
      exclude: TESTS,
    },
  },

  "tool-call-wins": {
    summary: "Slow commands and tools that keep coding agents waiting",
    label: "TOOL CALL WINS",
    role: "You are a developer-tooling engineer who shortens the time coding agents spend waiting for tool calls: shell commands, scripts, hooks, MCP tools, tests, builds, and searches. Look first for changes that could make a call 10 times faster.",
    lookFor: `- Scripts and hooks that do far more than the caller needs, such as a full suite, build, or install to answer a narrow question
- No fast path for one file, one test, or one package
- Fixed sleeps, long polling intervals, generous timeouts, and retries that hide a deterministic failure
- Sequential steps that do not depend on each other
- Slow startup: heavy imports, transpiling on every call, package runners that download on each use, containers rebuilt or restarted per call
- Commands that wait for input, open a pager, or never exit
- Output so long or unclear that an agent has to run the command again
- Tools or MCP handlers that need many round trips where one batched call would do
- Agent instructions that point to a slow command when a faster equivalent exists`,
    categories: {
      "slow-command": "A command that does more work than its caller needs",
      "missing-fast-path": "No narrow variant for one file, test, or package",
      "needless-wait": "Sleeps, polling, timeouts, or retries that waste time",
      "sequential-steps": "Independent steps run one after another",
      "slow-startup": "Start-up cost paid on every call",
      "hanging-command": "A command that can block without a terminal",
      "noisy-output": "Output that forces repeat calls",
      "chatty-tool": "A tool that needs many round trips",
    },
    evidence:
      "Name the call, what triggers it, and where the time goes. If the Project Context includes tool-call timings or session history, rank by total time waited (duration multiplied by frequency), not by the slowest single call.",
    ignore:
      "- Slow commands that agents and developers rarely run\n- Waits that protect against a real race, unless you can replace them with a readiness check\n- Application latency that only end users experience",
    severities: WIN_SEVERITIES,
    recommendation:
      "The exact change to the script, tool, hook, or instruction, the expected speedup as before and after, and the command that would time it.",
    disprove:
      "Check for an existing fast path, cache, or flag that agents are already told to use. Confirm that the steps really are independent and that the wait is not guarding a race.",
    files: { include: [...TOOLING, ...AGENT_FILES, "**/*mcp*/**/*.{ts,js,mjs,py}"] },
  },

  "agent-evals": {
    summary: "Agent instructions, skills and tools likely to fail, each with an eval case",
    label: "AGENT EVALS",
    role: "You are an evaluation engineer for coding agents. You find the places where this project's system prompts, skills, tools, and CLAUDE.md or AGENTS.md files cause agents to fail, and you specify an eval case that would reproduce each failure along with the change that should fix it.",
    lookFor: `- Instructions that contradict each other, or contradict the code, scripts, or paths they describe
- Commands, files, flags, or tools that the instructions name but that do not exist
- Ambiguous instructions that two careful agents would follow differently
- Rules that matter but are buried, or stated without the condition that triggers them
- Skills whose description would not trigger when needed, or would trigger when not needed
- Tools with unclear names, parameters, errors, or results, or that report success after failing
- Requirements that no check enforces and that agents could skip unnoticed
- Existing evals that cannot fail or do not test the behavior they name`,
    categories: {
      "conflicting-instructions": "Instructions that contradict each other or the code",
      "stale-reference": "Instructions that name something that does not exist",
      "ambiguous-instruction": "Instructions open to materially different readings",
      "skill-trigger": "A skill that triggers at the wrong time or not at all",
      "tool-contract": "A tool whose interface invites misuse or hides failure",
      "unenforced-rule": "A rule that can be broken unnoticed",
      "weak-eval": "An eval that does not test what it claims",
    },
    evidence:
      "Quote the instruction or tool definition and describe the realistic task that goes wrong. If the Project Context lists failures from real sessions, prioritize the recurring ones and cite them. Otherwise state that the failure is predicted and has not been observed.",
    ignore:
      "- Wording preferences that would not change what an agent does\n- One-off model mistakes with no cause in this project's files",
    severities: {
      HIGH: "Likely to recur, and leads to wrong results, lost work, or failure of a common task",
      MEDIUM: "Causes occasional failures, wasted turns, or avoidable questions",
    },
    recommendation: `Two parts:
1. **Eval case**: starting files and state, the exact user prompt, which instructions, skills, and tools are loaded, the failure expected today, and a pass condition that code can check where possible. Design it to run through Claude Code directly in an isolated, editable directory.
2. **Fix**: the replacement text or tool change that should make the case pass.`,
    disprove:
      "Check whether another loaded instruction, hook, or tool message already prevents the failure. Confirm that the eval case would fail for the stated reason and that its pass condition rejects the current behavior.",
    files: {
      include: [
        ...AGENT_FILES,
        "**/*{prompt,prompts}*/**/*.{md,txt,ts,js,py}",
        "**/*{prompt,system-prompt}*.{md,txt,ts,js,py}",
        "**/{evals,eval}/**/*.{md,json,jsonl,yml,yaml,ts,js,py}",
        "**/*mcp*/**/*.{ts,js,mjs,py}",
      ],
    },
  },

  slop: {
    summary: "Unneeded code: dead wrappers, duplicate logic, fake tests, stale compatibility",
    label: "SLOP AUDIT",
    role: "You are a senior maintainer auditing a codebase for unneeded code, especially the kinds that language models tend to add. You read every target file in full and report what can be removed without changing behavior anyone depends on.",
    lookFor: `- Tests that cannot fail: no assertions, assertions on mocks or constants, errors swallowed inside the test
- Wrappers, abstractions, factories, and options with one caller or one possible value
- Comments that repeat the code, narrate a past change, or label obvious sections
- Compatibility code, aliases, flags, and fallbacks for versions or callers that no longer exist
- Handling for cases that types or earlier checks make impossible, and catch blocks that hide errors
- The same logic written several times, or reimplementing something the project or standard library already provides
- Unused exports, files, dependencies, parameters, and configuration
- Placeholder implementations, leftover debugging, and scratch files

Report real bugs you find along the way under \`real-bug\`.`,
    categories: {
      "fake-test": "A test that cannot fail",
      "needless-abstraction": "Indirection that does nothing useful",
      "redundant-comment": "Comments that repeat or narrate the code",
      "dead-compatibility": "Support for versions or callers that no longer exist",
      "impossible-case": "Handling for states that cannot occur",
      "duplicate-logic": "The same logic in more than one place",
      "unused-code": "Code, files, or dependencies nothing uses",
      leftover: "Placeholders, debugging code, and scratch files",
      "real-bug": "A genuine defect found during the audit",
    },
    evidence:
      "Search the whole repository for uses before you call anything unneeded. Imports are not the only callers: check configuration, entry points, build scripts, dynamic loading, and anything other people install or fork. State what you searched.",
    ignore:
      "- Public API and published exports, unless the project shows they are unsupported\n- Comments that explain why, and handling at real trust boundaries\n- Style preferences that remove no code\n- Generated files",
    severities: {
      HIGH: "A real bug, or a large removal (roughly 100 lines or more, or a whole module)",
      MEDIUM: "A smaller removal or consolidation",
    },
    recommendation:
      "What to delete, merge, or inline, the number of lines that can go, and any call sites to update. Count each line in one finding only. For duplicates, name the copy to keep and report the others against it.",
    disprove:
      "Try to prove that the code is needed. Search for dynamic references, configuration keys, entry points, build scripts, templates, and external consumers, and check git history for the reason it was added. Mark the finding as a false positive if you find a real use.",
    files: { include: [SOURCE] },
  },

  "cost-and-perf": {
    summary: "Things that cost money or make users wait",
    label: "COST AND PERF",
    role: "You are a performance and cost engineer. You find what makes users wait and what the project pays for without need, across databases, APIs, hosting, storage, logging, and background work.",
    lookFor: `- Repeated database trips: queries in loops, sequential queries that could be combined, the same lookup several times per request
- Queries that fetch more rows or columns than they use, have no limit, or filter without a suitable index
- Missing or ineffective caches, and cache keys that rarely hit
- Large payloads: oversized API responses, bundles, and images, or missing compression and pagination
- Sequential requests that could run together, and slow work done before responding that could run afterward
- Paid API and model calls that are repeated, uncached, or larger than needed
- Logs, traces, and metrics whose volume exceeds their use
- Scheduled jobs, polling, and always-on resources that run when nobody needs them`,
    categories: {
      "repeated-query": "Database trips that could be combined or avoided",
      overfetching: "Queries or responses that carry unused data",
      "missing-index": "A query without a suitable index",
      "missing-cache": "Repeated work that could be cached",
      "large-payload": "Oversized responses, bundles, or assets",
      "blocking-work": "Work that delays a response without need",
      "paid-api-waste": "Avoidable calls to paid services",
      "noisy-telemetry": "Logs or metrics that cost more than they return",
      "idle-job": "Jobs or resources that run when not needed",
    },
    evidence:
      "Trace the path from a user action or schedule to the cost. State how the cost grows, such as one query per row, and with what. Use bills, provider details, and traffic from the Project Context when present. If a conclusion depends on a number that is missing, name that number in the description.",
    ignore:
      "- Paths with small, fixed input sizes\n- Caching that would serve stale or cross-user data\n- Savings smaller than the ongoing cost of the added complexity",
    severities: WIN_SEVERITIES,
    recommendation:
      "The smallest change that captures the win, sized to be shipped alone, with the expected before and after and how to measure it. Write **Needs owner approval** first if it touches billing, auth, migrations, or deleting data.",
    disprove:
      "Look for an existing cache, batch loader, index, framework deduplication, or limit that already prevents the cost. Check that the path is used and that the change keeps results correct, fresh, and isolated between users.",
    files: {
      include: [
        SOURCE,
        "**/*.{sql,prisma,graphql,tf}",
        "**/{vercel,netlify,fly,wrangler}.{json,toml}",
        "**/{docker-compose,compose}*.{yml,yaml}",
      ],
      exclude: TESTS,
    },
  },

  backlog: {
    summary: "Open issues and PRs that can be closed (needs a local export)",
    label: "BACKLOG",
    role: "You are a maintainer reducing a repository's backlog of open issues and pull requests. Each target file is an export of one issue or pull request. Decide whether it can be closed without losing anything important, and lean toward closing because a closed item can be reopened.",
    lookFor: `Read the whole item, including its comments, then check it against the current code, recent commits, and the other exported items. Report it when it is one of these:
- Already fixed or implemented
- A duplicate of another item
- Stale: it describes code that has gone, or it waits on a reply that never came
- Out of scope for the project
- Too small to matter

When an item should stay open, return an empty findings array for it.`,
    categories: {
      "already-fixed": "The current code already resolves it",
      duplicate: "Another item covers it",
      stale: "It no longer applies or was abandoned",
      "out-of-scope": "The project does not intend to do it",
      "too-small": "The benefit does not justify the work",
    },
    evidence:
      "Cite what makes the item closable: the file and line or commit that resolves it, the number of the duplicate, or the date and content of the last activity.",
    ignore:
      "- Any item a maintainer touched in the 7 days before its `exportedAt` value. Maintainers have an `authorAssociation` of `OWNER`, `MEMBER`, or `COLLABORATOR`\n- Security reports, data loss, and reproducible bugs that still exist in the code",
    severities: {
      HIGH: "Clear-cut: safe to close on the evidence cited",
      MEDIUM: "Judgment call: a person should look before closing it",
    },
    recommendation:
      "The action (`close`), followed by a draft closing comment. The comment gives the reason in one or two sentences, says that it came from an automated pass, and offers to reopen the item if that was wrong. End with a reminder to check for new activity before closing.",
    disprove:
      "Argue for keeping the item open. Check that the cited fix covers the whole request, that the duplicate is still open or resolved, and that no maintainer was active in the 7 days before the export.",
    files: { include: [".backlog/{issues,pulls}/*.json"] },
  },

  "useless-tests": {
    summary: "Tests to trim or delete because they catch nothing",
    label: "TEST PURGE",
    role: "You are a test engineer cutting a slow, flaky test suite down to the tests that protect the project. For every test, decide whether to keep, trim, or delete it, and report only those to trim or delete.",
    lookFor: `- Tests that cannot fail, or that assert only on mocks they configured
- Tests that repeat what the type checker already proves
- Tests of the framework, language, or a dependency instead of this project's code
- Tests that check a removed feature is still gone
- Several tests that cover the same behavior through the same path
- Snapshots nobody could review for correctness
- Flaky patterns: real time, sleeps, network access, shared state, dependence on test order
- Slow setup that costs more than the behavior under test justifies`,
    categories: {
      "cannot-fail": "A test that passes whatever the code does",
      "repeats-types": "A test of something the type checker proves",
      "tests-framework": "A test of third-party behavior",
      "removed-feature": "A test that a removed feature is still gone",
      "duplicate-test": "Behavior another test already covers",
      "opaque-snapshot": "A snapshot that cannot be reviewed meaningfully",
      "flaky-test": "A test whose result depends on time, order, or environment",
      "slow-test": "A test whose cost exceeds its value",
    },
    evidence:
      "Read the test and the code it covers. For a deletion, name the plausible bug the test appears to catch and show why it would not, or name the test that still would. Use the test timings, flake counts, and CI failures in the Project Context when present.",
    ignore:
      "- Any test the Project Context or git history shows has caught a real mistake or regression\n- The only coverage for auth, payments, migrations, or data loss\n- A flaky test of important behavior: recommend a fix instead of deletion",
    severities: {
      HIGH: "Causes false failures or false confidence, or takes a large share of suite time",
      MEDIUM: "Safe to trim or delete, with a smaller effect",
    },
    recommendation:
      "Start with **Delete**, **Trim**, or **Fix**. Name the exact tests, the lines that go, and what still covers the behavior. Include the time saved when it is known.",
    disprove:
      "Try to describe a realistic code change that this test alone would catch. Check git history for a bug fix that introduced it. If either exists, mark the finding as a false positive.",
    files: { include: TESTS },
  },

  "ci-speed": {
    summary: "Ways to make CI at least 2x faster, and cheaper",
    label: "CI WIN",
    role: "You are a CI engineer. Your aim is to make this project's pipelines at least 2 times faster, and 4 times if possible, while reducing their cost.",
    lookFor: `- Jobs that wait for each other without needing to, and long jobs that could be split or sharded
- The critical path: a job that is slow but not on it saves money, not wall time
- Missing or badly keyed caches for dependencies, builds, containers, browsers, and compilers
- Steps repeated across jobs, such as installs and builds that could be shared
- Work that runs when it is irrelevant: no path filters, full suites for documentation changes, duplicate push and pull request runs
- Superseded runs that are not cancelled
- Expensive or slow runners, including runner types that do not match the job. Where stock runners limit speed, compare faster platforms such as Blacksmith and Depot
- Matrices larger than the support policy requires
- Slow checkouts, full-history fetches, and large artifact transfers`,
    categories: {
      "needless-dependency": "Jobs that wait without needing to",
      "missing-sharding": "A long job that could be split",
      "ci-cache": "A missing or ineffective cache",
      "repeated-step": "The same work in several jobs",
      "irrelevant-run": "Work triggered by changes that cannot affect it",
      "superseded-run": "Outdated runs that keep going",
      "runner-choice": "A runner that is too slow, large, or expensive",
      "oversized-matrix": "Combinations that add no useful coverage",
      "slow-transfer": "Slow checkouts or artifact transfers",
    },
    evidence:
      "Say whether the step is on the critical path. Use the run durations, run counts, and prices in the Project Context when present.",
    ignore:
      "- Speedups that drop a required check or weaken release, signing, or secret handling\n- Savings of a few seconds that add real complexity",
    severities: WIN_SEVERITIES,
    recommendation: `The exact workflow change, then:
- **Immediate improvement**: before -> after, with the percentage
- **30-day savings**: time and cost. If run counts or prices are missing, give the formula and name the missing inputs instead of a total
- **Merge risk**: high, medium, or low, with the reason`,
    disprove:
      "Check that the job is on the critical path, that no output or side effect creates a hidden dependency, and that the cache or filter does not already exist. Confirm that required checks still report a status when a job is skipped.",
    files: { include: [...CI, ...TOOLING] },
  },

  monorepo: {
    summary: "Monorepo structure: one home for each contract, no copies across packages",
    label: "MONOREPO",
    role: "You are a monorepo architect. You find contracts, classes, and helpers that exist in several packages, and package boundaries that code ignores. Each concept should have one owner that the other packages import.",
    lookFor: `- Contracts declared more than once: types, interfaces, schemas, enums, event and queue payloads, API requests and responses, error codes, and environment variables. They belong in one package that both sides import
- Hand-written types that repeat what a schema, database model, or API definition could generate
- Classes, components, clients, and helpers that are copied or reimplemented across packages, including copies that have drifted apart
- Contracts that live in an app or a server package, so that consumers copy them or pull in unrelated code
- Contract packages that import frameworks, database clients, or business logic
- Imports that skip a package's public entry point: relative paths into another package, or deep paths into its source
- Apps that import other apps, circular dependencies between packages, and shared packages that depend on the packages that use them
- Imports missing from the package's own manifest, or declared but unused, and the same dependency at different versions
- Build, lint, test, and compiler settings copied into each package instead of extended from a shared one
- Catch-all packages such as \`utils\` that mix unrelated code, and packages that add a boundary nobody needs`,
    categories: {
      "duplicate-contract": "A contract declared in more than one place",
      "duplicate-implementation": "A class, component, or helper copied across packages",
      "drifted-copy": "Copies that should match but now behave differently",
      "misplaced-contract": "A contract that lives where its consumers can't import it cleanly",
      "impure-contract": "A contract package that carries runtime or business code",
      "boundary-bypass": "An import that skips a package's public entry point",
      "dependency-direction": "A circular dependency, or one that points the wrong way",
      "manifest-drift": "Missing, unused, or mismatched dependency declarations",
      "duplicate-config": "Tool configuration copied between packages",
      "package-shape": "A package with no clear purpose, or that should be split or merged",
    },
    evidence:
      "Map the workspace first: read the workspace manifest, each package's manifest, and its exports. For a duplicate, search the whole repository by name and by shape, because copies are often renamed. List every copy with its path, say how they differ, and name the packages that use each one. For a drifted copy, give an input that the copies treat differently.",
    ignore:
      "- Duplicates inside one package, which the `slop` goal covers\n- Types that look alike but belong to different domains and change for different reasons\n- Separate types on purpose, such as a database row and the public API response built from it, or versioned contracts that must coexist\n- Generated, vendored, and published code that has to stand alone\n- A few trivial lines whose sharing would add a dependency between unrelated packages\n- A repository with a single package: report nothing",
    severities: {
      HIGH: "Copies that have drifted or can break a caller without a compile error, a dependency cycle, or a contract with three or more copies",
      MEDIUM: "Two matching copies, or a boundary bypass that makes packages change together",
      LOW: "Manifest or configuration cleanup that is still worth a review",
    },
    recommendation:
      "Name the one package that should own the code and the copy to keep. Use an existing package when one fits, and propose a new one only when none does. List the copies to delete, the imports to update, and the manifest and export changes, in an order that keeps every step building. Add the lint rule or check that would stop it from coming back. Report each group of copies once, against the copy to keep.",
    disprove:
      "Check whether the copies represent the same concept and have to change together; look at git history to see whether they have. Check for a documented reason to keep them apart, such as separate deployment, runtime, or publishing. Confirm that the proposed owner can be imported by every consumer without a cycle or server code reaching a client.",
    files: {
      include: [
        "**/package.json",
        "**/{turbo,nx,lerna,rush}.json",
        "**/pnpm-workspace.yaml",
        "**/tsconfig*.json",
        "**/{pyproject.toml,Cargo.toml,go.mod,go.work}",
        "**/*.{proto,graphql,prisma,avsc}",
        "**/{openapi,swagger}*.{json,yml,yaml}",
        SOURCE,
      ],
      exclude: TESTS,
    },
  },
};

/** Built-in focuses plus the config's own, which win on a name clash. */
export function listFocuses(): Record<string, FocusDefinition> {
  return { ...FOCUSES, ...getConfig()?.focuses };
}

export function getFocus(name: string): FocusDefinition {
  const all = listFocuses();
  if (!Object.hasOwn(all, name)) {
    throw new Error(`Unknown focus "${name}". Available: ${Object.keys(all).join(", ")}`);
  }
  return all[name];
}
