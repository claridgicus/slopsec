---
title: "Reviewing changes (PR mode)"
description: "Use PR mode to investigate only changed files and fail CI when new findings appear."
---

`slopsec process` can review a specific set of files, such as the files changed
in a pull request, instead of the whole repository:

```bash
npx slopsec process --focus slop,useless-tests --diff origin/main
```

This queues and reviews the files in one step, so you don't need to run `scan`.
Each focus reviews only the listed files that its globs cover, and the goals run
at the same time. If no goal covers any changed file, the command exits with
code 0.

## Flags

The file sources are mutually exclusive:

```text
--diff <ref|range>     Investigate `git diff --name-only <ref>` (e.g. origin/main, HEAD~1..HEAD)
--diff-staged          Investigate the index vs HEAD
--diff-working         Investigate uncommitted + untracked files
--files <csv>          Investigate this comma-separated path list
--files-from <path>    Read newline-delimited paths from <path> (or "-" for stdin)
```

Other options:

```text
--no-ignore            Review every listed file, even if the focus doesn't cover it
--comment-out <path>   Write a Markdown summary for a PR comment to <path> (only when there are findings)
--project-id <id>      Override the project id (auto-derived from rootPath basename otherwise)
--root <path>          Override the project root (defaults to the declared root, or cwd)
```

The usual `--agent`, `--model`, `--concurrency`, `--batch-size`,
`--max-turns`, `--thinking-level` flags work the same as in standard
mode.

## Auto-created projects

You don't need to run `slopsec init` first. When invoked with one of the
direct-mode flags, `process` will:

1. Use `--project-id` if you pass one, or the only project declared in
   `slopsec.config.ts`. The root is `--root` if you pass it, then the declared
   root. An undeclared project uses the directory of `slopsec.config.ts`, or the
   current working directory if there is no config.
2. Otherwise, derive the id from the basename of the resolved root.
3. Write `data/<id>--<focus>/project.json` if it doesn't already exist.

It never changes your `slopsec.config.ts`.

## Exit codes

| Code | Meaning |
|---|---|
| `0` | No new findings |
| `1` | At least one new finding, a failed batch, or another error |

Only new findings count. Reviewing a file again doesn't fail the build for
findings that were already recorded.

## PR comments

`--comment-out <path>` writes a markdown body summarizing the **net-new
findings** from this run — same scope as the exit-code gate. Findings
already on touched files (from earlier full scans or prior PR reviews)
aren't re-surfaced. Descriptions and recommendations are truncated
(600 / 400 chars) so a multi-finding PR doesn't blow past GitHub's
65 KiB comment limit; the full text stays in `data/<id>--<focus>/files/`.

The file is only written when there are findings, so a green run leaves
nothing on disk and your "post comment" step can short-circuit on
`if: hashFiles('comment.md') != ''`.

This workflow assumes that you committed `.slopsec/` with slopsec as a dependency
that CI can install. slopsec isn't on npm yet, so that means a package you
publish or a tarball from `npm pack` that you commit.

The runner can't reach a CLIProxyAPI on your machine, so the workflow uses an
Anthropic key. Point `ai` in `slopsec.config.ts` at it when CI runs:

```ts
ai: process.env.CI
  ? { mode: "direct", provider: "anthropic", apiKeyEnv: "ANTHROPIC_API_KEY" }
  : { mode: "proxy", provider: "cliproxy", baseUrl: "http://127.0.0.1:8317" },
```

