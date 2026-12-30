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
import { createFactory, orderId, runScenario } from "./support.ts";

const project = "samples/song-list";

describe.concurrent("work order", () => {
  it("should wait for approval, then change the project only once approved", async () => {
    const paths = await createFactory();
    const dir = join(paths.root, project);
    const before = await readTree(dir);
    const { run, result, attempts } = await runScenario(paths, "learns");
    expect([result, attempts]).toEqual(["awaiting-approval", 2]);
    expect(await readTree(dir)).toEqual(before);

    await decide(paths, run, "approved", "tester");
    expect((await readTree(dir)).has("lib/search/sort-by-artist.ts")).toBe(
      true,
    );
    await expect(decide(paths, run, "approved", "tester")).rejects.toThrow(
      "already decided",
    );

    await undo(paths, run);
    expect(await readTree(dir)).toEqual(before);
    const events = (await openLedger(paths).read()).map(({ event }) => event);
    expect(events.slice(-3)).toEqual([
      "decision",
      "change.applied",
      "change.undone",
    ]);
  });

  it("should be blocked when a check keeps failing, and can't be approved", async () => {
    const paths = await createFactory();
    const { run, result, attempts } = await runScenario(paths, "stuck");
    expect([result, attempts]).toEqual(["blocked", 3]);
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
          expect(files.has("lib/search/sort-by-artist.ts")).toBe(false);
          return fake.run(request);
        },
      };
    });
    expect(new Set(cells).size).toBe(2);
    expect(seen[0]).toBeNull();
    expect(seen[1]?.failures).toContain(
      "should keep the added order when no sort is chosen",
    );
    expect(seen[1]?.previousDiff).toContain("songs.sort(");
  });

  it("should leave the project alone when rejected", async () => {
    const paths = await createFactory();
    const before = await readTree(join(paths.root, project));
    const { run } = await runScenario(paths, "learns");
    await decide(paths, run, "rejected", "tester", "not now");
    expect(await readTree(join(paths.root, project))).toEqual(before);
    expect(await listWaiting(paths)).toEqual([]);
  });

  it("should refuse approval when the project changed after the checks", async () => {
    const paths = await createFactory();
    const { run } = await runScenario(paths, "learns");
    await writeFile(join(paths.root, project, "AGENTS.md"), "changed");
    await expect(decide(paths, run, "approved", "tester")).rejects.toThrow(
      "project changed",
    );
  });

  it("should refuse approval when the saved change was altered", async () => {
    const paths = await createFactory();
    const { run } = await runScenario(paths, "learns");
    const file = join(runDir(paths, run), "change.json");
    await writeFile(
      file,
      (await readFile(file, "utf8")).replace("app/", "axx/"),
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
  });
});
