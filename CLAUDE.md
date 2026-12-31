# CLAUDE.md

Pointer file for Claude Code working in this repo. User-facing docs are
in [README.md](./README.md); contributor docs in
[CONTRIBUTING.md](./CONTRIBUTING.md). Read those first.

## Repo shape

```
packages/
  core/        Types, schemas, plugin contracts, config loader (defineConfig)
  scanner/     File selection and queueing
  processor/   AI agent integration (Claude Agent SDK, Codex SDK), enrich, triage, revalidate
  slopsec/      Publishable package: bundled CLI + the `slopsec/config` sub-export + the @vercel/sandbox executor
e2e/           End-to-end tests
```

## Commands

```bash
pnpm install
pnpm test          # all packages, including e2e
pnpm test:unit     # excludes e2e
pnpm -r build      # tsc across all workspaces (typecheck)
pnpm bundle        # esbuild bundle for distribution
pnpm slopsec ...    # the CLI (runs via tsx)
```

## Writing

Always use the `technical-writer` skill
([`.agents/skills/technical-writer/SKILL.md`](./.agents/skills/technical-writer/SKILL.md))
when you write or edit prose for this repo, including docs, READMEs, commit
messages, PR titles and descriptions, and issues.

## Patterns to keep in mind

- Plugin contracts live in `packages/core/src/plugin.ts`. Internals route
  through `getRegistry()` from `slopsec/config` rather than calling
  organization-specific code directly.
- The CLI auto-loads `slopsec.config.{ts,mjs,js,cjs}` from cwd upward
  (via `packages/slopsec/src/load-config.ts`, jiti).
- Review goals live in `packages/processor/src/prompt/focuses.ts`. See
  [docs/focuses.md](./docs/focuses.md).
- Goals run at the same time and share a `RunPool`
  (`packages/processor/src/run-pool.ts`). Each one owns
  `data/<projectId>--<focus>/`.
- Commands printed for users say `npx slopsec`, never `pnpm slopsec`, because
  pnpm may not be installed.
- `packages/slopsec/package.json` must not contain `workspace:` versions. Local
  workspaces install that directory with npm or Bun, which reject them.
- The prompt template lives in `packages/processor/src/prompt/`. It
  is intentionally generic. Don't add organization-specific context
  there; use `data/<projectId>--<focus>/INFO.md` or `config.json:promptAppend`.
