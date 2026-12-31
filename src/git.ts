import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { runProcess } from "./process.ts";
import { withTempDir } from "./temp.ts";
import {
  compareTrees,
  readTree,
  serializeChange,
  type Change,
  type Tree,
} from "./tree.ts";

/** Runs Git in a project's repository, without the repository's hooks */
async function git(
  repository: string,
  args: string[],
  options: { index?: string; input?: Buffer } = {},
): Promise<string> {
  const env: Record<string, string> = { GIT_TERMINAL_PROMPT: "0" };
  // Git finds the person's name and email through HOME.
  for (const name of ["PATH", "HOME"]) env[name] = process.env[name] ?? "";
  if (options.index !== undefined) env["GIT_INDEX_FILE"] = options.index;
  const result = await runProcess(
    "git",
    ["-c", "core.hooksPath=/dev/null", "--literal-pathspecs", ...args],
    {
      cwd: repository,
      env,
      timeoutMs: 120_000,
      ...(options.input === undefined ? {} : { input: options.input }),
    },
  );
  if (result.code !== 0) {
    throw new Error(
      `Git could not ${args[0]} in ${repository}: ${result.stderr.trim() || "no reason given"}`,
    );
  }
  return result.stdout.trimEnd();
}

/** Finds the commit a local branch is at */
const findCommit = (repository: string, branch: string): Promise<string> =>
  git(repository, ["rev-parse", "--verify", `refs/heads/${branch}^{commit}`]);

/** Reads a commit's files without touching the repository's folder or index */
async function readCommit(repository: string, commit: string): Promise<Tree> {
  return withTempDir("factory-base", async (dir) => {
    const index = join(dir, "index");
    const files = join(dir, "files");
    await mkdir(files);
    await git(repository, ["read-tree", commit], { index });
    await git(repository, ["checkout-index", "--all", `--prefix=${files}/`], {
      index,
    });
    return readTree(files);
  });
}

async function hasBranch(repository: string, branch: string): Promise<boolean> {
  const found = await git(repository, [
    "for-each-ref",
    "--format=%(refname)",
    `refs/heads/${branch}`,
  ]);
  return found !== "";
}

/**
 * Commits a change to a new branch that starts at `base`, and returns the commit.
 * The open files, the index and the current branch stay as they are.
 */
async function createBranch(
  repository: string,
  base: string,
  branch: string,
  change: Change,
  message: string,
): Promise<string> {
  return withTempDir("factory-commit", async (dir) => {
    const index = join(dir, "index");
    await git(repository, ["read-tree", base], { index });
    for (const [path, { after }] of change) {
      if (after === null) {
        await git(repository, ["update-index", "--force-remove", "--", path], {
          index,
        });
        continue;
      }
      const existing = await git(
        repository,
        ["ls-files", "--stage", "-z", "--", path],
        { index },
      );
      const mode = existing.split(" ")[0] || "100644";
      const blob = await git(
        repository,
        ["hash-object", "-w", "--stdin", `--path=${path}`],
        { input: after },
      );
      await git(
        repository,
        ["update-index", "--add", "--cacheinfo", `${mode},${blob},${path}`],
        { index },
      );
    }
    const tree = await git(repository, ["write-tree"], { index });
    const commit = await git(repository, [
      "commit-tree",
      tree,
      "-p",
      base,
      "-m",
      message,
    ]);
    const saved = compareTrees(
      await readCommit(repository, base),
      await readCommit(repository, commit),
    );
    if (serializeChange(saved) !== serializeChange(change)) {
      throw new Error("The commit would not match the change that was checked");
    }
    // The zeros make Git refuse if the branch exists by now.
    await git(repository, [
      "update-ref",
      `refs/heads/${branch}`,
      commit,
      "0".repeat(commit.length),
    ]);
    return commit;
  });
}

/** Deletes a branch, but only while it is still at `commit` and nobody has it open */
async function deleteBranch(
  repository: string,
  branch: string,
  commit: string,
): Promise<void> {
  const ref = `refs/heads/${branch}`;
  const open = await git(repository, ["worktree", "list", "--porcelain"]);
  if (open.split("\n").includes(`branch ${ref}`)) {
    throw new Error(
      `${branch} is checked out, so nothing was undone. Switch to another branch first`,
    );
  }
  if ((await findCommit(repository, branch)) !== commit) {
    throw new Error(`${branch} has newer commits, so nothing was undone`);
  }
  await git(repository, ["update-ref", "-d", ref, commit]);
}

export { createBranch, deleteBranch, findCommit, hasBranch, readCommit };
