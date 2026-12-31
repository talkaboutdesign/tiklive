# Run the server

The `tiklive` CLI runs the server. It keeps one TikTok connection per streamer, shares that streamer's
events with any number of overlays and apps over WebSocket, and exposes a small REST API. It needs Node 22+
or Bun.

## Command line

```sh
npx tiklive                     # or: bunx tiklive
npx tiklive --port 8080 --watch someone --token secret
```

The package serves the dashboard and [OBS overlays](./overlays.md) at http://127.0.0.1:8080/ by default.
Run `npx tiklive --help` for the installed version's options.

| Option                 | Default and behavior                                                                            |
| ---------------------- | ----------------------------------------------------------------------------------------------- |
| `-p`, `--port <n>`     | `PORT` or `8080`                                                                                |
| `--host <addr>`        | `HOST` or `127.0.0.1`                                                                           |
| `--token <secret>`     | `TIKLIVE_TOKEN`. Protects the WebSocket and API except the health check.                        |
| `-w`, `--watch <user>` | Repeat for each streamer. Also watches names from `TIKLIVE_WATCH`, separated by commas.         |
| `--static <dir>`       | Serve your own directory in place of the bundled dashboard and overlays.                        |
| `--data-dir <dir>`     | Save rules, media and viewer points under `TIKLIVE_DATA_DIR` or `~/.tiklive` by default.        |
| `--allow-origin <url>` | Allow an additional browser origin. Repeat for each origin.                                     |
| `--allow-host <name>`  | Allow an additional host name alongside the loopback names. Repeat for each name.               |
| `--allow-no-token`     | Override the token requirement beyond loopback. See [remote access](#tokens-and-remote-access). |
| `--log-requests`       | Log HTTP requests. Off by default.                                                              |
| `-h`, `--help`         | Print usage and exit.                                                                           |
| `-v`, `--version`      | Print the package version and exit.                                                             |

### From a checkout

After `bun install`, use the root scripts. Both build the browser client, load the workspace source and
serve `examples/overlays`. Use `bun run dev` while editing to reload the server when source files change.
Pass CLI options after the script name.

```sh
bun run start
bun run start --watch demo --port 8081
```

## Watching streamers

Without `--watch`, a streamer's connection starts when the first WebSocket client subscribes, and it stops 60
seconds after the last one leaves. If the streamer is offline, the session checks every 30 seconds and
connects when they go live.

With `--watch` (or `TIKLIVE_WATCH`, comma-separated), the session stays connected and reconnects whenever
the streamer goes live.

## Tokens and remote access

- `--token` (or `TIKLIVE_TOKEN`) protects the WebSocket and API except `/api/health`. Send it as
  `Authorization: Bearer <token>` or as `?token=` on the URL. Overlays take it as `&token=`.
- To accept remote connections, pass `--host 0.0.0.0` or another non-loopback interface. The CLI requires
  a token for this. If you embed `Server.layer`, configure `token` and `allowedHosts` yourself.
- When listening beyond loopback, the CLI accepts any Host header unless you set `--allow-host`.
  The Origin check still applies.
- Avoid `--allow-no-token`. It disables the CLI's token requirement and prints a warning. Without a token,
  anyone who can reach the API can edit rules, call webhooks on your LAN, upload or delete media and
  clear viewer records.

## Security

- The default `127.0.0.1` binding accepts local connections only. The server still makes outgoing requests
  to TikTok for live streams and the gift catalog, to MyInstants for sound searches and imports, and to any
  configured webhook destinations. Demo events and test events can trigger real webhooks.
- The default **Host allowlist** for local servers accepts `localhost`, `127.0.0.1` and `[::1]`.
- When a request sends an **Origin**, it must match the server's origin or one set with `--allow-origin`.
- Inputs are validated against the schemas. The simulate endpoint requires JSON, with a 64 KB body limit.
- Each WebSocket can follow at most 20 streamers by default (`maxSubscriptionsPerSocket`). Slow subscribers
  lose their oldest messages. The Node and Bun platform layers also disconnect sockets whose outgoing
  buffer exceeds 1 MiB, so a slow overlay cannot accumulate an unlimited network send queue. The client
  reconnects automatically by default. [Replay](../PROTOCOL.md#replay) is optional and limited to recent history.
- The Host, Origin and token checks cover `/ws` and `/api/*` except `/api/health`. Anyone who can reach
  the server can load static pages, `/tiklive.js` and uploaded files at known `/media/` URLs.
  Keep private files out of the static directory and media library.

## Embedding the server

`tiklive/node` and `tiklive/bun` take `ServerOptions` directly. The CLI's environment variables, default
data directory, bundled dashboard and remote token requirement apply only when you run the CLI.

```ts
import { layer, runMain } from "tiklive/node"; // or "tiklive/bun"
import * as Layer from "effect/Layer";

runMain(Layer.launch(layer({ port: 8080, sessions: { watch: ["demo"] } })));
```

The platform HTTP layers come with the package, so you don't need to install `@effect/platform-*` yourself.

The root entry, `tiklive`, exports `Server.layer(options)`. It builds the routes and sessions but needs an
`HttpServer` layer to run. Provide one as the [Node adapter](../../packages/server/src/platform/node.ts) does. `ServerOptions.port`
and `host` are read only by the platform layers, not by `Server.layer`. Pass `clientBundle` to serve
`/tiklive.js`, for example `fileURLToPath(import.meta.resolve("tiklive/tiklive.js"))`. The CLI does this for you.
Pass `dataDir` to keep action rules, uploads and viewer points on disk. Without it, rules and points stay in
memory until the server stops, and uploads are turned off.

## HTTP and WebSocket API

- WebSocket: `ws://127.0.0.1:8080/ws`. Subscribe to streamers, then receive events and status.
- Use `PUT` or `POST` on `/api/sessions/:username` to watch, `DELETE` to unwatch and
  `POST /api/sessions/:username/simulate` to inject a test event.
- The REST API also covers health, sessions, gifts, rules, media, sound search and viewer points.

The full message and endpoint reference is in [PROTOCOL.md](../PROTOCOL.md).
