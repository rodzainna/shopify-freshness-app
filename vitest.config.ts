import { loadEnv } from "vite";
import { defineConfig } from "vitest/config";
import tsconfigPaths from "vite-tsconfig-paths";

// Same port as compose.yaml, which reads POSTGRES_PORT from the shell or .env.
const port = loadEnv("test", process.cwd(), "POSTGRES_").POSTGRES_PORT || 5432;

// Deliberately separate from vite.config.ts: the React Router Vite plugin
// there expects to build routes, which doesn't play well with Vitest's
// test-running mode. This config only needs tsconfig path resolution.
export default defineConfig({
  plugins: [tsconfigPaths()],
  test: {
    environment: "node",
    // Its own database in the compose container, so tests never touch dev data.
    env: {
      DATABASE_URL: `postgresql://postgres:postgres@127.0.0.1:${port}/freshness_test`,
    },
    globalSetup: "./test/setup-database.ts",
  },
});
