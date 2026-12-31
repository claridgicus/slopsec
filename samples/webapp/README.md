# Web app sample

| File | Shows |
|---|---|
| [`slopsec.config.ts`](slopsec.config.ts) | Two default goals, one of them defined in the config |
| [`INFO.md`](INFO.md) | Project context with measurements |
| [`config.json`](config.json) | Project settings kept outside the TypeScript config |

In a workspace, `INFO.md` and `config.json` go in `data/webapp/`. The first scan copies them to each goal's directory. This sample loads `INFO.md` through `infoMarkdown` instead.
