import { createClaudeRunner } from "./claude.ts";
import { createFakeRunner } from "./fake.ts";
import type { Runner } from "./runner.ts";

/** Turns `fake:<scenario>`, `claude` or `claude:<model>` into a runner */
function createRunner(name: string, orderDir: string): Runner {
  const [kind, option] = name.split(":", 2);
  if (kind === "fake" && option && /^[a-z0-9-]+$/.test(option)) {
    return createFakeRunner(orderDir, option);
  }
  if (kind === "claude") {
    return createClaudeRunner(option ? { model: option } : {});
  }
  throw new Error(
    `Unknown runner "${name}". Use claude, claude:<model>, fake:learns or fake:stuck`,
  );
}

export { createRunner };
