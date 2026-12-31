import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import { parse } from "yaml";
import { z } from "zod";

const command = z.string().min(1);

/** A folder inside the project, with no way out of it */
const innerFolder = z
  .string()
  .regex(/^[\w@.-]+(\/[\w@.-]+)*$/)
  .refine((path) => !path.split("/").includes(".."), "must not contain ..");

const projectSchema = z.strictObject({
  repository: z.string().min(1),
  base: z.string().regex(/^\w[\w./-]*$/),
  npm: z.string().regex(/^\d+\.\d+\.\d+$/),
  setup: command.optional(),
  env: z.record(z.string().regex(/^[A-Z][A-Z0-9_]*$/), z.string()).default({}),
  checks: z
    .array(
      z.strictObject({
        name: z.string().min(1),
        in: innerFolder.default("."),
        run: command,
      }),
    )
    .min(1),
  tests: z.strictObject({
    project: command,
    acceptance: command,
    database: z
      .string()
      .regex(/^postgres:[\w.-]+$/)
      .optional(),
  }),
});

type Project = Omit<z.infer<typeof projectSchema>, "repository"> & {
  name: string;
  /** The full path of the project's Git repository */
  repository: string;
  /** The settings exactly as written, so a run can record what it used */
  text: string;
};

/** Reads `projects/<name>.yaml` and refuses anything it doesn't fully understand */
async function loadProject(root: string, name: string): Promise<Project> {
  if (!/^[a-z0-9][a-z0-9-]*$/.test(name)) {
    throw new Error(`"${name}" is not a valid project name`);
  }
  const file = `projects/${name}.yaml`;
  const text = await readFile(join(root, file), "utf8").catch(() => {
    throw new Error(`There are no project settings at ${file}`);
  });
  const parsed = projectSchema.safeParse(parse(text));
  if (!parsed.success) {
    throw new Error(`${file} is not valid:\n${z.prettifyError(parsed.error)}`);
  }
  const names = parsed.data.checks.map((check) => check.name);
  if (new Set(names).size !== names.length) {
    throw new Error(`${file} has two checks with the same name`);
  }
  const path = parsed.data.repository.replace(/^~(?=\/)/, homedir());
  const repository = isAbsolute(path) ? path : resolve(root, path);
  return { ...parsed.data, name, repository, text };
}

export { loadProject, type Project };
