# factory-one

A software factory that runs on your own computer and adds functionality to Gleneseo's TypeScript projects. You write a work order. A coding agent does the work in a throwaway copy of the project, independent checks judge it, failures go back to the agent for another try, and nothing reaches the project until you approve it.

## Try it

You need:

- Node.js 26.15.1 or later in the 26 line (`nvm install` reads `.nvmrc`), and Git
- Docker, running, with about 8 GB of memory
- [playlist-party](https://github.com/gleneseo/playlist-party) at `~/code/gleneseo/playlist-party`, or change `repository` in `projects/playlist-party.yaml`

```sh
npm install
npm run demo
```

The demo runs a real work order against playlist-party, "Add first and last page links", with a fake coding agent that plays back prepared edits. It costs nothing. The first edit sends Last to the wrong page. The acceptance tests catch that, the agent gets the failure back, and its second edit is right. The order then waits for you.

The first run also installs playlist-party's packages into a Docker image, which takes a few minutes. Later runs reuse the image until the packages change.

Open the review page it prints, then decide:

```sh
npm run factory -- approve        # the latest one waiting, or name a run
npm run factory -- reject
npm run factory -- undo <run>     # delete the branch that approving made
npm run factory -- ledger         # everything that happened
```

Approving commits the change to a new local branch in the project, `factory/<order>`, starting from the exact commit that was checked. Your open files and current branch aren't touched, and nothing is pushed. Reviewing the branch, bumping the version if the project asks for it, and opening the pull request are yours to do.

## Use a real coding agent

With [Claude Code](https://code.claude.com/docs) installed and signed in:

```sh
npm run factory -- run first-and-last-page-links --runner claude
npm run factory -- run first-and-last-page-links --runner claude:sonnet
```

This spends real money or plan usage, up to the order's budget. Claude Code estimates its own spending, and one request can take it slightly past the cap. The factory then blocks the order.

A run starts from the project's base branch as it is on your computer, so pull first.

## How it works

| Part               | Where                       | What it does                                                                                               |
| ------------------ | --------------------------- | ---------------------------------------------------------------------------------------------------------- |
| Project            | `projects/<name>.yaml`      | Where the project is and how to check it: its build, linting, types, formatting and tests                  |
| Work order         | `orders/<name>/order.yaml`  | Objective, scope, done criteria, budgets and prohibited effects. Anything it doesn't understand is refused |
| Acceptance tests   | `orders/<name>/acceptance/` | Prove each done criterion. The agent sees the criteria, never the tests                                    |
| Coding agents      | `src/runners/`              | One small interface. Everything about Claude Code is in `claude.ts`                                        |
| Workspace          | a temporary folder          | Fresh for every attempt and deleted afterwards. Never has `.git`, `node_modules` or `.env` files           |
| Checks             | `src/checks.ts`             | The factory's own rules, then the project's checks. One that breaks, stalls or is missing fails            |
| Containers         | `src/container.ts`          | Where every project check runs, each in a new container that is deleted afterwards                         |
| Ledger             | `.factory/ledger.jsonl`     | Every run, attempt, check, cost and decision, one JSON entry per line, only ever added to                  |
| Review and changes | `.factory/runs/<run>/`      | The one-page review, the diff, and the exact change that approval commits                                  |

The factory's own rules come first: size, scope, prohibited effects and secrets. They only read the change. If they all pass, the project's checks run up to three at a time, followed by the order's acceptance tests.

Those containers have no network, none of your files, none of your environment variables and no access to Docker. A coding agent can't change the project's dependencies or the settings that decide how it is checked, because every order has to prohibit both.

Approval is refused if the order, the project's settings or the saved change is different from what was checked.

### Next.js projects

playlist-party's settings include a production build with `next build`. Two things that normally need more access are replaced while checks run:

- **Google fonts** aren't downloaded. The build gets a stand-in font.
- **Test databases** that a project starts with Testcontainers would need control of Docker. The factory starts Postgres itself, reachable only from that one check, and the project's tests connect to it unchanged.

## Why "factory one"

This is Gleneseo's first software factory and our flagship: our first foray into the idea, named accordingly. That also makes it our experimental playground. We use it to find out what works, so expect it to change often, and expect some of what's here to be a guess. The guesses we know about are listed under [Guesses to confirm](#guesses-to-confirm).

## Where the ideas come from

We didn't invent the software factory. These are some of the definitions and guides we worked from, with thanks to their authors:

- [How to build a software factory](https://softwarefactorydev.com/how-to-build-a-software-factory) gave us the overall sequence: work orders, the ledger, the runner adapter, throwaway workspaces, checks outside them, and the review page. Learning from failed orders and more autonomy come later in that guide and aren't built here.
- [CircleCI on software factories](https://circleci.com/blog/software-factory/) gave us checks that are independent of where the code was written, and useful failure output for the agent.
- [software-factory.dev](https://www.software-factory.dev/) gave us the principle that people steer the intent, and that the quality of the spec decides the quality of the result.

## Add a project

It has to be a Git repository with an `.nvmrc`, a `package-lock.json`, and Vitest for its tests. Copy `projects/playlist-party.yaml`, change the settings to match the project's own build, then see whether it passes as it is today:

```sh
npm run factory -- check <project>
```

Get that passing before writing orders. Otherwise a coding agent is blamed for failures it didn't cause.

## Write a work order

Copy `orders/first-and-last-page-links`, delete its `rehearsal` folder (only the fake agent uses it), and edit `order.yaml`. Every line under `doneWhen` names an acceptance test. If you can't write a test for a criterion, the factory can't check it.

Folders under `acceptance/` match the project's own, so tests can import its code in the usual way. Put each test in a folder called `factory-acceptance`, somewhere the project's Vitest settings look for tests.

## What it doesn't protect against

- **Code under test can lie.** It can't leave its container, but it could print fake test results there. Read the diff.
- **The coding agent's workspace is a folder, not a container.** Claude Code is limited to reading and editing files in its workspace by its own `--restricted` mode. Another agent that can run commands would need a container.
- **Browser tests don't run.** playlist-party's Playwright tests are only type-checked. Run them on the branch before you open a pull request.
- **Installed packages are trusted.** They are the ones already committed in the project's lockfile, and installing them uses the network.
- **Approval asks at the keyboard, but doesn't prove who is there.** A program running as you could answer.
- **The ledger is a plain file.** Damaged lines stop the factory, but a careful edit would go unnoticed.

## Guesses to confirm

- **Stack:** the factory itself is TypeScript on Node.js 26 with Vitest and Prettier. Zod and YAML read the settings. Effect and ESLint are left out to keep it small, although the projects it works on use them.
- **First kind of work:** small features proved by a test.
- **Limits:** 3 attempts, 45 minutes, $5, 500,000 tokens and 200 changed lines for the first real order.

## Work on the factory

`npm run build` checks formatting and types and runs the tests. The tests need Docker, and use a tiny project of their own in `tests/fixture/`.
