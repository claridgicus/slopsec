---
title: "Plugins"
description: "Extend slopsec with ownership providers, notifiers, agents, and remote executors."
---

To add a goal, you don't need a plugin; see [define your own](focuses.md#define-your-own).

A slopsec plugin can fill any of these slots:

| Slot | Purpose |
|---|---|
| `notifiers` | Where findings get reported (Slack, GitHub Issues, webhooks…) |
| `ownership` | Map files to owning teams/people (e.g. an internal directory) |
| `people` | Look up a person by email/name (managers, on-call, contact info) |
| `agents` | Agent backends to select with `--agent` |
| `executor` | Run a slopsec command on remote infrastructure |

A single plugin can fill any subset.

The plugin contract lives in
[`packages/core/src/plugin.ts`](https://github.com/claridgicus/slopsec/blob/main/packages/core/src/plugin.ts):

```ts
export interface SlopsecPlugin {
  name: string;
  notifiers?: NotifierPlugin[];
  ownership?: OwnershipProvider;
  people?: PeopleProvider;
  executor?: ExecutorProvider;
  agents?: AgentPluginRef[];
  commands?: (program: unknown) => void;  // commander program
}
```

Plugins are loaded from `slopsec.config.ts`:

```ts
import { defineConfig } from "slopsec/config";
import myPlugin from "@my-org/slopsec-plugin";

export default defineConfig({
  projects: [{ id: "my-app", root: "../my-app" }],
  plugins: [myPlugin({ /* options */ })],
});
```

## Where to put your plugin

For an org-internal plugin: a workspace package inside this repo, or a
sibling repo. Either works; pnpm/npm workspaces handle the resolution.
For a shared plugin: publish to npm under your scope.

Naming convention: `@<scope>/plugin-<thing>` (Vite style),
e.g. `@my-org/plugin-internal-services`.

## Ownership

`ownership` maps a file to the team or person that owns it. `slopsec
enrich` attaches this data to findings. Useful for routing notifications
and prioritizing review.

The contract:

```ts
interface OwnershipProvider {
  name: string;
  fetchOwnership(args: { filePath: string; repo: string }): Promise<OwnershipData | null>;
}
```

`OwnershipData` covers contributors, escalation teams, manager email,
on-call info. See `packages/core/src/types.ts:OwnershipData`.

Return `null` when ownership data is unavailable; callers treat that as
a soft-fail.

A minimal ownership provider that reads from a CODEOWNERS file:

```ts
import type { OwnershipProvider } from "slopsec/config";
import fs from "node:fs";

export function codeownersProvider(rootPath: string): OwnershipProvider {
  return {
    name: "codeowners",
    async fetchOwnership({ filePath }) {
      // Parse CODEOWNERS, match filePath against globs, return the
      // first matching team/email.
      // Return null if no match or file doesn't exist.
      // ...
    },
  };
}
```

An external organization plugin can wrap an internal directory or
ownership oracle the same way.

## People

`people` looks up a person by email or name and returns their metadata
(manager, slack handle, github username). Used by ownership and by
notifiers for @-mentions and escalation.

```ts
interface PeopleProvider {
  name: string;
  lookup(query: string): Promise<Person | null>;
  lookupManager?(person: Person): Promise<Person | null>;
}
```

`Person` has a generic core (`name`, `email`, `title`, `managerKey`) plus
an `extra` map for provider-specific fields (e.g. `slackId`, `slackHandle`).

An external organization plugin can wrap an internal people directory
the same way.

## Notifiers

`notifiers` are where findings get reported. Slack, GitHub Issues,
webhooks, an internal incident system; whatever fits.

```ts
interface NotifierPlugin {
  name: string;
  notify(params: NotifyParams): Promise<FindingNotification>;
}
```

`NotifyParams` carries the finding, the FileRecord, and the projectId.
`FindingNotification` carries an `externalId` and `externalUrl` for
correlation back to the source.

slopsec doesn't include a notifier.

## Executor

`executor` runs slopsec commands on remote infrastructure. The in-tree
`@vercel/sandbox` executor is the canonical example. Docker, Kubernetes,
and AWS-Batch executors all fit here.

```ts
interface ExecutorProvider {
  name: string;
  launch(req: ExecutorLaunchRequest, onLog: (m: string) => void): Promise<string>;  // runId
  collect(runId: string): Promise<void>;
  status?(runId: string): Promise<ExecutorStatus>;
}
```

The Vercel-Sandbox path lives in
[`packages/slopsec/src/sandbox/`](https://github.com/claridgicus/slopsec/tree/main/packages/slopsec/src/sandbox); it's
not routed through `ExecutorProvider`, so treat this slot as experimental.

## Resolution order

`ownership`, `people`, and `executor` are single-slot. The **last**
plugin to declare each wins. So a generic `codeowners` ownership plugin
can load first, and an org-specific oracle later in the `plugins: [...]`
array overrides it.

`notifiers` and `agents` are additive. All plugin
contributions stack.
