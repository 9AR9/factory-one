import { createHash, randomBytes } from "node:crypto";
import {
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createDiff, isGreen, runChecks, type CheckResult } from "./checks.ts";
import { Ledger, type Entry } from "./ledger.ts";
import { loadOrder, type Order } from "./order.ts";
import { renderReview } from "./review.ts";
import type { Feedback, Runner, RunResult } from "./runners/runner.ts";
import {
  compareTrees,
  hashTree,
  readTree,
  writeSide,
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

/** Gives `use` a fresh folder, and deletes the folder whatever happens */
async function withTempDir<T>(
  name: string,
  use: (dir: string) => Promise<T>,
): Promise<T> {
  // The real path matters on macOS, where the temporary folder is a link.
  const dir = await realpath(await mkdtemp(join(tmpdir(), `${name}-`)));
  try {
    return await use(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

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

function serializeChange(change: Change): string {
  return JSON.stringify(
    [...change].map(([path, { before, after }]) => ({
      path,
      before: before?.toString("base64") ?? null,
      after: after?.toString("base64") ?? null,
    })),
  );
}

function parseChange(text: string): Change {
  const files = JSON.parse(text) as {
    path: string;
    before: string | null;
    after: string | null;
  }[];
  const decode = (value: string | null) =>
    value === null ? null : Buffer.from(value, "base64");
  return new Map(
    files.map(({ path, before, after }) => [
      path,
      { before: decode(before), after: decode(after) },
    ]),
  );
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
    const base = await readTree(order.targetDir);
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
          runChecks({ order, base, after, dir: at, factoryRoot }),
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
      if (isGreen(results)) break;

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

/** Records a person's decision, and copies an approved change into the project */
async function decide(
  paths: Paths,
  run: string,
  decision: "approved" | "rejected",
  by: string,
  note = "",
): Promise<void> {
  await withLock(paths, async () => {
    const { entries, started, changeHash, change } = await loadRun(paths, run);
    if (entries.some(({ event }) => event === "decision")) {
      throw new Error(`Run ${run} was already decided`);
    }
    const order = await loadOrder(paths.root, started.order);
    if (decision === "approved") {
      if (order.hash !== started.orderHash) {
        throw new Error("The work order changed after this run. Run it again");
      }
      if (hashTree(await readTree(order.targetDir)) !== started.baseHash) {
        throw new Error("The project changed after this run. Run it again");
      }
    }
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
    if (decision === "approved") {
      await writeSide(order.targetDir, change, "after");
      await ledger.append({ ...common, event: "change.applied" });
    }
  });
}

/** Puts the project back to how it was before an approved change */
async function undo(paths: Paths, run: string): Promise<void> {
  await withLock(paths, async () => {
    const { entries, started, change } = await loadRun(paths, run);
    const last = entries.at(-1)?.event;
    if (last !== "change.applied") {
      throw new Error(`Run ${run} has no applied change to undo`);
    }
    const order = await loadOrder(paths.root, started.order);
    const now = await readTree(order.targetDir);
    for (const [path, { after }] of change) {
      const current = now.get(path) ?? null;
      if (after === null ? current !== null : !current?.equals(after)) {
        throw new Error(`${path} was edited since, so nothing was undone`);
      }
    }
    await writeSide(order.targetDir, change, "before");
    await openLedger(paths).append({
      run,
      order: started.order,
      event: "change.undone",
    });
  });
}

export {
  decide,
  factoryRoot,
  listWaiting,
  openLedger,
  runDir,
  runOrder,
  undo,
  type Paths,
};
