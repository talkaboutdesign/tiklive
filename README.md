# tiklive

tiklive is an open-source TikTok LIVE connector and event server. It turns TikTok's LIVE WebSocket into
typed JSON events for stream overlays, including chat, gifts, likes, goals, battles and polls.
It ships a browser client, a dashboard, OBS overlays and a demo mode you can use without going live.
From the dashboard you can track viewer points and set up actions that play media, read text aloud,
switch OBS scenes or call webhooks.

Run it with `npx tiklive` (or `bunx tiklive`).

## Why

- No third-party signing service, no TikTok login, no headless browser. tiklive makes plain HTTPS calls to
  tiktok.com with an anonymous `ttwid` cookie.
- Read-only. It observes a stream. It can't send chat messages or act on the stream.
- Self-hosted. By default the server listens only on `127.0.0.1` and stores your data in `~/.tiklive`.
  Watching a live stream connects to TikTok. Sound searches and imports contact MyInstants, and configured
  webhooks can send event and viewer data to the URLs you choose.
- MIT licensed.

tiklive uses TikTok's private web protocol, which is not an official API. See [Notes](#notes).

## Install

### Command line

Needs Node 22+ or Bun.

```sh
npx tiklive            # or: bunx tiklive
```

Open http://127.0.0.1:8080/ for the dashboard. Type `demo` as the username to get fake events.
Options are in [docs/user/server.md](docs/user/server.md).

### As a library

```sh
npm install tiklive effect
```

`effect` is a peer dependency of the library entry points. See [Library](#library).

## Quick start

1. Start tiklive with `npx tiklive`.
2. Open http://127.0.0.1:8080/ and enter a TikTok username, or choose **Try the demo** for fake events.
3. Open **Overlays** in the sidebar, or [open the demo overlays](http://127.0.0.1:8080/overlays.html?username=demo)
   to preview them without a saved username. Choose **Customize** to adjust an overlay, then **Copy URL**.
4. In OBS, add a **Browser Source** and paste the URL. You can also build a URL by hand.

| Overlay        | URL                                                                                |
| -------------- | ---------------------------------------------------------------------------------- |
| Chat           | `http://127.0.0.1:8080/overlays/chat.html?username=NAME`                           |
| Alerts         | `http://127.0.0.1:8080/overlays/alerts.html?username=NAME`                         |
| Goal bar       | `http://127.0.0.1:8080/overlays/goal.html?username=NAME&metric=likes&target=10000` |
| Timer          | `http://127.0.0.1:8080/overlays/timer.html?username=NAME`                          |
| Leaderboard    | `http://127.0.0.1:8080/overlays/leaderboard.html?username=NAME`                    |
| Spin the wheel | `http://127.0.0.1:8080/overlays/wheel.html?username=NAME&gift=Rose`                |
| Actions player | `http://127.0.0.1:8080/overlays/actions.html?username=NAME`                        |

Add `&token=…` if the server runs with `--token`. Use `username=demo` to test with fake events. Every
option is in [docs/user/overlays.md](docs/user/overlays.md).

## Library

| Import               | What it is                                                                |
| -------------------- | ------------------------------------------------------------------------- |
| `tiklive`            | The server: `Server.layer`, `SessionManager`, `Session`, `routes`         |
| `tiklive/node`       | The server on Node's HTTP server: `layer`, `runMain`                      |
| `tiklive/bun`        | The server on Bun's HTTP server: `layer`, `runMain`                       |
| `tiklive/core`       | The TikTok connector: `LiveConnection`, `TikTokWeb`, errors, `demoEvents` |
| `tiklive/client`     | The `TikLive` client for browsers, Bun and Node. No runtime dependencies  |
| `tiklive/contracts`  | Event and protocol schemas and types                                      |
| `tiklive/testing`    | Fakes for tests: a scriptable socket, room lookups, frame builders        |
| `tiklive/tiklive.js` | The browser client bundle, served at `/tiklive.js`                        |

Connect to TikTok LIVE from your own Effect program:

```ts
import { LiveConnection } from "tiklive/core";
import { Effect, Stream } from "effect";

LiveConnection.events("someone").pipe(
  Stream.runForEach((e) => Effect.log(e.type, e.timestamp)),
  Effect.provide(LiveConnection.layer()),
  Effect.runPromise,
);
```

Or follow a running server from Node or Bun:

```ts
import { TikLive } from "tiklive/client";

const live = new TikLive({ username: "demo", server: "ws://127.0.0.1:8080/ws" });
live.on("gift", (e) => {
  if (!e.streaking) console.log(`${e.user.nickname} sent ${e.repeatCount}× ${e.giftName}`);
});
```

Each subpath is covered in [docs/user/library.md](docs/user/library.md). Embedding the server is in
[docs/user/server.md](docs/user/server.md#embedding-the-server).

## Notes

- This is TikTok's private web protocol, not an official API. TikTok can change it at any time. Check
  TikTok's Terms of Service for your use case.
- tiklive is read-only, and it has no resume cursor. Events can be missed while a connection reconnects.
  The connector remembers the last 5,000 usable message IDs to filter duplicates. The client can
  [request recent events](docs/PROTOCOL.md#replay) from the server with `replay: true`.
- Behind a VPN or a datacenter IP, TikTok may refuse the connection.
- Keep the server on `127.0.0.1` (the default), or set `--token` before you expose it. The server refuses to
  listen beyond localhost without a token, unless you pass `--allow-no-token`. The `tiklive` CLI enforces this.
  If you embed the server with `Server.layer`, you set `token` and `allowedHosts` yourself.
  Uploaded files under `/media/` are accessible by URL even with a token. See [server access](docs/user/server.md#tokens-and-remote-access).

## Documentation

Start at [docs/README.md](docs/README.md).

- [Run the server](docs/user/server.md): command-line options, watching streamers, tokens, security, embedding
- [Overlays](docs/user/overlays.md): OBS setup and the built-in overlays
- [Actions](docs/user/actions.md) for media, speech, scene switches and webhooks
- [Viewer points](docs/user/points.md): loyalty points for chat, gifts, likes and follows, with a leaderboard
- [Library](docs/user/library.md): connector, client, contracts, testing fakes, events
- [Wire protocol](docs/PROTOCOL.md): WebSocket messages, REST endpoints, event types
- [Architecture](docs/ARCHITECTURE.md): packages, data flow, design notes
- [Release runbook](docs/operations/release.md): changesets and releases (maintainers)
- [Contributing](CONTRIBUTING.md) and [AGENTS.md](AGENTS.md) (rules for coding agents)

## Building from source

Use the [Bun](https://bun.sh) version pinned in [package.json](package.json) under `packageManager`.

```sh
bun install
bun run dev              # builds the client, serves the overlays at http://127.0.0.1:8080
```

`bun run dev` reloads the server when its source changes. `bun run start` runs it without watching.
See [CONTRIBUTING.md](CONTRIBUTING.md) for the checks, tests and workflow.

## License

[MIT](LICENSE). Copyright 2026 [@talkaboutdesign](https://x.com/talkaboutdesign).
