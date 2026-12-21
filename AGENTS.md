# AGENTS.md

tiklive turns TikTok's LIVE WebSocket into typed JSON events for stream overlays, and ships to npm as `tiklive`.
Scripts are in `package.json`. Protocol: [docs/PROTOCOL.md](docs/PROTOCOL.md). Design:
[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md). Workflow and adding events: [CONTRIBUTING.md](CONTRIBUTING.md).

## Hard rules

- **No signing services, no login, no headless browser.** Only plain HTTPS to tiktok.com and an anonymous `ttwid`
  cookie. If you think one is needed, stop and ask.
- **Read-only.** Never send messages or actions to TikTok.
- **`.repos/` is third-party reference code** (some copyleft). Read field numbers from it, never copy code,
  comments or structure, and never name other TikTok libraries in this repo.
- **Package exports are public API** (`tiklive` and its subpaths). Renaming one is a breaking change.
- **The client stays dependency-free** and doesn't import Effect. `core` never imports from `server`.
- Use `bun`, never npm/pnpm/yarn. Add or upgrade dependencies through the root `workspaces.catalog`.

## Effect 4

This is Effect 4, not Effect 3. Copy patterns from this repo, and check `.repos/effect/src` when unsure, not
memory. The usual traps: `Context.Service` (not `Context.Tag`), `Effect.result` (not `either`), `Effect.catch`
(not `catchAll`), `Schema.optionalKey`, `Schema.Literals([...])`.

## Protocol changes

Event and message schemas live only in `packages/contracts/src`. A wire change updates, in one commit, the
schema, `docs/PROTOCOL.md`, `packages/client/src/index.ts` if the client needs it, and `PROTOCOL_VERSION` if
breaking. The client trusts the server and doesn't validate events at runtime.

## Testing

- Never reach tiktok.com in tests. Use the fakes in `packages/core/src/testing.ts`, build frames with
  `ProtoWriter`, and use `TestClock` instead of real sleeps.
- CI runs the suite on Bun and Node. Run `bun run test` and `bun run test:node` when you touch core, server or
  contracts, and `bun run test:package` after changing exports, the build or `bin.ts`.
- Finish with `bun run check`. For server or overlay changes, `bun run dev` and `username=demo` give fake events.

## Gotchas

- `patches/@effect%2Fvitest@*.patch` points `@effect/vitest` at `vite-plus/test`. Re-check it when bumping.
- `bunfig.toml` refuses packages younger than 3 days. Don't disable it; wait or pin.
- `/tiklive.js` 404s until the client is built (`bun run build`).
- No resume cursor: reconnects can drop events. Don't add retries that pretend otherwise.
- Shared code must not import Bun-only modules; `bin.ts` picks `platform/bun.ts` or `platform/node.ts`.
- Docs follow code: update README, `docs/` or PROTOCOL.md in the same change.
