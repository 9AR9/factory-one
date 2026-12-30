import { userInfo } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline/promises";
import { parseArgs } from "node:util";
import {
  decide,
  factoryRoot,
  listWaiting,
  openLedger,
  runDir,
  runOrder,
  undo,
  type Paths,
} from "./factory.ts";
import { formatCost } from "./review.ts";
import { createRunner } from "./runners/index.ts";

const usage = `Usage: npm run factory -- <command>

  run <order> --runner <runner>   Run a work order. Runners: claude, claude:<model>, fake:learns, fake:stuck
  approve [run]                   Accept a change that passed, and copy it into the project
  reject [run]                    Turn a change down
  undo <run>                      Take an approved change back out of the project
  ledger [run]                    Show what happened
  demo                            Run the sample order twice with the fake runner, at no cost`;

const paths: Paths = {
  root: factoryRoot,
  state: join(factoryRoot, ".factory"),
};

async function run(order: string, runnerName: string): Promise<boolean> {
  const finished = await runOrder(
    paths,
    order,
    ({ dir }) => createRunner(runnerName, dir),
    console.log,
  );
  const passed = finished.result === "awaiting-approval";
  console.log(
    `\n${passed ? "Passed every check. Waiting for your approval." : `Blocked. ${finished.reason}`}`,
  );
  console.log(
    `Review page: ${join(runDir(paths, finished.run), "review.html")}`,
  );
  if (passed)
    console.log(`Approve with: npm run factory -- approve ${finished.run}`);
  return passed;
}

/** Asks at the keyboard. There is deliberately no option that skips the question */
async function askForDecision(
  runId: string | undefined,
  decision: "approved" | "rejected",
): Promise<void> {
  const waiting = await listWaiting(paths);
  const found =
    runId === undefined ? waiting.at(-1) : waiting.find((r) => r.run === runId);
  if (found === undefined) {
    throw new Error(
      runId === undefined
        ? "Nothing is waiting for a decision"
        : `Run ${runId} is not waiting for a decision`,
    );
  }
  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    throw new Error("A person has to decide this at a terminal");
  }
  const page = join(runDir(paths, found.run), "review.html");
  console.log(`Order ${found.order}, run ${found.run}\nReview page: ${page}`);
  const prompt = createInterface({
    input: process.stdin,
    output: process.stdout,
  });
  try {
    if (decision === "approved") {
      const typed = await prompt.question(
        `To approve, type the order's name (${found.order}): `,
      );
      if (typed.trim() !== found.order) {
        throw new Error("That didn't match, so nothing was approved");
      }
    }
    const note =
      decision === "rejected" ? await prompt.question("Why? (optional) ") : "";
    await decide(paths, found.run, decision, userInfo().username, note);
  } finally {
    prompt.close();
  }
  console.log(
    decision === "approved"
      ? `Approved. The change is now in the project. To take it out: npm run factory -- undo ${found.run}`
      : "Rejected. The project was not changed.",
  );
}

async function showLedger(runId: string | undefined): Promise<void> {
  const entries = (await openLedger(paths).read()).filter(
    (entry) => runId === undefined || entry.run === runId,
  );
  if (entries.length === 0) console.log("Nothing is recorded yet");
  for (const entry of entries) {
    const text = (() => {
      switch (entry.event) {
        case "run.started":
          return `started ${entry.order} with ${entry.runner}`;
        case "attempt.finished":
          return `  attempt ${entry.attempt} ${entry.outcome}, ${formatCost(entry.costUsd)}, ${entry.tokens ?? "unknown"} tokens`;
        case "check.finished":
          return `    ${entry.verdict.padEnd(7)}  ${entry.check}`;
        case "run.finished":
          return `${entry.result}: ${entry.reason} (${entry.attempts} attempts, ${formatCost(entry.costUsd)})`;
        case "decision":
          return `${entry.decision} by ${entry.by}${entry.note ? `: ${entry.note}` : ""}`;
        case "change.applied":
          return "change copied into the project";
        case "change.undone":
          return "change taken back out of the project";
      }
    })();
    console.log(`${entry.at.slice(0, 19)}  ${entry.run}  ${text}`);
  }
}

async function main(): Promise<void> {
  if (!process.allowedNodeEnvironmentFlags.has("--allow-net")) {
    throw new Error(
      "This Node.js version can't cut tests off from the network. Use the version in .nvmrc",
    );
  }
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: { runner: { type: "string" } },
  });
  const [command, name, ...rest] = positionals;
  if (rest.length > 0) throw new Error(usage);
  if (command === "run" && name && values.runner) {
    if (!(await run(name, values.runner))) process.exitCode = 1;
  } else if (command === "approve") await askForDecision(name, "approved");
  else if (command === "reject") await askForDecision(name, "rejected");
  else if (command === "undo" && name) {
    await undo(paths, name);
    console.log("Undone. The project is back to how it was.");
  } else if (command === "ledger") await showLedger(name);
  else if (command === "demo") {
    console.log("== A coding agent that never fixes its bug ==\n");
    await run("sort-by-artist", "fake:stuck");
    console.log("\n\n== A coding agent that learns from the failure ==\n");
    await run("sort-by-artist", "fake:learns");
  } else throw new Error(usage);
}

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => process.exit(1));
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
