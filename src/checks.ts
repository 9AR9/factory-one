import { randomBytes } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { basename, join, matchesGlob } from "node:path";
import { z } from "zod";
import { packTree, runInContainer } from "./container.ts";
import { acceptanceFolder, type Order } from "./order.ts";
import { runProcess, type ProcessResult } from "./process.ts";
import type { Project } from "./project.ts";
import { compareTrees, writeTree, type Change, type Tree } from "./tree.ts";

type Verdict = "pass" | "fail" | "not-run";
type CheckResult = { check: string; verdict: Verdict; detail: string };
type TimedResult = CheckResult & { seconds: number };

type CheckInput = {
  order: Order;
  base: Tree;
  after: Tree;
  change: Change;
  /** An empty folder of the checks' own, away from the workspace */
  dir: string;
};

/** Returns what is wrong. An empty list is a pass */
type Check = (input: CheckInput) => string[] | Promise<string[]>;

const commandTimeoutMs = 120_000;
const isTest = (path: string) =>
  /(^|\/)tests?\/|\.(test|spec)\.[cm]?[jt]sx?$/.test(path);

const dependencyFiles = new Set([
  "package.json",
  "package-lock.json",
  "npm-shrinkwrap.json",
  "pnpm-lock.yaml",
  "yarn.lock",
  ".npmrc",
]);

/** Files that decide how a project is checked, wherever they are */
const checkSettings =
  /^(tsconfig.*\.json|.+\.config\.[cm]?[jt]s|vitest\..+|\.(prettier|eslint|editorconfig|nvmrc|git).*|Dockerfile.*)$/;
const checkSettingsFolders = new Set([".github", ".husky"]);

const isCheckSetting = (path: string) =>
  checkSettings.test(basename(path)) ||
  path.split("/").some((folder) => checkSettingsFolders.has(folder));

const silencers =
  /@ts-(ignore|nocheck|expect-error)|eslint-disable|\/\*\s*eslint\s|prettier-ignore|@effect-diagnostics|\b(v8|c8|istanbul) ignore\b|\b(it|test|describe|suite)(\.\w+)*\.(skip|only|todo|fails|fixme|skipIf|runIf)\b/;

const secretPatterns: [string, RegExp][] = [
  ["a private key", /-----BEGIN [A-Z ]*PRIVATE KEY-----/],
  ["an AWS key", /\bAKIA[0-9A-Z]{16}\b/],
  ["a GitHub token", /\b(gh[pousr]_\w{30,}|github_pat_\w{30,})/],
  ["an API key", /\bsk-[A-Za-z0-9_-]{20,}/],
  ["a Slack token", /\bxox[abeoprs]-[\w-]{10,}/],
  [
    "a hard-coded credential",
    /(password|passwd|secret|token|api_?key)["']?\s*[:=]\s*["'`][^"'`\s]{12,}["'`]/i,
  ],
];

function addedLines(before: Buffer | null, after: Buffer | null): string[] {
  const old = new Set(before?.toString("utf8").split("\n"));
  return (after?.toString("utf8").split("\n") ?? []).filter(
    (line) => !old.has(line),
  );
}

/** Counts lines in a unified diff that were added or removed */
function countChangedLines(diff: string): number {
  let count = 0;
  let inHunk = false;
  for (const line of diff.split("\n")) {
    if (line.startsWith("diff --git ")) inHunk = false;
    else if (line.startsWith("@@")) inHunk = true;
    else if (inHunk && /^[+-]/.test(line)) count += 1;
  }
  return count;
}

/** Shows a change as a unified diff, using Git without needing a repository */
async function createDiff(dir: string, change: Change): Promise<string> {
  const sides: { a: Tree; b: Tree } = { a: new Map(), b: new Map() };
  for (const [path, { before, after }] of change) {
    if (before !== null) sides.a.set(path, before);
    if (after !== null) sides.b.set(path, after);
  }
  for (const side of ["a", "b"] as const) {
    await mkdir(join(dir, side), { recursive: true });
    await writeTree(join(dir, side), sides[side]);
  }
  const result = await runProcess(
    "git",
    [
      "diff",
      "--no-index",
      "--no-prefix",
      "--no-color",
      "--no-ext-diff",
      "--no-textconv",
      "a",
      "b",
    ],
    {
      cwd: dir,
      env: {
        PATH: process.env["PATH"] ?? "",
        GIT_CONFIG_GLOBAL: "/dev/null",
        GIT_CONFIG_NOSYSTEM: "1",
        GIT_CEILING_DIRECTORIES: dir,
      },
      timeoutMs: commandTimeoutMs,
    },
  );
  // Git exits with 1 when the two sides differ, and higher when it fails.
  if (result.code !== 0 && result.code !== 1) {
    throw new Error(`Git could not show the change: ${result.stderr}`);
  }
  return result.stdout;
}

