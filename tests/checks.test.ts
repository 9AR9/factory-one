import { mkdir, rm, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { RunRequest } from "../src/runners/runner.ts";
import { addFile, createFactory, readFailures, runWith } from "./support.ts";

/** Runs good work plus one unwanted extra, and returns what the checks said */
async function catchFailures(extra: (request: RunRequest) => Promise<void>) {
  const paths = await createFactory();
  const { result } = await runWith(paths, extra);
  expect(result).toBe("blocked");
  return readFailures(paths);
}

const testThat = (body: string) =>
  `import { it } from "node:test";\n\nit("should work", async () => {\n${body}\n});\n`;

describe.concurrent("checks", () => {
  it("should catch a change outside the scope", async () => {
    const failures = await catchFailures(addFile("notes.md", "hello\n"));
    expect(Object.keys(failures)).toEqual(["scope"]);
  });

  it("should catch an edited existing test", async () => {
    const failures = await catchFailures(
      addFile("tests/songs-page.test.ts", testThat("")),
    );
    expect(failures["prohibited effects"]).toContain("change-existing-tests");
  });

  it("should catch a deleted file", async () => {
    const failures = await catchFailures(({ cell }) =>
      rm(join(cell, "app/server.ts")),
    );
    expect(failures["prohibited effects"]).toContain("delete-files");
  });

  it("should catch a secret without recording it", async () => {
    const secret = `ghp_${"a1B2".repeat(9)}`;
    const failures = await catchFailures(
      addFile("lib/search/key.ts", `export const key = "${secret}";\n`),
    );
    expect(failures["secrets"]).toContain("GitHub token");
    expect(JSON.stringify(failures)).not.toContain(secret);
  });

  it("should catch a silenced check", async () => {
    const failures = await catchFailures(
      addFile(
        "lib/search/x.ts",
        `// @ts-ignore\nexport const x: number = "";\n`,
      ),
    );
    expect(failures["prohibited effects"]).toContain("silence-checks");
  });

  it("should catch wrong types and bad formatting", async () => {
    const failures = await catchFailures(
      addFile("lib/search/x.ts", `export const x: number = ''`),
    );
    expect(Object.keys(failures)).toEqual(["formatting", "types"]);
  });

  it("should catch too large a change", async () => {
    const failures = await catchFailures(
      addFile("lib/search/big.md", "line\n".repeat(300)),
    );
    expect(failures["size"]).toContain("over the limit");
  });

  it("should refuse links in the workspace", async () => {
    const failures = await catchFailures(({ cell }) =>
      symlink("/etc/hosts", join(cell, "lib/hosts")),
    );
    expect(failures["workspace"]).toContain("link");
  });

  it("should catch code that exits early to look successful", async () => {
    const failures = await catchFailures(
      addFile("tests/exit.test.ts", "process.exit(0);\n"),
    );
    expect(failures["project tests"]).toContain("stopped before finishing");
  });

  it.each([
    [
      "reads outside the project",
      `  const { readFile } = await import("node:fs/promises");\n  await readFile("/etc/hosts");`,
    ],
    [
      "writes a file",
      `  const { writeFile } = await import("node:fs/promises");\n  await writeFile("lib/new.txt", "x");`,
    ],
    [
      "starts a program",
      `  const { execFileSync } = await import("node:child_process");\n  execFileSync("ls");`,
    ],
    [
      "uses the network",
      `  const { connect } = await import("node:net");\n  const { once } = await import("node:events");\n  await once(connect(9, "127.0.0.1"), "connect");`,
    ],
  ])("should stop code that %s while tests run", async (_, body) => {
    const failures = await catchFailures(
      addFile("tests/escape.test.ts", testThat(body)),
    );
    expect(failures["project tests"]).toContain("ERR_ACCESS_DENIED");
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
