import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, vi } from "vitest";

/** Point SLOPSEC_DATA_ROOT at a fresh temp directory for each test in the calling scope. */
export function tempDataRoot(): { path: string } {
  const root = { path: "" };
  beforeEach(() => {
    root.path = fs.mkdtempSync(path.join(os.tmpdir(), "slopsec-test-"));
    vi.stubEnv("SLOPSEC_DATA_ROOT", root.path);
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    fs.rmSync(root.path, { recursive: true, force: true });
  });
  return root;
}
