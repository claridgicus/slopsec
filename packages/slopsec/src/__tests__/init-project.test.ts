import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, it, onTestFinished } from "vitest";
import { PROJECTS_INSERT_MARKER, registerProject } from "../commands/init-project.js";

it("--force updates the root of an existing entry instead of adding another", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "slopsec-init-project-"));
  onTestFinished(() => fs.rmSync(tmp, { recursive: true, force: true }));
  for (const dir of ["ws", "one", "$two"]) fs.mkdirSync(path.join(tmp, dir));
  const workspaceDir = path.join(tmp, "ws");
  const configPath = path.join(workspaceDir, "slopsec.config.ts");
  const config = () => fs.readFileSync(configPath, "utf-8");
  fs.writeFileSync(
    configPath,
    `export default { projects: [\n    ${PROJECTS_INSERT_MARKER}\n] };\n`,
  );

  registerProject({ workspaceDir, targetRoot: path.join(tmp, "one"), id: "app" });
  expect(config()).toContain('{ id: "app", root: "../one" },');

  const second = { workspaceDir, targetRoot: path.join(tmp, "$two"), id: "app" };
  expect(() => registerProject(second)).toThrow(/already exists/);
  registerProject({ ...second, force: true });
  expect(config().match(/id: "app"/g)).toHaveLength(1);
  expect(config()).toContain('{ id: "app", root: "../$two" },');

  fs.writeFileSync(configPath, 'export default { projects: [{ root: "../one", id: "app" }] };\n');
  expect(() => registerProject({ ...second, force: true })).toThrow(/Set it by hand/);
});
