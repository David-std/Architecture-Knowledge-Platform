import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["test/**/*.test.ts"],
    // The database suites run Git and PostgreSQL work per test; the default
    // five seconds is too short for them on a loaded developer machine.
    testTimeout: 30_000,
    hookTimeout: 30_000,
  },
});
