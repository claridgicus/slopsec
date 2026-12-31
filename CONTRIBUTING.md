# Contributing to slopsec

The most useful contributions are better **focuses**. A focus is an entry in
`packages/processor/src/prompt/focuses.ts`; see [docs/focuses.md](docs/focuses.md).
You can try one in your own `slopsec.config.ts` before you propose it.

## Repo layout

```
packages/
  core/                Types, schemas, plugin contracts, config loader
  scanner/             File selection and queueing
  processor/           AI agent integration (Claude SDK, Codex SDK), enrich, triage, revalidate
  slopsec/              Publishable package: bundled CLI + the `slopsec/config` sub-export + the @vercel/sandbox executor
e2e/                   End-to-end tests against the project in e2e/fixture
docs/                  User-facing documentation
samples/               Copy-paste starting points for new users
```

## Dev workflow

```bash
pnpm install
pnpm test               # all packages, including e2e
pnpm test:unit          # excludes e2e
pnpm -r build           # tsc across all workspaces (typecheck)
pnpm lint               # biome check
pnpm lint:fix           # biome check --write
pnpm knip               # unused code/dep detection
pnpm slopsec --help     # the CLI (via tsx)
```

Bundle for distribution:

```bash
pnpm bundle             # esbuild → packages/slopsec/dist/{cli,config}.mjs
pnpm test:bundle        # bundle e2e: runs the produced binary as a subprocess
```

To manually exercise unpublished onboarding end to end, build once and run
the bundle from a disposable target repository:

```bash
pnpm bundle
cd /path/to/disposable-project
node /path/to/slopsec/packages/slopsec/dist/cli.mjs init
```

When the bundle detects that it is running from a source checkout, the
generated `.slopsec/package.json` automatically uses that checkout as its
`slopsec` dependency. No pack, link, scaffold-only, or manifest editing step
is required. Re-running the same command repairs workspaces created by older
local bundles that pointed at the npm registry.

All of build, test, lint, and knip must pass before a PR is mergeable.
PRs that touch the publish surface (anything imported via `slopsec/config`)
must also pass `pnpm test:bundle`.

### Live-sandbox e2e (manual)

`e2e/pipeline-sandbox.test.ts` runs the full pipeline against a real
Vercel Sandbox, but with a stub agent inside the sandbox — exercises
bootstrap snapshot, worker spawn, file upload/download, and result
merge without spending model tokens. Gated on `SLOPSEC_E2E_LIVE_SANDBOX=1`
+ Vercel Sandbox credentials, so `pnpm test` skips it by default.

- **In CI**: trigger the
  [E2E live sandbox](.github/workflows/e2e-live-sandbox.yml) workflow
  manually from GitHub Actions. Required repo secrets: `VERCEL_TOKEN`,
  `VERCEL_TEAM_ID`, `VERCEL_PROJECT_ID`. (No AI key needed.)
- **Locally**, when working on sandbox code:
  ```bash
  VERCEL_OIDC_TOKEN=$(grep ^VERCEL_OIDC .slopsec/.env.local | cut -d= -f2) \
  SLOPSEC_E2E_LIVE_SANDBOX=1 \
    pnpm exec vitest run --project e2e e2e/pipeline-sandbox.test.ts
  ```

Run it before PRs that touch `packages/slopsec/src/sandbox/`. The
stub-agent flow doesn't exercise the firewall's credential-brokering
transform (no AI traffic flows), so PRs that touch that path
specifically still warrant a one-off run with `--agent claude-agent-sdk`
+ an AI key.

## Changing a focus

1. Edit the entry in `packages/processor/src/prompt/focuses.ts`.
2. Run `pnpm slopsec scan --focus <name>` against a real repository and check
   that the number of files is reasonable.
3. Run `pnpm slopsec process --focus <name> --limit 10` and read the findings.
4. Update the table in [docs/focuses.md](docs/focuses.md) if you added a focus.

## Install a checkout in a workspace

`packages/slopsec/package.json` can't use `workspace:` versions, because npm and
Bun reject them when a `.slopsec/` workspace installs the checkout. Add the
internal packages to the root `package.json` instead.

## Style

- Match the existing code style. Lint via [Biome](https://biomejs.dev/);
  `pnpm lint:fix` auto-formats.
- Default to **no comments**. Add one only when the *why* is non-obvious
  (a hidden constraint, a subtle invariant, a workaround). Don't write
  comments that restate the code.
- Keep PRs small and single-purpose.
- If an AI coding agent writes any of your contribution's prose, including
  docs, commit messages, PR descriptions, and issues, it must use the
  [`technical-writer` skill](./.agents/skills/technical-writer/SKILL.md).

## Testing

vitest, run via `pnpm test`. Each package has its own `vitest.config.ts`;
the workspace config in `vitest.workspace.ts` glues them together.

## Security

See [SECURITY.md](SECURITY.md) to report a vulnerability.
