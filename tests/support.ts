import { cp, mkdtemp, realpath, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  factoryRoot,
  openLedger,
  runOrder,
  type Paths,
} from "../src/factory.ts";
import { createFakeRunner } from "../src/runners/fake.ts";
import type { Runner, RunRequest, RunResult } from "../src/runners/runner.ts";

const orderId = "sort-by-artist";

/** A private copy of the sample order and project, so tests never touch the real ones */
async function createFactory(): Promise<Paths> {
  const root = await realpath(await mkdtemp(join(tmpdir(), "factory-test-")));
  for (const name of ["orders", "samples"]) {
    await cp(join(factoryRoot, name), join(root, name), { recursive: true });
  }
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
  ({ cell }: RunRequest) =>
    writeFile(join(cell, path), text);

export { addFile, createFactory, orderId, readFailures, runScenario, runWith };
