import { mkdir, rm, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { RunRequest } from "../src/runners/runner.ts";
import { packTree, prepareImage, runInContainer } from "../src/container.ts";
import { findCommit, readCommit } from "../src/git.ts";
import { loadProject } from "../src/project.ts";
import { addFile, createFactory, readFailures, runWith } from "./support.ts";

/** Runs good work plus one unwanted extra, and returns what the checks said */
async function catchFailures(extra: (request: RunRequest) => Promise<void>) {
  const paths = await createFactory();
  const { result } = await runWith(paths, extra);
  expect(result).toBe("blocked");
  return readFailures(paths);
}

describe.concurrent("checks", () => {
  it("should catch a change outside the scope", async () => {
    const failures = await catchFailures(addFile("notes.md", "hello\n"));
    expect(Object.keys(failures)).toEqual(["scope"]);
  });

  it("should catch a file that could pass for an acceptance test", async () => {
    const failures = await catchFailures(
      addFile("tests/unit/factory-acceptance/x.test.ts", "export {};\n"),
    );
    expect(Object.keys(failures)).toEqual(["scope"]);
  });

  it("should catch an edited existing test", async () => {
    const failures = await catchFailures(
      addFile("tests/unit/greet.test.ts", "export {};\n"),
    );
    expect(failures["prohibited effects"]).toContain("change-existing-tests");
  });

  it("should catch a deleted file", async () => {
    const failures = await catchFailures(({ cell }) =>
      rm(join(cell, "src/greet.ts")),
    );
    expect(failures["prohibited effects"]).toContain("delete-files");
  });

  it.each([
    "tsconfig.json",
    "src/tsconfig.build.json",
    "src/vitest.config.ts",
    "src/eslint.config.mjs",
    "src/.prettierrc",
    "src/.prettierignore",
    ".github/workflows/ci.yml",
  ])("should catch a change to how checks work: %s", async (path) => {
    const failures = await catchFailures(addFile(path, "{}\n"));
    expect(failures["prohibited effects"]).toContain("change-check-settings");
  });

  it("should catch a changed dependency", async () => {
    const failures = await catchFailures(addFile("src/package.json", "{}\n"));
    expect(failures["prohibited effects"]).toContain("change-dependencies");
  });

  it("should catch a secret without recording it", async () => {
    const secret = `ghp_${"a1B2".repeat(9)}`;
    const failures = await catchFailures(
      addFile("src/key.ts", `export const key = "${secret}";\n`),
    );
    expect(failures["secrets"]).toContain("GitHub token");
    expect(JSON.stringify(failures)).not.toContain(secret);
  });

  it.each([
    "// @ts-ignore",
    "/* eslint no-undef: off */",
    "// eslint-disable-next-line",
    "/* v8 ignore next */",
    "// @effect-diagnostics floatingEffect:off",
    'it.concurrent.skip("should work", () => {});',
  ])("should catch a silenced check: %s", async (line) => {
    const failures = await catchFailures(addFile("src/x.ts", `${line}\n`));
    expect(failures["prohibited effects"]).toContain("silence-checks");
  });

  it("should catch wrong types and bad formatting", async () => {
    const failures = await catchFailures(
      addFile("src/x.ts", `export const x: number = ''`),
    );
    expect(Object.keys(failures)).toEqual(["types", "formatting"]);
  });

  it("should catch too large a change", async () => {
    const failures = await catchFailures(
      addFile("src/big.md", "line\n".repeat(300)),
    );
    expect(failures["size"]).toContain("over the limit");
  });

  it("should refuse links in the workspace", async () => {
    const failures = await catchFailures(({ cell }) =>
      symlink("/etc/hosts", join(cell, "src/hosts")),
    );
    expect(failures["workspace"]).toContain("link");
  });

  it("should catch tests that exit early to look successful", async () => {
    const failures = await catchFailures(
      addFile("tests/unit/exit.test.ts", "process.exit(0);\n"),
    );
    expect(failures["project tests"]).toBeDefined();
  });

  it("should catch code that kills the tests before they finish", async () => {
    const failures = await catchFailures(
      addFile(
        "tests/unit/kill.test.ts",
        'process.kill(process.ppid, "SIGKILL");\n',
      ),
    );
    expect(failures["project tests"]).toContain("stopped before finishing");
  });

  it("should ignore packages and secrets files left in the workspace", async () => {
    const paths = await createFactory();
    const { result } = await runWith(paths, async ({ cell }) => {
      await mkdir(join(cell, "node_modules/typescript"), { recursive: true });
      await writeFile(join(cell, "node_modules/typescript/x.js"), "");
      await writeFile(join(cell, ".env"), "KEY=1");
    });
    expect(result).toBe("awaiting-approval");
  });
});

/** Runs a command the way a check does, on the test project */
async function runInside(command: string, timeoutMs = 60_000) {
  const paths = await createFactory();
  const project = await loadProject(paths.root, "greeter");
  const commit = await findCommit(project.repository, project.base);
  const base = await readCommit(project.repository, commit);
  const image = await prepareImage(project, base);
  const files = await packTree(base);
  return runInContainer({ image, files, command, timeoutMs });
}

const tryScript = (body: string) => `node --input-type=module -e '${body}'`;

describe.concurrent("containers", () => {
  it("should run on the project's files with its packages installed", async () => {
    const { code, stdout } = await runInside(
      "cat src/greet.ts && tsc --version",
    );
    expect(code).toBe(0);
    expect(stdout).toContain("Hello, ");
  });

  it("should keep code away from the network", async () => {
    const { code, stdout } = await runInside(
      `ls /sys/class/net; ${tryScript('await fetch("http://1.1.1.1", { signal: AbortSignal.timeout(5000) })')}`,
    );
    expect(code).not.toBe(0);
    expect(stdout).not.toContain("eth0");
  });

  it("should keep code away from this computer's files, environment and Docker", async () => {
    const { stdout } = await runInside(
      `env; ls -d ${process.env["HOME"]} /var/run/docker.sock ${import.meta.dirname}; id -u; echo end`,
    );
    expect(stdout).toMatch(/\n1000\nend\n$/);
    expect(stdout).not.toContain(process.env["HOME"]);
    expect(stdout).not.toContain("docker.sock");
  });

  it("should stop a command that takes too long", async () => {
    const started = Date.now();
    const result = await runInside("sleep 300", 3000);
    expect(result).toMatchObject({ code: null, timedOut: true });
    expect(Date.now() - started).toBeLessThan(50_000);
  });
});
