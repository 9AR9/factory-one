import { findCommit, readCommit } from "../src/git.ts";
import { prepareImage } from "../src/container.ts";
import { loadProject } from "../src/project.ts";
import { createFactory } from "./support.ts";

/** Installs the test project's packages once, before tests that need them start together */
export default async function prepare(): Promise<void> {
  const { root } = await createFactory();
  const project = await loadProject(root, "greeter");
  const commit = await findCommit(project.repository, project.base);
  await prepareImage(project, await readCommit(project.repository, commit));
}
