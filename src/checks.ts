import { mkdir, writeFile } from "node:fs/promises";
import { basename, join, matchesGlob } from "node:path";
import type { Order } from "./order.ts";
import { runProcess } from "./process.ts";
import { compareTrees, writeTree, type Change, type Tree } from "./tree.ts";

type Verdict = "pass" | "fail" | "not-run";
type CheckResult = { check: string; verdict: Verdict; detail: string };

type CheckInput = {
  order: Order;
  base: Tree;
  after: Tree;
  change: Change;
  /** An empty folder of the checks' own, away from the workspace */
  dir: string;
  /** Where the factory's own TypeScript and Prettier are installed */
  factoryRoot: string;
};

/** Returns what is wrong. An empty list is a pass */
type Check = (input: CheckInput) => string[] | Promise<string[]>;

const commandTimeoutMs = 120_000;
const acceptanceDir = "factory-acceptance";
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

const silencers =
  /@ts-(ignore|nocheck|expect-error)|eslint-disable|prettier-ignore|\b(it|test|describe)\.(skip|only|todo)\b/;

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
        path.startsWith(`${acceptanceDir}/`) ||
        !order.scope.paths.some((pattern) => matchesGlob(path, pattern)),
    )
    .map((path) => `${path} is outside the order's scope`);

const checkProhibited: Check = ({ order, change }) => {
  const problems: string[] = [];
  for (const [path, { before, after }] of change) {
    const found: Record<Order["prohibited"][number], boolean> = {
      "change-existing-tests": before !== null && isTest(path),
      "change-dependencies": dependencyFiles.has(basename(path)),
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

async function runTool(
  { dir, factoryRoot }: CheckInput,
  script: string,
  args: string[],
): Promise<string[]> {
  const result = await runProcess(
    process.execPath,
    [join(factoryRoot, "node_modules", script), ...args],
    { cwd: join(dir, "project"), env: {}, timeoutMs: commandTimeoutMs },
  );
  if (result.timedOut) return ["Ran out of time"];
  if (result.code === 0) return [];
  return [
    `${result.stdout}${result.stderr}`.trim() || "Failed without any output",
  ];
}

const checkFormatting: Check = (input) =>
  runTool(input, "prettier/bin/prettier.cjs", [
    "--check",
    "--ignore-unknown",
    "--no-config",
    "--no-editorconfig",
    // The project's own ignore files can't switch this check off.
    "--ignore-path=/dev/null",
    "--",
    ...[...input.change]
      .filter(([, { after }]) => after !== null)
      .map(([path]) => path),
  ]);

const checkTypes: Check = async (input) => {
  const config = join(input.dir, "tsconfig.json");
  await writeFile(
    config,
    JSON.stringify({
      compilerOptions: {
        target: "es2025",
        module: "nodenext",
        lib: ["es2025"],
        strict: true,
        noUncheckedIndexedAccess: true,
        noEmit: true,
        skipLibCheck: true,
        allowImportingTsExtensions: true,
        erasableSyntaxOnly: true,
        types: ["node"],
        typeRoots: [join(input.factoryRoot, "node_modules/@types")],
      },
      include: ["project/**/*.ts"],
    }),
  );
  return runTool(input, "typescript/bin/tsc", ["--project", config]);
};

type TestReport = { passed: Set<string>; problems: string[] };

/**
 * Runs one test file with no network, no writing, no child processes, and nothing readable but the project.
 * An early exit counts as a failure, because the closing summary is missing.
 */
async function runTestFile(dir: string, path: string): Promise<TestReport> {
  const project = join(dir, "project");
  const result = await runProcess(
    process.execPath,
    [
      "--permission",
      `--allow-fs-read=${project}`,
      "--test-reporter=tap",
      join(project, path),
    ],
    { cwd: project, env: { TZ: "UTC" }, timeoutMs: commandTimeoutMs },
  );
  const passed = new Set<string>();
  for (const line of result.stdout.split("\n")) {
    const match = /^\s*ok \d+ - (.*)$/.exec(line);
    if (match?.[1] && !/ # (SKIP|TODO)/.test(match[1])) passed.add(match[1]);
  }
  const complete = /^# tests [1-9]/m.test(result.stdout);
  if (result.code === 0 && complete && /^# fail 0$/m.test(result.stdout)) {
    return { passed, problems: [] };
  }
  const reason = result.timedOut
    ? "ran out of time"
    : complete
      ? "has failing tests"
      : "stopped before finishing its tests";
  const output = `${result.stdout}${result.stderr}`
    .replaceAll(`${project}/`, "")
    .trim();
  return { passed, problems: [`${path} ${reason}\n${output}`] };
}

const checkProjectTests: Check = async ({ after, dir }) => {
  const files = [...after.keys()].filter((path) => /\.test\.ts$/.test(path));
  if (files.length === 0) return ["The project has no tests"];
  const problems: string[] = [];
  for (const path of files) {
    problems.push(...(await runTestFile(dir, path)).problems);
  }
  return problems;
};

const checkAcceptance: Check = async ({ order, dir }) => {
  await writeTree(join(dir, "project", acceptanceDir), order.acceptance);
  const passed = new Set<string>();
  const problems: string[] = [];
  for (const path of order.acceptance.keys()) {
    if (!path.endsWith(".test.ts")) continue;
    const report = await runTestFile(dir, `${acceptanceDir}/${path}`);
    for (const name of report.passed) passed.add(name);
    problems.push(...report.problems);
  }
  for (const { text, test } of order.doneWhen) {
    if (!passed.has(test)) problems.push(`Not met: ${text} (${test})`);
  }
  return problems;
};

/** In order. The ones marked `runsCode` only run once every earlier check has passed */
const checks: { name: string; runsCode?: true; check: Check }[] = [
  { name: "size", check: checkSize },
  { name: "scope", check: checkScope },
  { name: "prohibited effects", check: checkProhibited },
  { name: "secrets", check: checkSecrets },
  { name: "formatting", check: checkFormatting },
  { name: "types", check: checkTypes },
  { name: "project tests", runsCode: true, check: checkProjectTests },
  { name: "acceptance tests", runsCode: true, check: checkAcceptance },
];

/**
 * Judges a change in a clean copy of the project, using only the factory's own tools and rules.
 * A check that breaks counts as failed.
 */
async function runChecks(
  input: Omit<CheckInput, "change">,
): Promise<CheckResult[]> {
  const complete = { ...input, change: compareTrees(input.base, input.after) };
  await mkdir(join(input.dir, "project"));
  await writeTree(join(input.dir, "project"), input.after);
  const results: CheckResult[] = [];
  for (const { name, runsCode, check } of checks) {
    if (runsCode && results.some(({ verdict }) => verdict !== "pass")) {
      results.push({
        check: name,
        verdict: "not-run",
        detail: "An earlier check failed",
      });
      continue;
    }
    let problems: string[];
    try {
      problems = await check(complete);
    } catch (error) {
      problems = [`The check itself broke: ${String(error)}`];
    }
    results.push({
      check: name,
      verdict: problems.length === 0 ? "pass" : "fail",
      detail: problems.join("\n").slice(0, 6000),
    });
  }
  return results;
}

/** True only when every check ran and passed */
function isGreen(results: CheckResult[]): boolean {
  return (
    results.length === checks.length &&
    results.every(({ verdict }) => verdict === "pass")
  );
}

export { createDiff, isGreen, runChecks, type CheckResult };
