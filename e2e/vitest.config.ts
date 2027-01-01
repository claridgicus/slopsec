import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    name: "e2e",
    include: ["**/*.test.ts"],
    exclude: ["fixture/**", "**/node_modules/**"],
    testTimeout: 30_000,
    pool: "threads",
  },
});
