import { z } from "zod";
import { runProcess } from "../process.ts";
import type { Runner, RunRequest } from "./runner.ts";

const resultSchema = z.object({
  type: z.literal("result"),
  subtype: z.string(),
  is_error: z.boolean(),
  result: z.string().optional(),
  total_cost_usd: z.number(),
  usage: z.object({
    input_tokens: z.int(),
    output_tokens: z.int(),
    cache_creation_input_tokens: z.int().default(0),
    cache_read_input_tokens: z.int().default(0),
  }),
});

const toolNames = { read: ["Read", "Glob", "Grep"], edit: ["Edit", "Write"] };

/** The only variables Claude Code is given: enough to start and to sign in */
const passedVariables = [
  "PATH",
  "HOME",
  "USER",
  "LANG",
  "TMPDIR",
  "ANTHROPIC_API_KEY",
  "CLAUDE_CODE_OAUTH_TOKEN",
];

function buildPrompt({ brief, feedback }: RunRequest): string {
  const list = (items: string[]) => items.map((item) => `- ${item}`).join("\n");
  const parts = [
    `# Work order: ${brief.title}`,
    brief.objective,
    `## Done when\n${list(brief.doneWhen.map(({ text }) => text))}`,
    `## Limits
${list([
  `Change only files matching: ${brief.scope.paths.join(", ")}`,
  `Change at most ${brief.budgets.diffLines} lines in total`,
  ...brief.prohibited.map((effect) => `Do not ${effect.replaceAll("-", " ")}`),
  "Format code the way Prettier does with its default settings",
])}`,
    "Read AGENTS.md first if there is one. Work only in the current folder. You cannot run commands. Independent checks run after you finish, and you will be told what failed.",
  ];
  if (feedback !== null) {
    parts.push(
      `## Your previous attempt was rejected\nThe files are back to how they were before it. Fix the cause of these failures.\n\n${feedback.failures}`,
      `## The change you made last time\n\n${feedback.previousDiff}`,
    );
  }
  return parts.join("\n\n");
}

/** Runs Claude Code once. Everything specific to it stays in this file */
function createClaudeRunner(
  options: { command?: string; model?: string } = {},
): Runner {
  return {
    name: options.model === undefined ? "claude" : `claude:${options.model}`,
    async run(request) {
      const tools = request.brief.scope.tools.flatMap(
        (tool) => toolNames[tool],
      );
      const env: Record<string, string> = {};
      for (const name of passedVariables) {
        const value = process.env[name];
        if (value !== undefined) env[name] = value;
      }
      const output = await runProcess(
        options.command ?? "claude",
        [
          "--print",
          // Confines file tools to the workspace, removes tools that run
          // commands, and ignores personal and project settings.
          "--restricted",
          "--strict-mcp-config",
          "--no-session-persistence",
          "--permission-mode=acceptEdits",
          "--permission-prompts=none",
          "--output-format=json",
          `--tools=${tools.join(",")}`,
          `--max-budget-usd=${request.maxCostUsd}`,
          ...(options.model === undefined ? [] : [`--model=${options.model}`]),
        ],
        {
          cwd: request.cell,
          env,
          timeoutMs: request.timeoutMs,
          input: buildPrompt(request),
        },
      );
      const unknown = { costUsd: null, tokens: null };
      if (output.timedOut) {
        return {
          outcome: "timed-out",
          summary: "Claude Code ran out of time",
          ...unknown,
        };
      }
      let parsed;
      try {
        parsed = resultSchema.parse(JSON.parse(output.stdout));
      } catch {
        const said = (output.stderr || output.stdout).trim().slice(0, 2000);
        return {
          outcome: "failed",
          summary: `Claude Code gave no usable result. It said: ${said || "nothing"}`,
          ...unknown,
        };
      }
      const { usage } = parsed;
      const ok =
        output.code === 0 && !parsed.is_error && parsed.subtype === "success";
      return {
        outcome: ok ? "finished" : "failed",
        summary: (parsed.result ?? parsed.subtype).slice(0, 2000),
        costUsd: parsed.total_cost_usd,
        // Tokens reread from the cache are left out: they are nearly free, and
        // would swamp the number.
        tokens:
          usage.input_tokens +
          usage.output_tokens +
          usage.cache_creation_input_tokens,
      };
    },
  };
}

export { buildPrompt, createClaudeRunner };
