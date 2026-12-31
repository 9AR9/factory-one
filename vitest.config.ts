import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["tests/*.test.ts"],
    globalSetup: ["tests/prepare.ts"],
    testTimeout: 180_000,
  },
});
