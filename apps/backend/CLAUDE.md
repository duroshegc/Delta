# Delta API

Use Bun, not Node, npm or pnpm: `bun <file>`, `bun install`, `bun run <script>`, `bunx`. Bun loads
`.env` by itself, so do not add dotenv.

- HTTP and WebSockets: Elysia. Do not add Express or `ws`.
- Tests use `node:test` with the in-memory database in `tests/helpers`. Run `bun run typecheck` and
  `bun run test` before you finish.
- Routes stay thin; the logic belongs in the services in `src/lib`.

See `README.md` for the layout.
