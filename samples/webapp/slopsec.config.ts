import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig, type FocusDefinition } from "slopsec/config";

const here = path.dirname(fileURLToPath(import.meta.url));

/** A goal that only makes sense for this app, next to the built-in ones. */
const pageWeight: FocusDefinition = {
  summary: "Pages that send more JavaScript or data than they use",
  label: "PAGE WEIGHT",
  role: "You are a web performance engineer making the inventory app load faster.",
  lookFor: [
    "- Client components that could render on the server",
    "- Libraries loaded on every page but used on one",
    "- API responses with fields that the page never reads",
  ].join("\n"),
  categories: {
    "client-component": "A client component that doesn't need the browser",
    "heavy-import": "A large library loaded where it isn't needed",
    "unused-fields": "A response with fields that nothing reads",
  },
  evidence: "Name the page, what it loads, and where that is used or not used.",
  ignore: "- Admin pages, which few people open",
  severities: {
    HIGH: "Slows down the inventory page or every page",
    MEDIUM: "Slows down one other page",
    LOW: "A small saving",
  },
  recommendation: "The smallest change, and how to measure its effect.",
  disprove: "Search for other uses of the library, component, or field.",
  files: { include: ["src/**/*.{ts,tsx}", "next.config.*"], exclude: ["**/*.test.*"] },
};

export default defineConfig({
  projects: [
    {
      id: "webapp",
      root: "../webapp",
      githubUrl: "https://github.com/acme/webapp/blob/main",
      infoMarkdown: fs.readFileSync(path.join(here, "INFO.md"), "utf-8"),
      priorityPaths: ["src/app/inventory/", "src/api/"],
    },
  ],
  focuses: { "page-weight": pageWeight },
  defaultFocus: "page-weight,cost-and-perf",
});
