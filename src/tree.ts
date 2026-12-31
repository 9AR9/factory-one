import { createHash } from "node:crypto";
import { mkdir, readdir, readFile, stat, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

/** File contents by path, relative to a project folder, with `/` separators */
type Tree = Map<string, Buffer>;

/** Contents before and after, by path. `null` means the file does not exist */
type Change = Map<string, { before: Buffer | null; after: Buffer | null }>;

const maxFileBytes = 5_000_000;
const skippedNames = new Set([
  "node_modules",
  ".git",
  ".next",
  ".factory",
  ".DS_Store",
  "dist",
]);

/** Secrets files and generated folders never enter or leave a workspace */
function isSkipped(name: string): boolean {
  return (
    skippedNames.has(name) ||
    (name.startsWith(".env") && name !== ".env.example")
  );
}

/** Reads every file under `dir`. Links and oversized files are refused */
async function readTree(dir: string): Promise<Tree> {
  const tree: Tree = new Map();
  async function visit(prefix: string): Promise<void> {
    const entries = await readdir(join(dir, prefix), { withFileTypes: true });
    entries.sort((a, b) => (a.name < b.name ? -1 : 1));
    for (const entry of entries) {
      if (isSkipped(entry.name)) continue;
      const path = prefix === "" ? entry.name : `${prefix}/${entry.name}`;
      if (entry.isDirectory()) {
        await visit(path);
      } else if (!entry.isFile()) {
        throw new Error(`${path} is a link or special file, which is refused`);
      } else if ((await stat(join(dir, path))).size > maxFileBytes) {
        throw new Error(`${path} is larger than ${maxFileBytes} bytes`);
      } else {
        tree.set(path, await readFile(join(dir, path)));
      }
    }
  }
  await visit("");
  return tree;
}

async function writeTree(dir: string, tree: Tree): Promise<void> {
  for (const [path, content] of tree) {
    await mkdir(dirname(join(dir, path)), { recursive: true });
    await writeFile(join(dir, path), content);
  }
}

function hashTree(tree: Tree): string {
  const hash = createHash("sha256");
  for (const path of [...tree.keys()].sort()) {
    const content = tree.get(path) ?? Buffer.alloc(0);
    hash.update(`${JSON.stringify(path)}:${content.length}:`).update(content);
  }
  return hash.digest("hex");
}

function compareTrees(before: Tree, after: Tree): Change {
  const change: Change = new Map();
  for (const path of [...new Set([...before.keys(), ...after.keys()])].sort()) {
    const old = before.get(path) ?? null;
    const now = after.get(path) ?? null;
    if (old === null || now === null || !old.equals(now)) {
      change.set(path, { before: old, after: now });
    }
  }
  return change;
}

function serializeChange(change: Change): string {
  return JSON.stringify(
    [...change].map(([path, { before, after }]) => ({
      path,
      before: before?.toString("base64") ?? null,
      after: after?.toString("base64") ?? null,
    })),
  );
}

function parseChange(text: string): Change {
  const files = JSON.parse(text) as {
    path: string;
    before: string | null;
    after: string | null;
  }[];
  const decode = (value: string | null) =>
    value === null ? null : Buffer.from(value, "base64");
  return new Map(
    files.map(({ path, before, after }) => [
      path,
      { before: decode(before), after: decode(after) },
    ]),
  );
}

export {
  compareTrees,
  hashTree,
  parseChange,
  readTree,
  serializeChange,
  writeTree,
  type Change,
  type Tree,
};
