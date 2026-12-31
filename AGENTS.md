# AGENTS.md

factory-one adds functionality to Gleneseo's TypeScript projects. It takes a work order through a coding agent, independent checks and a person's approval. `README.md` explains the parts.

- Anything uncertain must block. A check that throws, stalls or doesn't run is a failure, never a pass.
- Keep everything about a particular coding agent inside its file in `src/runners/`.
- A coding agent is never told where the order's folder is, because the acceptance tests are in it.
- Treat everything a coding agent writes as untrusted, including its summary: escape it in pages and never run it outside `runInContainer`.
- Never give a container that runs a project's code the network, a folder from this computer, its environment, or Docker's socket.
- Everything particular to one project belongs in `projects/<name>.yaml`, not in `src/`.
- Change a project's repository only through `src/git.ts`, and only by adding or deleting a `factory/` branch.
- Only a person approves. Don't add an option that skips the question, and don't run `approve` for them.
- A new prohibited effect needs a rule in `src/checks.ts` and a test that shows it being caught.
- `.factory/ledger.jsonl` is only ever added to. Don't edit or delete it.
- Test names begin with "should" and avoid code names. Documentation comments follow TSDoc, and a one-phrase comment has no closing full stop.
- Run `npm run build` before calling work done.
