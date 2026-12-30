import { chmod, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { openLedger } from "../src/factory.ts";
import { createClaudeRunner } from "../src/runners/claude.ts";
import type { RunRequest } from "../src/runners/runner.ts";
import { createFactory, runWith } from "./support.ts";

const request: Omit<RunRequest, "cell"> = {
  brief: {
    title: "Sort songs",
    objective: "Sort them",
    scope: { paths: ["app/**"], tools: ["read", "edit"], network: [] },
    doneWhen: [{ text: "Songs are sorted", test: "secret test name" }],
    budgets: {
      attempts: 1,
      minutes: 1,
      costUsd: 1,
      tokens: 1,
      diffLines: 5,
    },
    prohibited: ["delete-files"],
  },
  attempt: 2,
  feedback: { failures: "it was upside down", previousDiff: "+wrong" },
  timeoutMs: 10_000,
  maxCostUsd: 0.75,
};

/** Runs the Claude adapter against a stand-in program */
async function runStandIn(body: string, timeoutMs = 10_000) {
  const cell = await mkdtemp(join(tmpdir(), "factory-test-"));
  const command = join(cell, "claude");
  await writeFile(command, `#!/bin/sh\n${body}\n`);
  await chmod(command, 0o755);
  const result = await createClaudeRunner({ command, model: "sonnet" }).run({
    ...request,
    cell,
    timeoutMs,
  });
  return { cell, result };
}

const reply = (values: object) =>
  `echo '${JSON.stringify({
    type: "result",
    subtype: "success",
    is_error: false,
    result: "Sorted",
    total_cost_usd: 0.12,
    usage: {
      input_tokens: 10,
      output_tokens: 20,
      cache_creation_input_tokens: 5,
      cache_read_input_tokens: 9000,
    },
    ...values,
  })}'`;

describe.concurrent("coding agents", () => {
  it("should report what Claude Code did and cost", async () => {
    const { result } = await runStandIn(reply({}));
    expect(result).toEqual({
      outcome: "finished",
      summary: "Sorted",
      costUsd: 0.12,
      tokens: 35,
    });
  });

  it("should confine Claude Code and tell it what failed", async () => {
    const { cell } = await runStandIn(
      `cat > prompt.txt; echo "$@" > args.txt; ${reply({})}`,
    );
    const args = await readFile(join(cell, "args.txt"), "utf8");
    expect(args).toContain("--restricted");
    expect(args).toContain("--tools=Read,Glob,Grep,Edit,Write");
    expect(args).toContain("--max-budget-usd=0.75");
    const prompt = await readFile(join(cell, "prompt.txt"), "utf8");
    expect(prompt).toContain("it was upside down");
    expect(prompt).not.toContain("secret test name");
  });

  it("should fail when Claude Code errors, says nothing useful, or hangs", async () => {
    const [error, garbage, hang] = await Promise.all([
      runStandIn(reply({ subtype: "error_max_budget_usd", is_error: true })),
      runStandIn("echo not signed in"),
      runStandIn("sleep 30", 300),
    ]);
    expect(error.result.outcome).toBe("failed");
    expect(garbage.result).toMatchObject({ outcome: "failed", costUsd: null });
    expect(hang.result).toMatchObject({ outcome: "timed-out", costUsd: null });
  });

  it.each([
    ["its cost is unknown", { costUsd: null }, "did not report its cost"],
    ["it costs too much", { costUsd: 2.5 }, "over the budget"],
    ["it uses too many tokens", { tokens: 300_001 }, "over the budget"],
    ["it fails", { outcome: "failed" as const }, "failed"],
  ])("should block the order when %s", async (_, report, reason) => {
    const paths = await createFactory();
    const finished = await runWith(paths, async () => undefined, report);
    expect(finished).toMatchObject({ result: "blocked", attempts: 1 });
    expect(finished.reason).toContain(reason);
    const checks = (await openLedger(paths).read()).filter(
      ({ event }) => event === "check.finished",
    );
    expect(checks).toEqual([]);
  });
});
