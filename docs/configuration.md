---
title: "Configuration reference"
description: "Configure projects, focuses, agents, ownership, and runtime environment values in slopsec.config.ts."
---

slopsec reads `slopsec.config.{ts,mjs,js,cjs}` from the current working
directory, walking up. The CLI inherits whatever the file declares.

```ts
import { defineConfig } from "slopsec/config";
import myPlugin from "@my-org/slopsec-plugin-foo";

export default defineConfig({
  ai: { mode: "proxy", provider: "cliproxy", baseUrl: "http://127.0.0.1:8317" },
  projects: [
    { id: "my-app", root: "../my-app" },
    { id: "service", root: "../service", githubUrl: "https://github.com/me/service/blob/main" },
  ],
  plugins: [myPlugin()],
});
```

For a longer example with a custom focus, `promptAppend`, and `priorityPaths`,
see [`samples/webapp/slopsec.config.ts`](https://github.com/claridgicus/slopsec/blob/main/samples/webapp/slopsec.config.ts).

## Top-level fields

| Field | Type | Purpose |
|---|---|---|
| `projects` | `ProjectDeclaration[]` | The codebases slopsec knows about. |
| `plugins` | `SlopsecPlugin[]` | Loaded in order; later plugins override single-slot capabilities. |
| `focuses` | `Record<string, FocusDefinition>` | Custom review goals. See [focuses](focuses.md#define-your-own). |
| `defaultFocus` | `string` | Used when `--focus` is omitted: one name, several separated by commas, or `all`. `init` saves your choice here. |
| `defaultAgent` | `string` | Default `--agent` value (`codex`, `claude`, or `pi`). See [models](models.md). |
| `defaultModel` | `string` | Default `--model` value selected during setup. |
| `defaultThinkingLevel` | `string` | Default reasoning effort (`minimal` through `xhigh`) selected during setup. |
| `ai` | `ModelRoute` | Non-secret model credential route selected and verified by setup. |
| `dataDir` | `string` | Where slopsec keeps its results. A relative path starts at the config file. Defaults to `./data`. The generated `.gitignore` only covers `data/`, so ignore another directory yourself. |

Setup marks the lines it writes with a `// <slopsec:...>` comment and updates
only those. It leaves a setting you wrote yourself alone, and warns when a run
used a different value.

## Model route

One-shot setup persists how later AI commands should find their credential,
never the credential value itself.

```ts
// Default: CLIProxyAPI on this machine. apiKeyEnv is optional
ai: { mode: "proxy", provider: "cliproxy", baseUrl: "http://127.0.0.1:8317" }

// Vercel AI Gateway: linked-project OIDC or AI_GATEWAY_API_KEY
ai: { mode: "gateway", provider: "vercel" }

// User-owned OpenAI key; MY_OPENAI_KEY must exist at runtime
ai: {
  mode: "direct",
  provider: "openai",
  apiKeyEnv: "MY_OPENAI_KEY",
  baseUrl: "https://api.openai.com/v1",
}

// Pi-only custom provider
ai: {
  mode: "custom",
  provider: "martian",
  apiKeyEnv: "MARTIAN_KEY",
  baseUrl: "https://api.martian.example/v1",
  credentialHeader: { name: "x-api-key", scheme: "raw" },
}
```

`process`, `revalidate`, `setup`, and Sandbox orchestration resolve this
route in each fresh process. Explicit per-command Pi provider flags take
precedence. Run `slopsec models` to choose another CLIProxyAPI model, or
`slopsec setup --model-auth …` to change and verify the route
instead of hand-editing it.

## ProjectDeclaration

| Field | Type | Required | Purpose |
|---|---|---|---|
| `id` | `string` | yes | Used as `--project-id` and the data directory name (`data/<id>/`). |
| `root` | `string` | yes | Absolute or relative path to the codebase. |
| `githubUrl` | `string` | no | `https://github.com/owner/repo/blob/branch` — used in exports for clickable links. Auto-detected from `git remote` when omitted. slopsec removes any credentials in the URL. |
| `infoMarkdown` | `string` | no | Repo context injected into AI prompts. Used instead of `INFO.md`, for every focus. |
| `promptAppend` | `string` | no | Free-form text appended to the system prompt for this project. |
| `priorityPaths` | `string[]` | no | Path prefixes to process first. |

## INFO.md

slopsec adds `infoMarkdown` to the prompts for `process`, `triage`, and
`revalidate`. If it isn't set, slopsec uses `INFO.md` from the focus's data
directory, `data/<id>--<focus>/`. `init` writes that file. Describe what the
codebase does, how it runs, and any measurements the agent can't see. See
[supply measurements](focuses.md#supply-measurements).

## Plugin order

Plugins are evaluated in array order:

```ts
plugins: [genericPlugin(), orgPlugin()]
```

For `notifiers` and `agents`: additive — both plugins'
contributions are registered.

For `ownership`, `people`, `executor`: last-write-wins — `orgPlugin()`'s
provider replaces `genericPlugin()`'s.

## Per-project config files

You can also set these fields in `data/<id>/config.json`:

```json
{
  "priorityPaths": ["app/api/", "lib/"],
  "promptAppend": "The booking flow handles most of the traffic.",
  "ignorePaths": ["**/legacy/**"]
}
```

slopsec copies the file to `data/<id>--<focus>/` the first time you scan for a
focus. After that, edit the focus's copy. If a field is also on the project
declaration, the file wins. A file that isn't valid JSON stops the command with an
error.

## Environment variables

slopsec reads these from `.env.local` (loaded automatically by the CLI) or
from the process environment.

### Platform authentication

Normal initialization manages these automatically. Non-interactive setup
requires the complete access-token triple.

| Var | Purpose |
|---|---|
| `VERCEL_OIDC_TOKEN` | Interactive linked-project credential used by Gateway and Sandbox. Stored in `.env.local` by setup. |
| `VERCEL_TOKEN` | Non-interactive Vercel access token. |
| `VERCEL_TEAM_ID` | Non-interactive team paired with `VERCEL_TOKEN`. |
| `VERCEL_PROJECT_ID` | Non-interactive project paired with `VERCEL_TOKEN`. |

### Model authentication

| Var | Used by | Purpose |
|---|---|---|
| `CLIPROXY_API_KEY` | CLIProxyAPI route | Key for the proxy. Only needed if the proxy requires one. |
| `AI_GATEWAY_API_KEY` | Gateway route | Optional long-lived alternative to linked-project OIDC. Expanded for the selected agent. |
| `ANTHROPIC_AUTH_TOKEN` | `process`, `revalidate`, `triage` (Claude backend) | API token for the Claude Agent SDK. AI Gateway-issued or Anthropic-issued. Set this if you don't use `AI_GATEWAY_API_KEY`. |
| `ANTHROPIC_BASE_URL` | same | Default (when `AI_GATEWAY_API_KEY` is set): `https://ai-gateway.vercel.sh`. Set to `https://api.anthropic.com` for direct Anthropic. |
| `<ai.apiKeyEnv>` | Direct/custom route | User-chosen variable containing the provider credential. The name is stored in config; the value comes from `.env.local` or the process. |

### Optional

| Var | Used by | Purpose |
|---|---|---|
| `OPENAI_API_KEY` | `--agent codex`, `--agent pi --model openai/...` | Codex SDK token or Pi OpenAI-provider token. Unset is fine if `AI_GATEWAY_API_KEY` is set. |
| `OPENAI_BASE_URL` | `--agent codex` | Default (when `AI_GATEWAY_API_KEY` is set): `https://ai-gateway.vercel.sh/v1`. |
| `PI_CODING_AGENT_DIR` | `--agent pi` | Optional Pi config/auth directory. Defaults to `~/.pi/agent`; local non-sandbox runs can reuse `auth.json` there. |
| `SLOPSEC_AGENT_DEBUG` | both backends | Set to `1` to enable verbose agent logging. |
| `SLOPSEC_DATA_ROOT` | core | Override the data directory location. Takes precedence over `dataDir` in the config. |
| `SLOPSEC_CONTENT_FILTER_PAUSE_MS` | `process`, `revalidate` | Pause before new batches and retries start after a provider content filter blocks a turn. Default `30000`. Each further block within 10 minutes doubles the pause, and the actual pause varies by ±25%. |
| `SLOPSEC_CONTENT_FILTER_MAX_PAUSE_MS` | `process`, `revalidate` | Upper limit for that pause. Default `300000` (5 minutes). |
| `SLOPSEC_LOCK_HEARTBEAT_MS` | `process` | How often a run renews the locks on files it still holds, so pauses and retries don't let them pass the 1-hour stale-lock limit. Default `300000` (5 minutes). |
| `SLOPSEC_CONTENT_FILTER_CHUNK` | `process` | Size of the groups a blocked batch is retried in. Default `5`. A group that's blocked again is retried one file at a time, and a file blocked on both of its attempts is marked `error` so a later run picks it up. |

### Plugin-specific

Each plugin documents its own env vars in its README.

## Project-config gating example

For a monorepo where most projects shouldn't get an organization plugin:

```ts
const projectId = process.argv[process.argv.indexOf("--project-id") + 1];
const isInternal = projectId?.startsWith("internal-") ?? false;

export default defineConfig({
  projects: [
    { id: "internal-api", root: "../api" },
    { id: "open-source-app", root: "../app" },
  ],
  plugins: isInternal ? [orgPlugin()] : [],
});
```

The config file is real TypeScript. Any logic at module-load time works.