const checkSize: Check = async ({ order, change, dir }) => {
  if (change.size === 0) return ["Nothing was changed"];
  const problems: string[] = [];
  for (const [path, { after }] of change) {
    if (after?.includes(0)) problems.push(`${path} is not a text file`);
  }
  await mkdir(join(dir, "diff"));
  const lines = countChangedLines(await createDiff(join(dir, "diff"), change));
  const limit = order.budgets.diffLines;
  if (lines > limit) {
    problems.push(`${lines} changed lines is over the limit of ${limit}`);
  }
  return problems;
};

const checkScope: Check = ({ order, change }) =>
  [...change.keys()]
    .filter(
      (path) =>
        path.split("/").includes(acceptanceFolder) ||
        !order.scope.paths.some((pattern) => matchesGlob(path, pattern)),
    )
    .map((path) => `${path} is outside the order's scope`);

const checkProhibited: Check = ({ order, change }) => {
  const problems: string[] = [];
  for (const [path, { before, after }] of change) {
    const found: Record<Order["prohibited"][number], boolean> = {
      "change-existing-tests": before !== null && isTest(path),
      "change-dependencies": dependencyFiles.has(basename(path)),
      "change-check-settings": isCheckSetting(path),
      "add-migrations": path.split("/").includes("migrations"),
      "delete-files": after === null,
      "silence-checks": addedLines(before, after).some((line) =>
        silencers.test(line),
      ),
    };
    for (const effect of order.prohibited) {
      if (found[effect]) problems.push(`${path}: ${effect} is prohibited`);
    }
  }
  return problems;
};

const checkSecrets: Check = ({ change }) =>
  [...change].flatMap(([path, { before, after }]) =>
    secretPatterns
      .filter(([, pattern]) =>
        addedLines(before, after).some((line) => pattern.test(line)),
      )
      // The value itself is left out, because this text is recorded.
      .map(([kind]) => `${path} looks like it contains ${kind}`),
  );

/** Keeps the start and the end of long output, where the useful parts usually are */
function shorten(text: string): string {
  const limit = 6000;
  if (text.length <= limit) return text;
  return `${text.slice(0, limit / 3)}\n[...]\n${text.slice((-limit * 2) / 3)}`;
}

/** Runs one check. A check that breaks counts as failed */
async function judge(
  check: string,
  find: () => string[] | Promise<string[]>,
): Promise<TimedResult> {
  const started = Date.now();
  let problems: string[];
  try {
    problems = await find();
  } catch (error) {
    problems = [`The check itself broke: ${String(error)}`];
  }
  return {
    check,
    verdict: problems.length === 0 ? "pass" : "fail",
    detail: shorten(problems.join("\n")),
    seconds: (Date.now() - started) / 1000,
  };
}

const readOutput = ({ stdout, stderr }: ProcessResult) =>
  `${stdout}\n${stderr}`.trim();

function explainExit(result: ProcessResult): string[] {
  if (result.timedOut) return [`Ran out of time\n${readOutput(result)}`];
  if (result.code === 0) return [];
  return [readOutput(result) || `Failed with exit code ${result.code}`];
}

const reportSchema = z.object({
  success: z.boolean(),
  testResults: z.array(
    z.object({
      assertionResults: z.array(
        z.object({
          title: z.string(),
          status: z.string(),
          failureMessages: z.array(z.string()).nullish(),
        }),
      ),
    }),
  ),
});

type TestReport = { passed: Set<string>; problems: string[] };

