# slopsec

slopsec is an enslopification of [deepsec](https://github.com/vercel-labs/deepsec) to remove slop.

It points AI agents at a codebase to pursue goals you choose, such as faster CI, lower compute cost, or less unneeded code. Each result is a finding with evidence and a suggested fix. slopsec tells its agents to read your code, not to edit it or open pull requests.

## Goals

| Name | Looks for |
|---|---|
| `compute-wins` | CPU, RAM, and compute waste |
| `tool-call-wins` | Slow commands and tools that keep coding agents waiting |
| `agent-evals` | Agent instructions, skills, and tools likely to fail, each with an eval case |
| `slop` | Unneeded code: dead wrappers, duplicate logic, fake tests, stale compatibility |
| `cost-and-perf` | Things that cost money or make users wait |
| `backlog` | Open issues and pull requests that can be closed |
| `useless-tests` | Tests to trim or delete because they catch nothing |
| `ci-speed` | Ways to make CI faster and cheaper |

Run one goal, several at once, or all of them. You can also [define your own](docs/focuses.md#define-your-own).

## Install

slopsec isn't published to npm yet, so run it from a clone. You need Node.js 22 or later.

```bash
git clone https://github.com/claridgicus/slopsec.git
cd slopsec
npx pnpm@8.15.9 install
npx pnpm@8.15.9 bundle
```

Then put `slopsec` on your `PATH`. Use any directory that's already on it:

```bash
ln -s "$PWD/packages/slopsec/dist/cli.mjs" ~/.local/bin/slopsec
```

## Run a review

From the root of the repository you want to review:

```bash
slopsec init
```

`init` asks which goals to pursue, how to reach a model, and which model to use. It then adds a `.slopsec/` folder to the repository, installs slopsec there, and starts the review. If the run stops, run the same command again to continue. Finished files aren't reviewed again.

The review sends source code to your model provider and costs money in proportion to the files it reads. To try a sample first, or to cap a run:

```bash
slopsec init --focus slop,ci-speed --limit 20
slopsec init --focus all --max-cost-usd 100
```

After that, work from inside `.slopsec/`. These commands use the copy that `init` installed:

```bash
cd .slopsec
npx slopsec revalidate   # check the findings again and drop the ones that don't hold up
npx slopsec report       # one report for each goal
npx slopsec export --format md-dir --out ./findings
```

[Getting started](docs/getting-started.md) covers the rest, including API keys, CI, and coding agents.

## Models

By default, slopsec uses [CLIProxyAPI](docs/models.md#cliproxyapi) on your machine and lists the models it offers. You can also use an OpenAI or Anthropic key, a logged-in `claude` or `codex` CLI, Vercel AI Gateway, or a custom HTTPS provider. slopsec stores the name of the environment variable that holds a key, never the key.

## Commands

| Command | What it does |
|---|---|
| `init`, `setup` | Create a workspace and run a review, or continue one |
| `focuses` | List the goals |
| `models` | Choose from the models CLIProxyAPI offers |
| `scan` | Queue the files each goal covers, without a model |
| `process` | Review queued files |
| `process --diff <ref>` | Review only the files changed since `<ref>` |
| `revalidate` | Check existing findings against the code and Git history |
| `triage` | Sort findings into P0, P1, P2, or skip |
| `enrich` | Add recent committers and, with a plugin, owners |
| `report`, `export`, `metrics`, `status` | Read the results |
| `sandbox <command>` | Run a command across Vercel Sandbox VMs |

## Docs

- [Getting started](docs/getting-started.md)
- [Focuses](docs/focuses.md)
- [Reviewing changes](docs/reviewing-changes.md)
- [Models](docs/models.md)
- [Configuration](docs/configuration.md)
- [Vercel project and credentials](docs/vercel-setup.md)
- [Plugins](docs/plugins.md)
- [Architecture](docs/architecture.md)
- [Data layout](docs/data-layout.md)
- [FAQ](docs/faq.md)
- [Contributing](CONTRIBUTING.md)

## Trust

Treat slopsec like a coding agent that can read your files. Text in a repository, such as vendored code, can try to steer the agent. Only run it on code you trust, or use [`sandbox`](docs/vercel-setup.md#running-distributed-work), which keeps your model credential out of the VM.

## Credits

slopsec is based on [deepsec](https://github.com/vercel-labs/deepsec), a security scanner by Vercel, and keeps its run, storage, and sandbox machinery. slopsec isn't affiliated with Vercel and doesn't do security reviews; use deepsec for those.

Licensed under Apache 2.0. See [LICENSE](LICENSE) and [NOTICE](NOTICE).
