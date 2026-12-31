import fs from "node:fs";
import path from "node:path";
import { expect, it, vi } from "vitest";
import { reportCommand } from "../commands/report.js";
import { finding, useDataRoot, verdict, writeProject, writeRecord } from "./data-root.js";

it("labels every verdict and lists only open findings in the terminal", async () => {
  const root = useDataRoot();
  writeProject(root, "app--slop", { focus: "slop" });
  writeRecord("app--slop", {
    findings: [
      finding("Open one"),
      finding("Fixed one", { revalidation: verdict("fixed") }),
      finding("Accepted one", { revalidation: verdict("accepted-risk") }),
    ],
  });
  const log = vi.spyOn(console, "log").mockImplementation(() => {});
  await reportCommand({ projectId: "app--slop" });
  const output = log.mock.calls.join("\n");
  log.mockRestore();

  expect(output).toContain("Open one");
  expect(output).not.toContain("Fixed one");
  expect(output).not.toContain("Accepted one");
  const markdown = fs.readFileSync(path.join(root, "app--slop/reports/report.md"), "utf-8");
  expect(markdown).toContain("- **Revalidation:** fixed\n");
  expect(markdown).toContain("- **Revalidation:** accepted risk\n");
  expect(markdown).toContain("| Total findings | 3 |");
});
