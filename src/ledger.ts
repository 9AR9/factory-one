import { appendFile, mkdir, readFile } from "node:fs/promises";
import { dirname } from "node:path";
import { z } from "zod";

const common = { at: z.iso.datetime(), run: z.string(), order: z.string() };

const entrySchema = z.discriminatedUnion("event", [
  z.strictObject({
    ...common,
    event: z.literal("run.started"),
    runner: z.string(),
    orderHash: z.string(),
    baseHash: z.string(),
    /** Missing from runs made before projects were Git repositories */
    baseCommit: z.string().optional(),
  }),
  z.strictObject({
    ...common,
    event: z.literal("attempt.finished"),
    attempt: z.int(),
    outcome: z.enum(["finished", "failed", "timed-out"]),
    summary: z.string(),
    seconds: z.number(),
    costUsd: z.number().nullable(),
    tokens: z.int().nullable(),
  }),
  z.strictObject({
    ...common,
    event: z.literal("check.finished"),
    attempt: z.int(),
    check: z.string(),
    verdict: z.enum(["pass", "fail", "not-run"]),
    detail: z.string(),
  }),
  z.strictObject({
    ...common,
    event: z.literal("run.finished"),
    result: z.enum(["awaiting-approval", "blocked"]),
    reason: z.string(),
    attempts: z.int(),
    costUsd: z.number().nullable(),
    changeHash: z.string().nullable(),
  }),
  z.strictObject({
    ...common,
    event: z.literal("decision"),
    decision: z.enum(["approved", "rejected"]),
    by: z.string(),
    note: z.string(),
    changeHash: z.string(),
  }),
  z.strictObject({
    ...common,
    event: z.literal("change.applied"),
    /** Missing from changes that were copied into a folder instead */
    branch: z.string().optional(),
    commit: z.string().optional(),
  }),
  z.strictObject({ ...common, event: z.literal("change.undone") }),
]);

type Entry = z.infer<typeof entrySchema>;
type WithoutTime<T> = T extends unknown ? Omit<T, "at"> : never;

/** An append-only record with one JSON entry per line */
class Ledger {
  readonly path: string;

  constructor(path: string) {
    this.path = path;
  }

  async append(entry: WithoutTime<Entry>): Promise<void> {
    const complete = entrySchema.parse({
      at: new Date().toISOString(),
      ...entry,
    });
    await mkdir(dirname(this.path), { recursive: true });
    await appendFile(this.path, `${JSON.stringify(complete)}\n`);
  }

  /** Reads every entry. A damaged line is an error, never skipped */
  async read(): Promise<Entry[]> {
    const text = await readFile(this.path, "utf8").catch(
      (error: NodeJS.ErrnoException) => {
        if (error.code === "ENOENT") return "";
        throw error;
      },
    );
    return text
      .split("\n")
      .filter((line) => line !== "")
      .map((line, index) => {
        try {
          return entrySchema.parse(JSON.parse(line));
        } catch {
          throw new Error(`Ledger line ${index + 1} is damaged: ${this.path}`);
        }
      });
  }
}

export { Ledger, type Entry };
