# tiklive

[Contributing](CONTRIBUTING.md) · [Architecture](docs/ARCHITECTURE.md) · [Protocol](docs/PROTOCOL.md)

## Rules

- Never send messages or actions to TikTok. Use only the LIVE WebSocket, plain HTTPS to
  tiktok.com and an anonymous `ttwid` cookie. No signing services, login or headless browser. Stop and ask
  if one seems necessary.
- Use TikTok references in `.repos/` only for field numbers. Never copy third-party code, comments or
  structure from `.repos/` or name other TikTok libraries in this repo.
- Use the Bun version pinned in [package.json](package.json), never npm, pnpm or Yarn. Manage dependencies
  through `workspaces.catalog`. Keep the three-day install guard and recheck the `@effect/vitest` patch
  for `vite-plus/test` on upgrades.
- Follow local Effect 4 patterns. Check `.repos/effect/src` or `packages/core/node_modules/effect/src` when unsure.
- Renaming a `tiklive` export or subpath is breaking. Keep the client free of runtime dependencies and Effect.
  `core` never imports `server`. Keep Bun-only imports out of shared code.
- Reconnects can lose events. Never promise recovery without a resume cursor.

## Changes

- Keep docs in sync with code. Add a `tiklive` changeset when the published package changes.
- Define wire schemas only in `packages/contracts/src`. Commit schema changes with [the protocol](docs/PROTOCOL.md)
  and any client changes. Bump both `PROTOCOL_VERSION` constants for breaking changes. The client trusts
  server events without runtime validation.
- Never contact TikTok in tests. Use `packages/core/src/testing.ts`, `ProtoWriter` and `TestClock`.
  For manual testing, use `bun run dev` with `username=demo`.
- Run `bun run test` and `bun run test:node` for core, server or contracts changes. Run `bun run test:package`
  for exports, build or `bin.ts` changes. Finish with `bun run check`.
