import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { readTree, writeTree } from "../tree.ts";
import type { Runner } from "./runner.ts";

/**
 * Plays back prepared edits, so the whole flow can be tried with no account and no cost.
 * Attempt 1 copies in `rehearsal/<scenario>/1`, attempt 2 copies in `2`, and so on. The last folder repeats.
 */
function createFakeRunner(orderDir: string, scenario: string): Runner {
  return {
    name: `fake:${scenario}`,
    async run({ cell, attempt, feedback }) {
      const dir = join(orderDir, "rehearsal", scenario);
      const steps = (await readdir(dir).catch(() => [])).filter((name) =>
        /^\d+$/.test(name),
      );
      if (steps.length === 0) {
        throw new Error(`There is no rehearsal called "${scenario}"`);
      }
      // Without the failure output it has nothing to learn from.
      const step = feedback === null ? 1 : Math.min(attempt, steps.length);
      await writeTree(cell, await readTree(join(dir, String(step))));
      return {
        outcome: "finished",
        summary: `Played back prepared edit ${step} of ${steps.length}`,
        costUsd: 0,
        tokens: 0,
      };
    },
  };
}

export { createFakeRunner };
