import type { Order } from "../order.ts";

/** What went wrong on the attempt before this one */
type Feedback = { failures: string; previousDiff: string };

/**
 * Everything a coding agent is given.
 * It names no vendor, and leaves out where the order and its acceptance tests are kept.
 */
type RunRequest = {
  /** The attempt's own workspace, which is deleted afterwards */
  cell: string;
  brief: Pick<
    Order,
    "title" | "objective" | "scope" | "doneWhen" | "budgets" | "prohibited"
  >;
  attempt: number;
  feedback: Feedback | null;
  timeoutMs: number;
  /** What is left of the order's money, not the whole budget */
  maxCostUsd: number;
};

type RunResult = {
  outcome: "finished" | "failed" | "timed-out";
  summary: string;
  /** `null` when the agent didn't say, which stops the order */
  costUsd: number | null;
  tokens: number | null;
};

interface Runner {
  readonly name: string;
  run(request: RunRequest): Promise<RunResult>;
}

export type { Feedback, Runner, RunRequest, RunResult };