```yaml
name: slopsec

on: pull_request

permissions:
  contents: read

jobs:
  analyze:
    if: github.event.pull_request.head.repo.full_name == github.repository
    runs-on: ubuntu-latest
    timeout-minutes: 30
    steps:
      - uses: actions/checkout@v4
        with:
          fetch-depth: 0  # need history for `git diff origin/<base>`

      - uses: actions/setup-node@v4
        with: { node-version: 24 }

      - run: npm install
        working-directory: .slopsec
      - run: npm install -g @anthropic-ai/claude-code

      - id: slopsec
        env:
          ANTHROPIC_API_KEY: ${{ secrets.ANTHROPIC_API_KEY }}
          CLAUDE_CODE_EXECUTABLE: claude
        working-directory: .slopsec
        run: |
          npx slopsec process --agent claude --focus slop,useless-tests \
            --diff origin/${{ github.event.pull_request.base.ref }} \
            --comment-out ../comment.md

      - if: always() && hashFiles('comment.md') != ''
        uses: actions/upload-artifact@v4
        with:
          name: slopsec-comment
          path: comment.md
          retention-days: 1

  comment:
    needs: analyze
    if: always() && needs.analyze.result == 'failure'
    runs-on: ubuntu-latest
    timeout-minutes: 5
    permissions:
      contents: read
      pull-requests: write
    steps:
      - id: dl
        continue-on-error: true
        uses: actions/download-artifact@v4
        with:
          name: slopsec-comment

      - if: steps.dl.outcome == 'success'
        uses: actions/github-script@v7
        with:
          script: |
            const fs = require('fs');
            github.rest.issues.createComment({
              issue_number: context.issue.number,
              owner: context.repo.owner,
              repo: context.repo.repo,
              body: fs.readFileSync('comment.md', 'utf8'),
            });
```

### How it works

- **Two-job split.** `analyze` runs PR-controlled code (the
  PR's `npm install`, their config, their source) with the model
  API key in scope but **no write permissions on the repo**.
  `comment` has `pull-requests: write` but never runs any PR code —
  it consumes only the sanitized `comment.md` artifact. A malicious
  PR can't combine "execute arbitrary code" with "write to the
  repository" in a single privileged step.
- **Same-repo-only gate.** `if: github.event.pull_request.head.repo.full_name == github.repository`
  skips fork PRs entirely. Forks already don't receive repo secrets
  under `pull_request`, so the slopsec step would just fail on
  missing credentials anyway — this gate is purely a UX cleanup
  (fork PRs show "skipped" instead of red ❌ from a doomed run).
- **`fetch-depth: 0`** — needed so `git diff origin/<base>` can
  resolve against the merge base; the default shallow clone doesn't
  have it.
- **`npm install -g @anthropic-ai/claude-code`** — the Claude Code CLI
  is what the SDK actually drives. Installing it globally + setting
  `CLAUDE_CODE_EXECUTABLE: claude` skips the SDK's bundled-binary
  resolution, which can fail on Linux under some package managers.
- **`comment.md` is uploaded only when findings exist** —
  `--comment-out` writes nothing on a green run, so the upload step's
  `hashFiles` check skips and the `comment` job downloads no
  artifact. That keeps the post-comment job a no-op when there's
  nothing to say.

### Keep the job safe

- **Don't grant `pull-requests: write` to a job that runs PR code.**
  The two-job pattern above keeps PR code in the no-write `analyze`
  job. If you're tempted to collapse them, remember that a PR can
  add arbitrary code to its own `package.json` postinstall scripts
  or to a project config file that the CLI loads — both run before
  any of your own steps.
- **Pin actions to full SHAs in production.** This example uses
  major-version tags (`@v4`) for readability. For a hardened
  deployment, swap each tag for the action's full commit SHA so a
  compromised tag can't pivot into your secret-bearing job. See
  [GitHub's hardening guide](https://docs.github.com/en/actions/security-guides/security-hardening-for-github-actions).
- **The model API key still flows through PR code.** Even with
  the job split, `analyze` has the secret in env while running
  PR-controlled `npm install`. The same-repository gate is
  what prevents an outside contributor from reading it. If you want
  defense-in-depth, run `analyze` only after a label is applied
  (e.g. `if: contains(github.event.pull_request.labels.*.name, 'review-ok')`).

## Cost notes

Wide diffs are expensive — each file is reviewed once for each goal. For
PRs against `main`, scope to the merge base (`origin/main`), not the
entire branch ancestry. If a touched file isn't worth investigating
(generated code, fixtures), add it to your existing ignore patterns or
drop it via a custom `--files-from` script:

```bash
git diff --name-only origin/main \
  | grep -v '^generated/' \
  | npx slopsec process --focus slop --files-from -
```

## When to use a full review instead

Use `scan` and `process` for the first review of a repository, and `revalidate`
to check findings you already have.
