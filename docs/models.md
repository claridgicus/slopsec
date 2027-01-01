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
API key.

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

Gemini models from an Antigravity login fail under Pi with HTTP 429,
"Resource has been exhausted". Google's backend rejects requests that carry
Pi's system prompt, even when the account has quota left.

## Your own API key

To call OpenAI or Anthropic directly, name the environment variable that holds
your key. slopsec saves the name in `slopsec.config.ts`, never the key:

```bash
MY_OPENAI_KEY=... slopsec init \
  --agent codex \
  --model-auth direct \
  --ai-provider openai \
  --ai-api-key-env MY_OPENAI_KEY
```

```bash
MY_ANTHROPIC_KEY=... slopsec init \
  --agent claude \
  --model-auth direct \
  --ai-provider anthropic \
  --ai-api-key-env MY_ANTHROPIC_KEY
```

Later commands read the same variable, so export it again in a new shell or put
it in `.slopsec/.env.local`. An OpenAI key doesn't work with `claude`, and an
Anthropic key doesn't work with `codex`. If you leave out `--model`, `codex` and
`claude` use the default in the table above. `pi` needs `--model`.

## Another HTTPS provider

The `pi` agent can call any provider with an OpenAI-compatible API. Give its
address and the header that carries the key:

```bash
MARTIAN_API_KEY=... slopsec init \
  --agent pi \
  --model openai/gpt-5.5 \
  --model-auth custom \
  --ai-provider martian \
  --ai-base-url https://api.withmartian.com/v1 \
  --ai-api-key-env MARTIAN_API_KEY \
  --ai-credential-header authorization:bearer
```

End the header with `:bearer` to send `Bearer <key>`, or `:raw` to send the key
alone. The address must use HTTPS and can't contain credentials.

`process` and `revalidate` use the saved route. To override it for one Pi run,
pass `--ai-provider`, `--ai-base-url`, `--ai-api-key-env`, or `--ai-header
name=value`.

## Local subscriptions

With `--model-auth local`, slopsec uses the login of the `claude` or `codex` CLI
on your machine and needs no key.

## Change the route

Run `setup` with the new options from inside `.slopsec/`:

```bash
npx slopsec setup --model-auth direct \
  --agent codex \
  --ai-provider openai \
  --ai-api-key-env MY_OPENAI_KEY
```

Without these options, `setup` keeps the saved route. If the model check fails
with HTTP 401 or 403, the key is missing, expired, or has no access to the model.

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

# Pi, with a provider/model ID:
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
other backends. Use it for models that `claude` and `codex` can't run. See
[another HTTPS provider](#another-https-provider).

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
