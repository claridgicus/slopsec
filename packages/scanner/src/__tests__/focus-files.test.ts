import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, it } from "vitest";
import { listFocusFiles } from "../index.js";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "slopsec-focus-files-"));

afterEach(() => {
  delete process.env.SLOPSEC_DATA_ROOT;
  fs.rmSync(root, { recursive: true, force: true });
});

function write(file: string, content = ""): void {
  fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
  fs.writeFileSync(path.join(root, file), content);
}

it("skips slopsec's own records but keeps similar application files", async () => {
  process.env.SLOPSEC_DATA_ROOT = path.join(root, "data{prod,dev}");
  const project = (projectId: string) =>
    JSON.stringify({ projectId, rootPath: root, createdAt: "2026-01-01T00:00:00.000Z" });
  write(".slopsec/data/app--slop/files/src/a.ts");
  write("data{prod,dev}/app--slop/project.json", project("app--slop"));
  write("data{prod,dev}/app--slop/files/a.ts");
  write("data/other/project.json", project("other"));
  write("data/other/files/a.ts");
  write("data/users/project.json", JSON.stringify({ name: "app users" }));
  write("data/users/files/real.ts");
  write("node_modules/pkg/index.ts");
  write(".github/scripts/build.ts");

  expect(await listFocusFiles({ root, include: ["**/*.ts"] })).toEqual([
    ".github/scripts/build.ts",
    "data/users/files/real.ts",
  ]);
});
