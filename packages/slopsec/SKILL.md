---
name: slopsec-docs
description: Use and configure slopsec, which reviews a codebase for chosen goals and suggests fixes. Activates when the user asks how to set up, run, configure, resume, or extend slopsec.
---

# slopsec documentation

Read the relevant page before you answer. Options and defaults change between versions, so quote the page instead of relying on memory.

The pages are in `node_modules/slopsec/dist/docs/` in a `.slopsec/` workspace, or in `docs/` in a clone of the slopsec repository.

| Question | Page |
|---|---|
| How do I set up, run, or resume a review? | `getting-started.md` |
| What can it look for? How do I add a goal? | `focuses.md` |
| How do I review a pull request or a diff? | `reviewing-changes.md` |
| Which model or agent should I use? | `models.md` |
| What goes in `slopsec.config.ts`? | `configuration.md` and `../samples/webapp/slopsec.config.ts` |
| How do Vercel, Sandbox, and my own keys work? | `vercel-setup.md` |
| How do I write a plugin? | `plugins.md` |
| How does it work inside? | `architecture.md` |
| What is in `data/`? | `data-layout.md` |
| Anything else | `faq.md` |

Run commands from inside the `.slopsec/` workspace with `npx slopsec <command>`.

## Set up without a terminal

Ask the user which goals to pursue first. `init` exits with code 2 and `FOCUS_REQUIRED` if you don't pass any. Preview the setup, then run it:

```bash
npx slopsec init --focus <goals> --plan --output json
npx slopsec init --focus <goals> --yes --limit 20 --output jsonl
```

If slopsec isn't installed, replace `npx slopsec` with `node <clone>/packages/slopsec/dist/cli.mjs`.

Parse each output line as JSON. On `needs_input`, show the message and actions to the user. Exit code 2 means that input is needed, and exit code 3 means that a cost or time limit stopped a run you can resume. Never print credentials or start an interactive login yourself.
