# factory-one

A small software factory that runs on your own computer. You write a work order. A coding agent does the work in a throwaway copy of the project, independent checks judge it, failures go back to the agent for another try, and nothing reaches the project until you approve it.

This first version has one lane: small changes to a small TypeScript web app.

## Try it

You need Node.js 26.15.1 or later in the 26 line (`nvm install` reads `.nvmrc`) and Git. You don't need an account, and the demo costs nothing.

```sh
npm install
npm run demo
```

The demo runs the sample work order, "Sort songs by artist", twice with a fake coding agent that plays back prepared edits:

1. **An agent that never fixes its bug.** Its sort reorders the shared song list, so visitors who didn't ask for sorting get it anyway. The acceptance tests catch that three times, and the order is blocked.
2. **An agent that learns.** It makes the same mistake, gets the failure back, and fixes it. The order then waits for you.

Open the review page it prints, then decide:

```sh
npm run factory -- approve        # the latest one waiting, or name a run
npm run factory -- reject
npm run factory -- undo <run>     # take an approved change back out
npm run factory -- ledger         # everything that happened
npm run sample                    # see the sample app at http://localhost:3000
```

Once the sample change is approved, undo it before you run the demo again.

## Use a real coding agent

With [Claude Code](https://code.claude.com/docs) installed and signed in:

```sh
npm run factory -- run sort-by-artist --runner claude
npm run factory -- run sort-by-artist --runner claude:sonnet
```

This spends real money or plan usage, up to the order's budget. Claude Code estimates its own spending, and one request can take it slightly past the cap. The factory then blocks the order.

## How it works

| Part               | Where                       | What it does                                                                                               |
| ------------------ | --------------------------- | ---------------------------------------------------------------------------------------------------------- |
| Work order         | `orders/<name>/order.yaml`  | Objective, scope, done criteria, budgets and prohibited effects. Anything it doesn't understand is refused |
| Acceptance tests   | `orders/<name>/acceptance/` | Prove each done criterion. The agent sees the criteria, never the tests                                    |
| Coding agents      | `src/runners/`              | One small interface. Everything about Claude Code is in `claude.ts`                                        |
| Workspace          | a temporary folder          | Fresh for every attempt and deleted afterwards. Never has `.git`, `node_modules` or `.env` files           |
| Checks             | `src/checks.ts`             | Run on a second clean copy with the factory's own tools. A check that breaks, stalls or is missing fails   |
| Ledger             | `.factory/ledger.jsonl`     | Every run, attempt, check, cost and decision, one JSON entry per line, only ever added to                  |
| Review and changes | `.factory/runs/<run>/`      | The one-page review, the diff, and the exact files that approval copies in                                 |

The checks, in order: size, scope, prohibited effects, secrets, formatting, types, the project's tests, the order's acceptance tests. The last two run the agent's code, so they only start once the others pass, and Node.js denies that code the network, other programs, writing files, and reading anything outside the project copy.

Approval is refused if the order, the project or the saved change is different from what was checked.

## Write your own order

Copy `orders/sort-by-artist`, delete its `rehearsal` folder (only the fake agent uses it), and edit `order.yaml`. Every line under `doneWhen` names an acceptance test, which imports the app from `../app/`. If you can't write a test for a criterion, the factory can't check it.

## What it doesn't protect against

- **Workspaces are folders, not containers.** Claude Code is limited to reading and editing files in its workspace by its own `--restricted` mode. Another agent that can run commands would need a container.
- **Node.js permissions are a seat belt.** Node.js doesn't promise to hold back deliberately hostile code. Such code could also print fake test results, so read the diff.
- **Approval asks at the keyboard, but doesn't prove who is there.** A program running as you could answer.
- **The ledger is a plain file.** Damaged lines stop the factory, but a careful edit would go unnoticed.

## Guesses to confirm

- **Stack:** TypeScript on Node.js 26 with Vitest and Prettier, following playlist-party. Zod and YAML read the orders. Effect and ESLint are left out to keep this small.
- **Sample app:** plain Node.js rather than Next.js, so a full run takes seconds. A lane for playlist-party itself would need its packages installed, a database for some tests, and its own build as a check.
- **First kind of work:** small features proved by a test on the page's output.
- **Limits:** 3 attempts, 15 minutes, $2, 300,000 tokens and 200 changed lines per order.
- **Approval copies files into the project folder.** Once there is a Git repository, a branch per order would be better.

## Where the ideas come from

- [How to build a software factory](https://softwarefactorydev.com/how-to-build-a-software-factory): the overall sequence. This version covers one lane, work orders, the ledger, the runner adapter, throwaway workspaces, checks outside them, and the review page. Learning from failed orders and more autonomy come later in that guide and aren't built.
- [CircleCI on software factories](https://circleci.com/blog/software-factory/): checks that are independent of where the code was written, and useful failure output for the agent.
- [software-factory.dev](https://www.software-factory.dev/): people steer the intent, and the quality of the spec decides the quality of the result.

## Work on the factory

`npm run build` checks formatting and types and runs the tests.
