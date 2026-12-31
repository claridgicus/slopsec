import { describe, expect, it, vi } from "vitest";

// Mock glob before importing the scanner so it picks up the mock.
vi.mock("glob", () => ({ glob: vi.fn() }));

const { glob } = await import("glob");
const { listFocusFiles } = await import("../index.js");

describe("listFocusFiles", () => {
  it("returns POSIX paths when glob uses backslashes", async () => {
    vi.mocked(glob).mockResolvedValueOnce(["src\\api\\foo.ts"] as never);
    expect(await listFocusFiles({ root: "/repo", include: ["**/*.ts"] })).toEqual([
      "src/api/foo.ts",
    ]);
  });
});
