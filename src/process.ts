import { spawn } from "node:child_process";

type ProcessResult = {
  /** `null` when the program was stopped or never started */
  code: number | null;
  timedOut: boolean;
  stdout: string;
  stderr: string;
};

type ProcessOptions = {
  cwd: string;
  /** The complete environment. Nothing is inherited */
  env: Record<string, string>;
  timeoutMs: number;
  input?: string | Buffer;
};

const maxOutputChars = 10_000_000;
const running = new Set<number>();

function killGroup(pid: number): void {
  try {
    process.kill(-pid, "SIGKILL");
  } catch {
    // It had already ended.
  }
}

process.on("exit", () => {
  for (const pid of running) killGroup(pid);
});

/** Runs a program without a shell, and stops it and its children at the time limit */
function runProcess(
  command: string,
  args: string[],
  options: ProcessOptions,
): Promise<ProcessResult> {
  return new Promise((resolve) => {
    const child = spawn(command, args, {
      cwd: options.cwd,
      env: options.env,
      detached: true,
      stdio: "pipe",
    });
    const pid = child.pid;
    if (pid !== undefined) running.add(pid);
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      if (pid !== undefined) killGroup(pid);
    }, options.timeoutMs);
    const finish = (code: number | null) => {
      clearTimeout(timer);
      if (pid !== undefined) {
        killGroup(pid);
        running.delete(pid);
      }
      resolve({ code: timedOut ? null : code, timedOut, stdout, stderr });
    };
    child.stdout.setEncoding("utf8").on("data", (text: string) => {
      if (stdout.length < maxOutputChars) stdout += text;
    });
    child.stderr.setEncoding("utf8").on("data", (text: string) => {
      if (stderr.length < maxOutputChars) stderr += text;
    });
    child.on("error", (error) => {
      stderr += error.message;
      finish(null);
    });
    child.on("close", finish);
    // The program may end without reading its input, which is not a failure.
    child.stdin.on("error", () => undefined);
    child.stdin.end(options.input ?? "");
  });
}

export { runProcess, type ProcessResult };
