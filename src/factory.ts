import { createHash, randomBytes } from "node:crypto";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  createDiff,
  isGreen,
  runChecks,
  runProjectChecks,
  type CheckResult,
} from "./checks.ts";
import { packTree, prepareImage } from "./container.ts";
import {
  createBranch,
  deleteBranch,
  findCommit,
  hasBranch,
  readCommit,
} from "./git.ts";
import { Ledger, type Entry } from "./ledger.ts";
import { loadOrder, type Order } from "./order.ts";
import { loadProject } from "./project.ts";
import { renderReview } from "./review.ts";
import type { Feedback, Runner, RunResult } from "./runners/runner.ts";
import { withTempDir } from "./temp.ts";
import {
  compareTrees,
  hashTree,
  parseChange,
  readTree,
  serializeChange,
  writeTree,
  type Change,
  type Tree,
} from "./tree.ts";

type Finished = Extract<Entry, { event: "run.finished" }>;
type Log = (line: string) => void;

type Paths = { root: string; state: string };

const factoryRoot = join(import.meta.dirname, "..");

const openLedger = (paths: Paths) =>
  new Ledger(join(paths.state, "ledger.jsonl"));
const runDir = (paths: Paths, run: string) => join(paths.state, "runs", run);

/** Lets one command change the factory's state at a time */
async function withLock<T>(paths: Paths, use: () => Promise<T>): Promise<T> {
  const lock = join(paths.state, "lock");
  await mkdir(paths.state, { recursive: true });
  try {
    await writeFile(lock, String(process.pid), { flag: "wx" });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    const pid = await readFile(lock, "utf8");
    throw new Error(
      `Another factory command (process ${pid}) is running. If it isn't, delete ${lock}`,
    );
  }
  const release = () => rm(lock, { force: true });
  try {
    return await use();
  } finally {
    await release();
  }
}

const sha256 = (text: string) =>
  createHash("sha256").update(text).digest("hex");

/** Runs one attempt in its own workspace and returns the files it left behind */
async function runAttempt(
  runner: Runner,
  order: Order,
  base: Tree,
  request: {
    attempt: number;
    feedback: Feedback | null;
    timeoutMs: number;
    maxCostUsd: number;
  },
): Promise<RunResult & { after: Tree | Error; seconds: number }> {
  return withTempDir("factory-cell", async (cell) => {
    await writeTree(cell, base);
    const { title, objective, scope, doneWhen, budgets, prohibited } = order;
    const brief = { title, objective, scope, doneWhen, budgets, prohibited };
    const started = Date.now();
    let result: RunResult;
    try {
      result = await runner.run({ cell, brief, ...request });
    } catch (error) {
      result = {
        outcome: "failed",
        summary: String(error),
        costUsd: null,
        tokens: null,
      };
    }
    const seconds = (Date.now() - started) / 1000;
    const after = await readTree(cell).catch((error: Error) => error);
    return { ...result, after, seconds };
  });
}