/** Runs Vitest in a container. No readable report, or no passing test, is a failure */
async function runTests(
  project: Project,
  image: string,
  files: Buffer,
  command: string,
): Promise<TestReport> {
  const marker = `report-${randomBytes(8).toString("hex")}`;
  const result = await runInContainer({
    image,
    files,
    env: project.env,
    database: project.tests.database,
    command: `${command} --reporter=default --reporter=json --outputFile.json=/tmp/report.json
code=$?
printf '\\n%s\\n' ${marker}
cat /tmp/report.json
exit $code`,
  });
  const [output = "", report = ""] = result.stdout.split(`\n${marker}\n`);
  const problems = explainExit({ ...result, stdout: output });
  let parsed;
  try {
    parsed = reportSchema.parse(JSON.parse(report));
  } catch {
    return {
      passed: new Set(),
      problems: [...problems, "The tests stopped before finishing"],
    };
  }
  const tests = parsed.testResults.flatMap((file) => file.assertionResults);
  const passed = new Set(
    tests.filter(({ status }) => status === "passed").map(({ title }) => title),
  );
  // The same name can be used twice, and then both have to pass.
  for (const { title, status } of tests) {
    if (status !== "passed") passed.delete(title);
  }
  if (problems.length === 0 && !parsed.success) {
    problems.push("The report says that tests failed");
  }
  if (passed.size === 0) problems.push("No test passed");
  const failures = tests
    .filter(({ status }) => status === "failed")
    .map(
      ({ title, failureMessages }) =>
        `Failed: ${title}\n${(failureMessages ?? []).join("\n").slice(0, 800)}`,
    );
  return { passed, problems: [...failures, ...problems] };
}

/** Runs tasks a few at a time, because each one can use gigabytes of memory */
async function runLimited<T>(tasks: (() => Promise<T>)[]): Promise<T[]> {
  const results: T[] = [];
  const queue = [...tasks.entries()];
  const work = async () => {
    for (let next = queue.shift(); next; next = queue.shift()) {
      results[next[0]] = await next[1]();
    }
  };
  await Promise.all(Array.from({ length: 3 }, work));
  return results;
}

const listProjectTasks = (project: Project, image: string, files: Buffer) => [
  () =>
    judge(
      "project tests",
      async () =>
        (await runTests(project, image, files, project.tests.project)).problems,
    ),
  ...project.checks.map(
    ({ name, in: folder, run }) =>
      () =>
        judge(name, async () =>
          explainExit(
            await runInContainer({
              image,
              files,
              folder,
              command: run,
              env: project.env,
            }),
          ),
        ),
  ),
];

/** Runs the checks that a project's settings describe, each in its own container */
const runProjectChecks = (
  project: Project,
  image: string,
  files: Buffer,
): Promise<TimedResult[]> =>
  runLimited(listProjectTasks(project, image, files));

async function checkAcceptance(
  { order, after }: CheckInput,
  image: string,
): Promise<string[]> {
  const files = await packTree(new Map([...after, ...order.acceptance]));
  const { passed, problems } = await runTests(
    order.project,
    image,
    files,
    `${order.project.tests.acceptance} ${acceptanceFolder}/`,
  );
  for (const { text, test } of order.doneWhen) {
    if (!passed.has(test)) problems.unshift(`Not met: ${text} (${test})`);
  }
  return problems;
}

/** The factory's own rules. They only read the change, and run none of it */
const rules: { name: string; check: Check }[] = [
  { name: "size", check: checkSize },
  { name: "scope", check: checkScope },
  { name: "prohibited effects", check: checkProhibited },
  { name: "secrets", check: checkSecrets },
];

const listChecks = ({ project }: Order) => [
  ...rules.map(({ name }) => name),
  "project tests",
  ...project.checks.map(({ name }) => name),
  "acceptance tests",
];

/**
 * Judges a change. The factory's rules come first, and nothing from the change runs unless they all pass.
 * Then every other check runs in a container of its own.
 */
async function runChecks(
  input: Omit<CheckInput, "change"> & { image: string },
): Promise<CheckResult[]> {
  const { order, base, after, image } = input;
  const complete = { ...input, change: compareTrees(base, after) };
  const results: CheckResult[] = [];
  for (const { name, check } of rules) {
    results.push(await judge(name, () => check(complete)));
  }
  if (results.some(({ verdict }) => verdict !== "pass")) {
    for (const check of listChecks(order).slice(rules.length)) {
      results.push({
        check,
        verdict: "not-run",
        detail: "An earlier check failed",
      });
    }
  } else {
    const files = await packTree(after);
    results.push(
      ...(await runLimited([
        ...listProjectTasks(order.project, image, files),
        () => judge("acceptance tests", () => checkAcceptance(complete, image)),
      ])),
    );
  }
  return results.map(({ check, verdict, detail }) => ({
    check,
    verdict,
    detail,
  }));
}

/** True only when every check this order needs has run and passed */
function isGreen(order: Order, results: CheckResult[]): boolean {
  const passed = results
    .filter(({ verdict }) => verdict === "pass")
    .map(({ check }) => check);
  return (
    results.length === passed.length &&
    JSON.stringify(passed) === JSON.stringify(listChecks(order))
  );
}

export { createDiff, isGreen, runChecks, runProjectChecks, type CheckResult };
