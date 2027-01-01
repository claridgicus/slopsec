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
  slopsec/              Publishable package: bundled CLI + the `slopsec/config` sub-export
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

### Run a checkout

Build the bundle once, then run it from any repository:

```bash
pnpm bundle
cd /path/to/project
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

## Releasing

slopsec follows [semantic versioning](https://semver.org). Choose the version
bump by what changes for users:

| Bump | When |
|---|---|
| `patch` | Fixes that don't change how anyone uses slopsec |
| `minor` | New features. Before 1.0.0, also breaking changes |
| `major` | Breaking changes, from 1.0.0 on |

A breaking change removes or renames a command, option, config field, or
`slopsec/config` export, or makes existing `.slopsec/` data unreadable. Mark its
commit with `!`, as in `feat!: remove the gateway route`.

1. Run the **Bump slopsec version** workflow from the Actions tab and choose the
   bump. It opens a pull request.
2. Merge the pull request when CI passes.
3. Run the **Release** workflow. It validates the package, publishes it to npm
   with provenance, and creates a GitHub release with a `v<version>` tag. It
   does nothing if npm already has that version.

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
