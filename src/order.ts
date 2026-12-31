import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { parse } from "yaml";
import { z } from "zod";
import { loadProject, type Project } from "./project.ts";
import { readTree, type Tree } from "./tree.ts";

/** Every effect an order can prohibit. Each one is enforced in `checks.ts` */
const prohibitedEffects = [
  "change-existing-tests",
  "change-dependencies",
  "change-check-settings",
  "add-migrations",
  "delete-files",
  "silence-checks",
] as const;

/** Without these, a change could decide how it is judged */
const alwaysProhibited = [
  "change-dependencies",
  "change-check-settings",
] as const;

/** Every acceptance test is in a folder with this name, at the place in the project where it runs */
const acceptanceFolder = "factory-acceptance";

const orderSchema = z.strictObject({
  title: z.string().min(1),
  project: z.string().min(1),
  /** The first line of the commit that approval makes */
  commit: z
    .string()
    .regex(/^[a-z]+(\([\w-]+\))?!?: \S.*$/)
    .max(100),
  objective: z.string().min(1),
  scope: z.strictObject({
    paths: z.array(z.string().min(1)).min(1),
    tools: z.array(z.enum(["read", "edit"])).min(1),
    // This version has no way to grant some network access safely, so an order
    // that asks for any is refused rather than quietly run without it.
    network: z.array(z.string()).max(0, "network access is not supported yet"),
  }),
  doneWhen: z
    .array(z.strictObject({ text: z.string().min(1), test: z.string().min(1) }))
    .min(1),
  budgets: z.strictObject({
    attempts: z.int().min(1).max(10),
    minutes: z.number().positive(),
    costUsd: z.number().positive(),
    tokens: z.int().positive(),
    diffLines: z.int().positive(),
  }),
  prohibited: z
    .array(z.enum(prohibitedEffects))
    .refine(
      (listed) => alwaysProhibited.every((effect) => listed.includes(effect)),
      `must include ${alwaysProhibited.join(" and ")}`,
    ),
});

type OrderSpec = z.infer<typeof orderSchema>;

type Order = Omit<OrderSpec, "project"> & {
  id: string;
  /** The order's own folder, which the coding agent never sees */
  dir: string;
  project: Project;
  acceptance: Tree;
  /** Identifies the exact order, project settings and acceptance tests that were used */
  hash: string;
};

/** Reads `orders/<id>/order.yaml` and refuses anything it doesn't fully understand */
async function loadOrder(root: string, id: string): Promise<Order> {
  if (!/^[a-z0-9][a-z0-9-]*$/.test(id)) {
    throw new Error(`"${id}" is not a valid order name`);
  }
  const dir = join(root, "orders", id);
  const text = await readFile(join(dir, "order.yaml"), "utf8").catch(() => {
    throw new Error(`There is no work order at orders/${id}/order.yaml`);
  });
  const parsed = orderSchema.safeParse(parse(text));
  if (!parsed.success) {
    throw new Error(
      `orders/${id}/order.yaml is not valid:\n${z.prettifyError(parsed.error)}`,
    );
  }
  const project = await loadProject(root, parsed.data.project);
  const acceptance = await readTree(join(dir, "acceptance"));
  const paths = [...acceptance.keys()];
  if (!paths.some((path) => /\.test\.tsx?$/.test(path))) {
    throw new Error(
      `orders/${id}/acceptance has no .test.ts or .test.tsx files`,
    );
  }
  for (const path of paths) {
    if (!path.split("/").slice(0, -1).includes(acceptanceFolder)) {
      throw new Error(`${path} must be in a folder called ${acceptanceFolder}`);
    }
  }
  const hash = createHash("sha256").update(text).update(project.text);
  for (const [path, content] of acceptance) hash.update(path).update(content);
  return {
    ...parsed.data,
    id: basename(dir),
    dir,
    project,
    acceptance,
    hash: hash.digest("hex"),
  };
}

export { acceptanceFolder, loadOrder, type Order };
