import { execFileSync } from "node:child_process";
import { join } from "node:path";
import type { TestProject } from "vitest/node";

// Starts every run from a new test database with the real migrations.
export default function setup(project: TestProject) {
  const env = { ...process.env, ...project.config.env };
  const url = new URL(env.DATABASE_URL ?? "postgresql://missing");
  const database = url.pathname.slice(1);
  // The database is dropped below, so refuse anything but a local test one.
  const local = ["127.0.0.1", "localhost"].includes(url.hostname);
  if (!local || !database.endsWith("_test")) {
    throw new Error(
      "Tests need a local DATABASE_URL whose database ends in _test",
    );
  }
  const server = new URL(url);
  server.pathname = "/postgres";

  const prisma = (args: string[], input?: string) =>
    // "pipe" puts Prisma's error output in the thrown message.
    execFileSync(join(project.config.root, "node_modules/.bin/prisma"), args, {
      env,
      input,
      stdio: "pipe",
    });
  prisma(
    ["db", "execute", "--url", server.href, "--stdin"],
    `DROP DATABASE IF EXISTS "${database}" WITH (FORCE);`,
  );
  // Creates the database again, then applies every migration.
  const schema = join(project.config.root, "prisma/schema.prisma");
  prisma(["migrate", "deploy", "--schema", schema]);
}
