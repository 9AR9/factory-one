import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** Gives `use` a fresh folder, and deletes the folder whatever happens */
export async function withTempDir<T>(
  name: string,
  use: (dir: string) => Promise<T>,
): Promise<T> {
  // The real path matters on macOS, where the temporary folder is a link.
  const dir = await realpath(await mkdtemp(join(tmpdir(), `${name}-`)));
  try {
    return await use(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
