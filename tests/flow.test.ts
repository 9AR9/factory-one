import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  decide,
  listWaiting,
  openLedger,
  runDir,
  runOrder,
  undo,
} from "../src/factory.ts";
import { createFakeRunner } from "../src/runners/fake.ts";
import type { Feedback } from "../src/runners/runner.ts";
import { readTree } from "../src/tree.ts";
import {
  createFactory,
  git,
  orderId,
  projectDir,
  runScenario,
} from "./support.ts";

const branch = `factory/${orderId}`;

/** Everything a person could notice changing in their copy of the project */
const readState = async (dir: string) => ({
  files: await readTree(dir),
  head: git(dir, "symbolic-ref", "HEAD"),
  status: git(dir, "status", "--porcelain"),
  branches: git(dir, "for-each-ref", "--format=%(refname) %(objectname)"),
});

describe.concurrent("work order", () => {
  it("should wait for approval, then put the change on a new branch only once approved", async () => {
    const paths = await createFactory();
    const dir = projectDir(paths);
    // Work in progress must be left alone, and must not end up on the branch.
    await writeFile(join(dir, "src/greet.ts"), "unfinished");
    await writeFile(join(dir, "notes.txt"), "mine");
    const before = await readState(dir);
    const { run, result, attempts } = await runScenario(paths, "learns");
    expect([result, attempts]).toEqual(["awaiting-approval", 2]);
    expect(await readState(dir)).toEqual(before);

    expect(await decide(paths, run, "approved", "tester")).toBe(branch);
    const after = await readState(dir);
    expect({ ...after, branches: "" }).toEqual({ ...before, branches: "" });
    expect(git(dir, "diff", "--name-status", `main...${branch}`)).toBe(
      "A\tsrc/say-goodbye.ts",
    );
    expect(git(dir, "rev-parse", `${branch}~1`)).toBe(
      git(dir, "rev-parse", "main"),
    );
    expect(git(dir, "log", "-1", "--format=%s", branch)).toBe(
      "feat: say goodbye",
    );
    await expect(decide(paths, run, "approved", "tester")).rejects.toThrow(
      "already decided",
    );

    await undo(paths, run);
    expect(await readState(dir)).toEqual(before);
    const events = (await openLedger(paths).read()).map(({ event }) => event);
    expect(events.slice(-3)).toEqual([
      "decision",
      "change.applied",
      "change.undone",
    ]);
  });

  it("should keep a branch that someone has added to", async () => {
    const paths = await createFactory();
    const dir = projectDir(paths);
    const { run } = await runScenario(paths, "learns");
    await decide(paths, run, "approved", "tester");
    git(dir, "switch", "--quiet", branch);
    await expect(undo(paths, run)).rejects.toThrow("checked out");
    git(dir, "commit", "--quiet", "--allow-empty", "--message=chore: more");
    git(dir, "switch", "--quiet", "main");
    await expect(undo(paths, run)).rejects.toThrow("newer commits");
  });

  it("should be blocked when a check keeps failing, and can't be approved", async () => {
    const paths = await createFactory();
    const { run, result, attempts } = await runScenario(paths, "stuck");
    expect([result, attempts]).toEqual(["blocked", 2]);
    expect(await listWaiting(paths)).toEqual([]);
    await expect(decide(paths, run, "approved", "tester")).rejects.toThrow(
      "did not pass",
    );
  });

  it("should give the next attempt the failure and a clean workspace", async () => {
    const paths = await createFactory();
    const seen: (Feedback | null)[] = [];
    const cells: string[] = [];
    await runOrder(paths, orderId, ({ dir }) => {
      const fake = createFakeRunner(dir, "learns");
      return {
        name: "watching",
        async run(request) {
          seen.push(request.feedback);
          cells.push(request.cell);
          const files = await readTree(request.cell);
          expect(files.has("src/say-goodbye.ts")).toBe(false);
          return fake.run(request);
        },
      };
    });
    expect(new Set(cells).size).toBe(2);
    expect(seen[0]).toBeNull();
    expect(seen[1]?.failures).toContain(
      "should leave out spaces around the name",
    );
    expect(seen[1]?.previousDiff).toContain("Goodbye, ${name}!");
  });

  it("should leave the project alone when rejected", async () => {
    const paths = await createFactory();
    const before = await readState(projectDir(paths));
    const { run } = await runScenario(paths, "learns");
    expect(
      await decide(paths, run, "rejected", "tester", "not now"),
    ).toBeNull();
    expect(await readState(projectDir(paths))).toEqual(before);
    expect(await listWaiting(paths)).toEqual([]);
  });

  it("should start the branch from the commit that was checked, even if the project moved on", async () => {
    const paths = await createFactory();
    const dir = projectDir(paths);
    const checked = git(dir, "rev-parse", "main");
    const { run } = await runScenario(paths, "learns");
    git(dir, "commit", "--quiet", "--allow-empty", "--message=chore: later");
    await decide(paths, run, "approved", "tester");
    expect(git(dir, "rev-parse", `${branch}~1`)).toBe(checked);
  });

  it("should refuse approval, and record none, when the branch already exists", async () => {
    const paths = await createFactory();
    const { run } = await runScenario(paths, "learns");
    git(projectDir(paths), "branch", branch);
    await expect(decide(paths, run, "approved", "tester")).rejects.toThrow(
      "already has a branch",
    );
    expect(await listWaiting(paths)).toHaveLength(1);
  });

  it("should refuse approval when the order or the project settings changed after the checks", async () => {
    const paths = await createFactory();
    const { run } = await runScenario(paths, "learns");
    const file = join(paths.root, "projects/greeter.yaml");
    await writeFile(file, `${await readFile(file, "utf8")}# changed\n`);
    await expect(decide(paths, run, "approved", "tester")).rejects.toThrow(
      "order changed",
    );
  });

  it("should refuse approval when the saved change was altered", async () => {
    const paths = await createFactory();
    const { run } = await runScenario(paths, "learns");
    const file = join(runDir(paths, run), "change.json");
    await writeFile(
      file,
      (await readFile(file, "utf8")).replace("src/", "sxx/"),
    );
    await expect(decide(paths, run, "approved", "tester")).rejects.toThrow(
      "not the one that was checked",
    );
  });

  it("should stop when the ledger is damaged", async () => {
    const paths = await createFactory();
    await runScenario(paths, "learns");
    await writeFile(openLedger(paths).path, "{oops\n");
    await expect(runScenario(paths, "learns")).rejects.toThrow("damaged");
  });

  it("should refuse an order that asks for something the factory can't enforce", async () => {
    const paths = await createFactory();
    const file = join(paths.root, "orders", orderId, "order.yaml");
    const text = await readFile(file, "utf8");
    await writeFile(
      file,
      text.replace("network: []", "network: [example.com]"),
    );
    await expect(runScenario(paths, "learns")).rejects.toThrow("network");
    await writeFile(file, text.replace("- delete-files", "- be-evil"));
    await expect(runScenario(paths, "learns")).rejects.toThrow("not valid");
    await writeFile(file, text.replace("  - change-check-settings\n", ""));
    await expect(runScenario(paths, "learns")).rejects.toThrow("must include");
  });
});
