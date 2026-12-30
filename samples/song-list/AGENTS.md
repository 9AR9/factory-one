# AGENTS.md

A small web page that lists songs and searches them. It has no dependencies and no build step: Node.js runs the TypeScript directly.

- `app/` turns requests into pages. `handle()` in `app/handle.ts` takes a standard `Request` and returns a `Response`.
- `lib/` holds data and logic, always in a purpose-named subfolder (`lib/catalog/`, `lib/search/`), never loose in `lib/` itself.
- `tests/` holds `.test.ts` files that use `node:test`. Test names begin with "should" and avoid code names.
- Import with the full `.ts` extension, and use `import type` for types.
- A file with one export exports it inline. A file with several groups them in one `export { ... }` at the bottom.
- Documentation comments follow TSDoc. A one-phrase comment has no closing full stop.
- Escape everything that comes from the address before it goes into the page.