/** Takes one work order from start to a finished, checked change that waits for a person */
async function runOrder(
  paths: Paths,
  orderId: string,
  createRunner: (order: Order) => Runner,
  log: Log = () => undefined,
): Promise<Finished> {
  return withLock(paths, async () => {
    const order = await loadOrder(paths.root, orderId);
    const runner = createRunner(order);
    const { project } = order;
    const baseCommit = await findCommit(project.repository, project.base);
    const base = await readCommit(project.repository, baseCommit);
    for (const path of order.acceptance.keys()) {
      if (base.has(path)) throw new Error(`The project already has ${path}`);
    }
    log(`Preparing ${project.name}. The first time takes a few minutes`);
    const image = await prepareImage(project, base);
    const ledger = openLedger(paths);
    await ledger.read();
    const run = `${new Date().toISOString().slice(0, 19).replace(/[-:]/g, "").replace("T", "-")}-${randomBytes(2).toString("hex")}`;
    const common = { run, order: order.id };
    const dir = runDir(paths, run);
    await mkdir(dir, { recursive: true });
    await ledger.append({
      ...common,
      event: "run.started",
      runner: runner.name,
      orderHash: order.hash,
      baseHash: hashTree(base),
      baseCommit,
    });
    log(`${order.title} (run ${run}, runner ${runner.name})`);

    const deadline = Date.now() + order.budgets.minutes * 60_000;
    let costUsd: number | null = 0;
    let tokens = 0;
    let attempts = 0;
    let feedback: Feedback | null = null;
    let results: CheckResult[] = [];
    let diff = "";
    let change: Change = new Map();
    let blockedBecause = "";

    while (true) {
      attempts += 1;
      log(`\nAttempt ${attempts} of ${order.budgets.attempts}`);
      const { after, ...result }: Awaited<ReturnType<typeof runAttempt>> =
        await runAttempt(runner, order, base, {
          attempt: attempts,
          feedback,
          timeoutMs: Math.max(1, deadline - Date.now()),
          maxCostUsd: order.budgets.costUsd - (costUsd ?? 0),
        });
      await ledger.append({
        ...common,
        event: "attempt.finished",
        attempt: attempts,
        ...result,
      });
      log(`  ${result.summary.split("\n")[0]}`);
      costUsd =
        costUsd === null || result.costUsd === null
          ? null
          : costUsd + result.costUsd;
      tokens += result.tokens ?? 0;
      change = after instanceof Error ? new Map() : compareTrees(base, after);
      results = [];
      diff = await withTempDir("factory-diff", (at) => createDiff(at, change));

      if (result.outcome !== "finished") {
        blockedBecause = `The coding agent ${result.outcome === "failed" ? "failed" : "ran out of time"}: ${result.summary}`;
        break;
      }
      if (costUsd === null || result.tokens === null) {
        blockedBecause =
          "The coding agent did not report its cost, so the budget can't be enforced";
        break;
      }
      if (costUsd > order.budgets.costUsd) {
        blockedBecause = `Cost $${costUsd.toFixed(2)}, over the budget of $${order.budgets.costUsd.toFixed(2)}`;
        break;
      }
      if (tokens > order.budgets.tokens) {
        blockedBecause = `Used ${tokens} tokens, over the budget of ${order.budgets.tokens}`;
        break;
      }

      if (after instanceof Error) {
        results = [
          { check: "workspace", verdict: "fail", detail: after.message },
        ];
      } else {
        results = await withTempDir("factory-check", (at) =>
          runChecks({ order, base, after, dir: at, image }),
        );
      }
      for (const check of results) {
        await ledger.append({
          ...common,
          event: "check.finished",
          attempt: attempts,
          ...check,
        });
        log(`  ${check.verdict.padEnd(7)}  ${check.check}`);
      }
      if (isGreen(order, results)) break;

      const failures = results
        .filter(({ verdict }) => verdict === "fail")
        .map(({ check, detail }) => `### ${check}\n${detail}`)
        .join("\n\n");
      feedback = { failures, previousDiff: diff.slice(0, 40_000) };
      const failed = results
        .filter(({ verdict }) => verdict === "fail")
        .map(({ check }) => check)
        .join(", ");
      if (attempts >= order.budgets.attempts) {
        blockedBecause = `Still failing after ${attempts} attempts: ${failed}`;
        break;
      }
      if (Date.now() >= deadline) {
        blockedBecause = `Out of time after ${order.budgets.minutes} minutes, still failing: ${failed}`;
        break;
      }
    }

    const saved = serializeChange(change);
    await writeFile(join(dir, "change.json"), saved);
    await writeFile(join(dir, "change.patch"), diff);
    const blocked = blockedBecause !== "";
    await ledger.append({
      ...common,
      event: "run.finished",
      result: blocked ? "blocked" : "awaiting-approval",
      reason: blocked ? blockedBecause : "Every check passed",
      attempts,
      costUsd,
      changeHash: change.size === 0 ? null : sha256(saved),
    });
    const entries = (await ledger.read()).filter((entry) => entry.run === run);
    const finished = entries.find((entry) => entry.event === "run.finished");
    if (finished === undefined) throw new Error("The run was not recorded");
    await writeFile(
      join(dir, "review.html"),
      renderReview({ order, entries, finished, diff }),
    );
    return finished;
  });
}

/** Finds a run and its saved change, and refuses a change that was altered since the checks */
async function loadRun(paths: Paths, run: string) {
  const entries = (await openLedger(paths).read()).filter(
    (entry) => entry.run === run,
  );
  const started = entries.find((entry) => entry.event === "run.started");
  const finished = entries.find((entry) => entry.event === "run.finished");
  if (started === undefined) throw new Error(`There is no run ${run}`);
  if (finished?.result !== "awaiting-approval" || !finished.changeHash) {
    throw new Error(`Run ${run} did not pass, so there is nothing to decide`);
  }
  const text = await readFile(join(runDir(paths, run), "change.json"), "utf8");
  if (sha256(text) !== finished.changeHash) {
    throw new Error("The saved change is not the one that was checked");
  }
  return {
    entries,
    started,
    changeHash: finished.changeHash,
    change: parseChange(text),
  };
}

