import { execFileSync } from "node:child_process";
import { cp, mkdir, mkdtemp, realpath, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { openLedger, runOrder, type Paths } from "../src/factory.ts";
import { createFakeRunner } from "../src/runners/fake.ts";
import type { Runner, RunRequest, RunResult } from "../src/runners/runner.ts";

const orderId = "add-farewell";

/** Runs Git in a test project, and returns what it printed */
const git = (dir: string, ...args: string[]) =>
  execFileSync(
    "git",
    ["-c", "user.name=Tester", "-c", "user.email=tester@example.com", ...args],
    { cwd: dir, encoding: "utf8" },
  ).trim();

const projectDir = (paths: Paths) => join(paths.root, "greeter");

/** A private factory with a small project of its own, so tests never touch a real one */
async function createFactory(): Promise<Paths> {
  const root = await realpath(await mkdtemp(join(tmpdir(), "factory-test-")));
  await cp(join(import.meta.dirname, "fixture"), root, { recursive: true });
  const dir = join(root, "greeter");
  git(dir, "init", "--quiet", "--initial-branch=main");
  git(dir, "config", "user.name", "Tester");
  git(dir, "config", "user.email", "tester@example.com");
  git(dir, "add", "--all");
  git(dir, "commit", "--quiet", "--no-gpg-sign", "--message=chore: start");
  return { root, state: join(root, ".factory") };
}

const runScenario = (paths: Paths, scenario: string) =>
  runOrder(paths, orderId, ({ dir }) => createFakeRunner(dir, scenario));

/** Does a correct piece of work, then whatever `extra` adds to it */
async function runWith(
  paths: Paths,
  extra: (request: RunRequest) => Promise<void>,
  report: Partial<RunResult> = {},
) {
  return runOrder(paths, orderId, ({ dir }): Runner => {
    const good = createFakeRunner(dir, "learns");
    return {
      name: "test",
      async run(request) {
        const result = await good.run({
          ...request,
          attempt: 2,
          feedback: { failures: "", previousDiff: "" },
        });
        await extra(request);
        return { ...result, ...report };
      },
    };
  });
}

/** Names of the checks that failed on the first attempt, with what they said */
async function readFailures(paths: Paths): Promise<Record<string, string>> {
  const failures: Record<string, string> = {};
  for (const entry of await openLedger(paths).read()) {
    if (
      entry.event === "check.finished" &&
      entry.attempt === 1 &&
      entry.verdict === "fail"
    ) {
      failures[entry.check] = entry.detail;
    }
  }
  return failures;
}

const addFile =
  (path: string, text: string) =>
  async ({ cell }: RunRequest) => {
    await mkdir(dirname(join(cell, path)), { recursive: true });
    await writeFile(join(cell, path), text);
  };

export {
  addFile,
  createFactory,
  git,
  orderId,
  projectDir,
  readFailures,
  runScenario,
  runWith,
};
