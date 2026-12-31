---
title: "Models"
description: "Choose Codex, Claude, or Pi for process and revalidate runs, and compare models under the same workload."
---

The defaults below are the newest models. With
[CLIProxyAPI](#cliproxyapi), slopsec asks the proxy for its newest model instead.

slopsec talks to LLMs through interchangeable agent backends:

| Backend                     | Default model         | Used by                      |
|-----------------------------|-----------------------|------------------------------|
| `codex` (default)           | `gpt-6.3-astra`       | `process`, `revalidate`      |
| `claude`                    | `claude-opus-5-6`     | `process`, `revalidate`      |
| `pi`                        | `zai/glm-5.2`        | `process`, `revalidate` |
| `claude` (triage)           | `claude-sonnet-5-6`   | `triage` (Claude-only)       |

## CLIProxyAPI

By default, slopsec sends model calls to
[CLIProxyAPI](https://github.com/router-for-me/CLIProxyAPI) at
`http://127.0.0.1:8317`. The proxy holds the provider logins, so slopsec needs no
API key and no Vercel project.

To choose a model, run this command in your `.slopsec/` workspace:

```bash
npx slopsec models
```

It lists the models the proxy offers right now, newest first, and asks for a
model and a thinking level. The choice is saved to `slopsec.config.ts` and applies
to later `process` and `revalidate` runs. The first `slopsec init` asks the same
question. `triage` always uses its own Claude model.

The list is grouped by the agent that runs each model: Claude models use
`claude`, GPT models use `codex`, and everything else uses `pi`. Pi can run any
of them, so `slopsec models --agent pi` shows the full list. Image models are left
out.

| Option | Result |
|---|---|
| `--list` | Print the models without changing anything |
| `--json` | Print the models as JSON |
| `--agent <type>` | Show only the models for one agent |
| `--ai-base-url <url>` | Use a proxy at another address |
| `--ai-api-key-env <name>` | Read the proxy key from this variable |

If your proxy requires a key, set `CLIPROXY_API_KEY` to one of the `api-keys` in
its config.

If you don't choose a model, slopsec uses the newest one the proxy offers for the
agent: the newest Opus for `claude`, or the newest GPT for `codex`.
`slopsec init --yes` does the same and starts with Claude.

With this route, `--model-profile` only picks benchmarked models that the proxy
offers. `best` takes the highest score whatever it costs.

Two limits apply:

- `sandbox` commands stop with an error, because the remote VMs can't reach a
  proxy on your machine.
- Gemini models from an Antigravity login fail under Pi with HTTP 429,
  "Resource has been exhausted". Google's backend rejects requests that carry
  Pi's system prompt, even when the account has quota left.

## Recommended models on other routes

On the Vercel AI Gateway and API key routes, setup recommends five benchmark-backed combinations:
GPT-5.6 Sol, Claude Opus 5, Kimi K3, Grok 4.5, and the current DeepSeek entry.
Slopsec fetches the latest score, reasoning level, harness, and total run cost
from [DeepSecBench](https://vercel.com/ai-gateway/leaderboards/deepsecbench/results.json),
then displays cost relative to the cheapest recommendation. DeepSecBench measures security review,
so treat its scores as a rough guide to how well a model reads code. A bundled snapshot
keeps onboarding usable offline and is visibly marked as cached. You can also
paste any custom model slug.

Choose the backend/model non-interactively so the project
summary and the first review use the same pair:

```bash
slopsec init --agent codex --model gpt-6.3-astra
```

For benchmark-backed headless selection, use a profile:

| Profile | Selection rule |
|---|---|
| `best` | Highest compatible DeepSecBench score |
| `value` | Highest score whose run cost is at most 2.5× the cheapest recommendation |
| `budget` | Cheapest compatible recommended combination |

```bash
slopsec init --yes --model-profile value --output jsonl
```

Direct OpenAI and Anthropic credentials automatically restrict profiles to a
compatible Codex or Claude harness; custom routes restrict them to Pi.

With `--model-auth gateway`, the built-in backends use Vercel AI Gateway through
the linked workspace's OIDC credential. The model credential route is independent of the
Vercel/Sandbox project link and is persisted as non-secret `ai` config. Direct
OpenAI/Anthropic and custom Pi routes are documented in
[vercel-setup](vercel-setup.md).

There is also a `local` route (`--model-auth local`, or "Use local
subscriptions" in the interactive prompt) for machines where the `claude` or
`codex` CLI is already logged in. It configures no credential at all and
disables the env-var preflight checks — the machine-wide login is used
directly. Sandbox commands are the exception: they must broker a real token,
so they still require `AI_GATEWAY_API_KEY` (or an equivalent key).

## CLI selection

```bash
# Codex (default backend), default model:
npx slopsec process --project-id my-app

# Claude with a specific model:
npx slopsec process --project-id my-app --agent claude --model claude-sonnet-5-6

# Codex backend, default model:
npx slopsec process --project-id my-app --agent codex

# Codex backend, specific model:
npx slopsec process --project-id my-app --agent codex --model gpt-5.4

# Pi backend through Vercel AI Gateway, default model:
npx slopsec process --project-id my-app --agent pi

# Pi with an AI SDK / AI Gateway style model id:
npx slopsec process --project-id my-app --agent pi --model zai/glm-5.2

# Triage uses Claude; pass a cheaper model if you want:
npx slopsec triage --project-id my-app --model claude-haiku-4-5
```

`--agent`, `--model`, and `--thinking-level` are also accepted on `setup` and
`revalidate`. Setup persists the interactive choice as `defaultAgent`,
`defaultModel`, and `defaultThinkingLevel`, checkpoints the exact combination,
and invalidates affected phases when it changes.

## Thinking level

`process` and `revalidate` accept `--thinking-level` to control how much
reasoning effort the agent spends per batch:

```bash
npx slopsec process --project-id my-app --thinking-level high
```

Accepted values: `minimal`, `low`, `medium`, `high`, `xhigh`. The
default is `xhigh`. Choose a lower level for a cheaper run.

The flag maps onto each backend's native dial:

| Backend  | Setting                                     |
|----------|---------------------------------------------|
| `codex`  | model reasoning effort (`minimal`–`xhigh`)  |
| `pi`     | thinking level (`minimal`–`xhigh`)          |
| `claude` | adaptive-thinking effort (`minimal` → `low`, `xhigh` → `max`) |

It applies to the main investigation/revalidation runs only.
Special-purpose follow-up calls (the refusal report, JSON repair) keep
their own fixed, cheap settings regardless of the flag.

Like other subcommand flags, it passes through sandbox mode unchanged:

```bash
npx slopsec sandbox process --project-id my-app --sandboxes 30 --thinking-level high
```

## Turn limit

`--max-turns` caps how many model turns the `claude` and `pi` agents take on one
batch. The default is 150. A batch that reaches the limit fails, and the next run
picks its files up again. `codex` ignores the flag.

## Why these defaults

### Claude Opus for `process` and `revalidate`

A review traces calls across files and decides whether a change is safe. Stronger
reasoning models report fewer findings that don't hold up. If cost matters more,
choose Claude Sonnet.

### The newest GPT for the Codex backend

Codex is the OpenAI-flavored agent loop: grep-heavy, fast, runs in a
strict read-only sandbox. Older GPT models are fine for follow-up
reinvestigation passes. A ChatGPT login only accepts current models, so an old
name such as `gpt-5.5` fails there.

### Pi for alternate harness runs

Pi uses `@earendil-works/pi-coding-agent` with read-only tools
(`read`, `grep`, `find`, `ls`) and the same slopsec prompt/schema as the
other backends. Its default model is GLM 5.2 through Vercel AI Gateway:

```bash
AI_GATEWAY_API_KEY=vck_...
npx slopsec process --project-id my-app --agent pi
```

Normal setup pulls and uses the exact linked workspace's OIDC credential.

For OpenAI-compatible gateways such as Martian, select and persist a custom
route during setup:

```bash
MARTIAN_API_KEY=...
npx slopsec setup --project-id my-app \
  --agent pi \
  --model openai/gpt-5.5 \
  --model-auth custom \
  --ai-provider martian \
  --ai-base-url https://api.withmartian.com/v1 \
  --ai-api-key-env MARTIAN_API_KEY \
  --ai-credential-header authorization:bearer
```

Later `process`, `revalidate`, and Sandbox commands resolve the persisted
route. Per-command `--ai-provider`, `--ai-base-url`, `--ai-api-key-env`, and
repeatable `--ai-header name=value` remain available as Pi runtime overrides.

### Claude Sonnet for `triage`

Triage buckets findings into P0/P1/P2/skip without re-reading the code.
It just looks at the finding text. That's a cheap task; Opus is
overkill. Sonnet keeps `triage` at ~1¢/finding.

## Refusals

Models sometimes refuse to review a file. After every batch, slopsec asks the
agent whether it skipped or declined anything:

> Looking back at the investigation: was there anything you declined
> to fully analyze, refused to look at, or skipped because the content
> or the task felt uncomfortable or out of scope?

The agent answers in a structured JSON shape (see `parseRefusalReport`
in `packages/processor/src/agents/shared.ts`). If `refused: true`, the
batch gets a `refusal` record in run metadata, the per-batch log line
shows a ⚠️ `refusal` marker, and the `refusal` field on the FileRecord
sticks around for audit. No silent skips.

Files in a refused batch stay `pending`, and revalidation keeps the original
verdict. Run the command again, or use another agent.

If one file is refused repeatedly, add it to `ignorePaths` in `config.json`, or
run it alone with `--batch-size 1`.

## New models

Pass a new identifier to `--model`. slopsec sends it to the provider unchanged:

```bash
npx slopsec process --project-id my-app --agent codex --model <new-model>
```

Claude reports its own cost. For a new Codex model, add its price to
`MODEL_PRICING_USD_PER_M_TOKENS` in
`packages/processor/src/agents/codex-sdk.ts`. Without it, the run works but
shows no cost.

To compare a new model with earlier results, run `process --reinvestigate <N>`.
The earlier analyses stay in `analysisHistory`.