/** Runs that passed every check and have no decision yet, oldest first */
async function listWaiting(paths: Paths): Promise<Finished[]> {
  const entries = await openLedger(paths).read();
  const decided = new Set(
    entries.filter(({ event }) => event === "decision").map(({ run }) => run),
  );
  return entries.filter(
    (entry): entry is Finished =>
      entry.event === "run.finished" &&
      entry.result === "awaiting-approval" &&
      !decided.has(entry.run),
  );
}

/** Finds where an approved change goes, and refuses if anything is not as it was checked */
async function findTarget(
  paths: Paths,
  started: Extract<Entry, { event: "run.started" }>,
) {
  const { baseCommit } = started;
  if (baseCommit === undefined) {
    throw new Error("This run is from before projects had their own Git base");
  }
  const order = await loadOrder(paths.root, started.order);
  if (order.hash !== started.orderHash) {
    throw new Error("The work order changed after this run. Run it again");
  }
  const { repository } = order.project;
  if (hashTree(await readCommit(repository, baseCommit)) !== started.baseHash) {
    throw new Error("The project is not the one that was checked");
  }
  const branch = `factory/${order.id}`;
  if (await hasBranch(repository, branch)) {
    throw new Error(`The project already has a branch called ${branch}`);
  }
  return { order, baseCommit, branch };
}

/**
 * Records a person's decision, and commits an approved change to a new branch in the project.
 * Returns the branch, or `null` for a rejection.
 */
async function decide(
  paths: Paths,
  run: string,
  decision: "approved" | "rejected",
  by: string,
  note = "",
): Promise<string | null> {
  return withLock(paths, async () => {
    const { entries, started, changeHash, change } = await loadRun(paths, run);
    if (entries.some(({ event }) => event === "decision")) {
      throw new Error(`Run ${run} was already decided`);
    }
    const target =
      decision === "approved" ? await findTarget(paths, started) : null;
    const ledger = openLedger(paths);
    const common = { run, order: started.order };
    await ledger.append({
      ...common,
      event: "decision",
      decision,
      by,
      note,
      changeHash,
    });
    if (target === null) return null;
    const { order, baseCommit, branch } = target;
    const commit = await createBranch(
      order.project.repository,
      baseCommit,
      branch,
      change,
      `${order.commit}\n\nFactory-Run: ${run}`,
    );
    await ledger.append({ ...common, event: "change.applied", branch, commit });
    return branch;
  });
}

/** Deletes the branch an approved change was put on */
async function undo(paths: Paths, run: string): Promise<void> {
  await withLock(paths, async () => {
    const { entries, started } = await loadRun(paths, run);
    const applied = entries.at(-1);
    if (applied?.event !== "change.applied") {
      throw new Error(`Run ${run} has no applied change to undo`);
    }
    const { branch, commit } = applied;
    if (branch === undefined || commit === undefined) {
      throw new Error("This run is from before changes were put on a branch");
    }
    const order = await loadOrder(paths.root, started.order);
    await deleteBranch(order.project.repository, branch, commit);
    await openLedger(paths).append({
      run,
      order: started.order,
      event: "change.undone",
    });
  });
}

/** Runs a project's own checks on its base branch as it is, to show that the factory can work with it */
async function checkProject(
  paths: Paths,
  name: string,
  log: Log = () => undefined,
): Promise<boolean> {
  const project = await loadProject(paths.root, name);
  const commit = await findCommit(project.repository, project.base);
  const base = await readCommit(project.repository, commit);
  log(`Preparing ${name}. The first time takes a few minutes`);
  const image = await prepareImage(project, base);
  log(`Checking ${project.base} at ${commit.slice(0, 7)}`);
  const results = await runProjectChecks(project, image, await packTree(base));
  for (const { check, verdict, detail, seconds } of results) {
    log(`  ${verdict.padEnd(7)}  ${check} (${seconds.toFixed(0)}s)`);
    if (verdict === "fail") log(detail);
  }
  return results.every(({ verdict }) => verdict === "pass");
}

export {
  checkProject,
  decide,
  factoryRoot,
  listWaiting,
  openLedger,
  runDir,
  runOrder,
  undo,
  type Paths,
};
