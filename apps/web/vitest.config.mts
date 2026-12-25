import { defineConfig } from "vitest/config";

// Next compiles JSX itself (tsconfig "jsx": "preserve"); tests render
// components, so Vitest transforms JSX with React's automatic runtime.
export default defineConfig({
  oxc: { jsx: { runtime: "automatic" } },
});
