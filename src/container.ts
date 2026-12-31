import { randomBytes } from "node:crypto";
import { mkdir, readFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { runProcess, type ProcessResult } from "./process.ts";
import type { Project } from "./project.ts";
import { withTempDir } from "./temp.ts";
import { hashTree, readTree, writeTree, type Tree } from "./tree.ts";

type ContainerRun = {
  image: string;
  /** A tar archive of the project, unpacked over the installed packages */
  files: Buffer;
  /** Run by a shell in `folder` */
  command: string;
  folder?: string;
  env?: Record<string, string>;
  /** The Postgres image to start beside the command, if it needs one */
  database?: string | undefined;
  timeoutMs?: number;
};

const checkTimeoutMs = 10 * 60_000;
const installTimeoutMs = 20 * 60_000;

/** The files that decide which packages are installed */
const packageFiles = new Set(["package.json", "package-lock.json", ".npmrc"]);

/** Applied to every container that runs a project's code or serves it */
const confinement = [
  "--rm",
  "--init",
  "--cap-drop=ALL",
  "--security-opt=no-new-privileges",
  "--pids-limit=1024",
];

function docker(
  args: string[],
  options: { timeoutMs: number; input?: Buffer },
): Promise<ProcessResult> {
  const env: Record<string, string> = {};
  // Only for finding Docker. Nothing here is passed on to a container.
  for (const name of ["PATH", "HOME", "DOCKER_HOST", "DOCKER_CONTEXT"]) {
    const value = process.env[name];
    if (value !== undefined) env[name] = value;
  }
  return runProcess("docker", args, { cwd: "/", env, ...options });
}

/** Packs a project's files for `runInContainer` */
async function packTree(tree: Tree): Promise<Buffer> {
  return withTempDir("factory-pack", async (dir) => {
    const files = join(dir, "files");
    const archive = join(dir, "files.tar");
    await mkdir(files);
    await writeTree(files, tree);
    const result = await runProcess(
      "tar",
      ["--format=pax", "--no-xattrs", "-cf", archive, "-C", files, "."],
      {
        cwd: dir,
        // Without this, macOS adds a second file beside each real one.
        env: { PATH: process.env["PATH"] ?? "", COPYFILE_DISABLE: "1" },
        timeoutMs: 120_000,
      },
    );
    if (result.code !== 0) {
      throw new Error(`The project could not be packed: ${result.stderr}`);
    }
    return readFile(archive);
  });
}

/**
 * Builds an image with the project's packages installed, or finds the one built earlier.
 * It is made only from committed package files, because installing needs the network.
 */
async function prepareImage(project: Project, base: Tree): Promise<string> {
  const version = base.get(".nvmrc")?.toString("utf8").trim().replace(/^v/, "");
  if (version === undefined || !/^\d+(\.\d+){0,2}$/.test(version)) {
    throw new Error(`${project.name} needs a Node.js version in .nvmrc`);
  }
  const files: Tree = new Map();
  for (const [path, content] of base) {
    if (packageFiles.has(basename(path))) files.set(`project/${path}`, content);
  }
  if (!files.has("project/package-lock.json")) {
    throw new Error(`${project.name} has no package-lock.json`);
  }
  const own = await readTree(join(import.meta.dirname, "container-files"));
  for (const [path, content] of own) files.set(`factory/${path}`, content);
  const setup =
    project.setup === undefined
      ? ""
      : `RUN ${JSON.stringify(["sh", "-c", project.setup])}\n`;
  files.set(
    "Dockerfile",
    Buffer.from(`FROM node:${version}-slim
RUN npm install --global npm@${project.npm}
RUN mkdir /project && chown node:node /project
COPY factory/ /factory/
USER node
WORKDIR /project
COPY --chown=node:node project/ ./
RUN npm ci --ignore-scripts --no-audit --no-fund
ENV PATH=/project/node_modules/.bin:$PATH
${setup}`),
  );
  const image = `factory-one/${project.name}:${hashTree(files).slice(0, 16)}`;
  const found = await docker(["image", "inspect", image], {
    timeoutMs: 60_000,
  });
  if (found.code === 0) return image;
  await withTempDir("factory-image", async (dir) => {
    await writeTree(dir, files);
    const built = await docker(["build", "--tag", image, dir], {
      timeoutMs: installTimeoutMs,
    });
    if (built.code !== 0) {
      throw new Error(
        `The packages for ${project.name} could not be installed. Is Docker running?\n${built.stderr.slice(-3000)}`,
      );
    }
  });
  return image;
}

/** Starts a throwaway database that can be reached only by containers that join it */
async function startDatabase(
  image: string,
  name: string,
  timeoutMs: number,
): Promise<void> {
  const seconds = Math.ceil(timeoutMs / 1000) + 60;
  const started = await docker(
    [
      "run",
      "--detach",
      ...confinement,
      "--network=none",
      `--name=${name}`,
      "--user=postgres",
      "--env=POSTGRES_USER=test",
      "--env=POSTGRES_PASSWORD=test",
      "--env=POSTGRES_DB=test",
      // It ends by itself, even if the factory is killed.
      "--entrypoint=timeout",
      image,
      String(seconds),
      "docker-entrypoint.sh",
      "postgres",
      "-c",
      "fsync=off",
    ],
    { timeoutMs: installTimeoutMs },
  );
  if (started.code !== 0) {
    throw new Error(`The test database did not start: ${started.stderr}`);
  }
  for (let attempt = 0; attempt < 120; attempt += 1) {
    const ready = await docker(
      ["exec", name, "pg_isready", "--host=127.0.0.1", "--username=test"],
      { timeoutMs: 10_000 },
    );
    if (ready.code === 0) return;
    await sleep(500);
  }
  throw new Error("The test database was not ready within a minute");
}

/**
 * Runs one command on a copy of the project in a new container.
 * The container has no network, none of this computer's files, and none of its environment.
 */
async function runInContainer(run: ContainerRun): Promise<ProcessResult> {
  const timeoutMs = run.timeoutMs ?? checkTimeoutMs;
  const name = `factory-one-${randomBytes(8).toString("hex")}`;
  const database = `${name}-db`;
  const env = {
    CI: "1",
    NO_COLOR: "1",
    TZ: "UTC",
    NEXT_TELEMETRY_DISABLED: "1",
    NEXT_FONT_GOOGLE_MOCKED_RESPONSES: "/factory/fonts.cjs",
    ...run.env,
  };
  const useDatabase =
    run.database === undefined
      ? ""
      : "cp /factory/postgres.cjs node_modules/@testcontainers/postgresql/build/index.js || exit 1\n";
  const script = `tar -xf - -C /project || exit 1\n${useDatabase}cd "/project/$1" || exit 1\n${run.command}`;
  try {
    if (run.database !== undefined) {
      await startDatabase(run.database, database, timeoutMs);
    }
    return await docker(
      [
        "run",
        "--interactive",
        ...confinement,
        run.database === undefined
          ? "--network=none"
          : `--network=container:${database}`,
        `--name=${name}`,
        "--memory=4g",
        ...Object.entries(env).map(([key, value]) => `--env=${key}=${value}`),
        run.image,
        "timeout",
        "--signal=KILL",
        String(Math.ceil(timeoutMs / 1000) + 30),
        "sh",
        "-c",
        script,
        "sh",
        run.folder ?? ".",
      ],
      { timeoutMs, input: run.files },
    );
  } finally {
    const names = run.database === undefined ? [name] : [name, database];
    // Usually already gone. Stopping the Docker command doesn't stop these.
    await docker(["rm", "--force", "--volumes", ...names], {
      timeoutMs: 60_000,
    });
  }
}

export { packTree, prepareImage, runInContainer };
