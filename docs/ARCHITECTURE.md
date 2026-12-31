# Architecture

tiklive has two halves. One is a **connector** that turns TikTok's LIVE WebSocket into typed
events. The other is a **server** that shares those events with overlays and apps over a simple
JSON protocol. The connector is a library you can use alone. The server is built on top of it.

## Packages

`tiklive` is one npm package. It is built from `packages/server`, and it bundles three private workspace
packages: `contracts`, `core` and `client`. They're exposed as subpaths (`tiklive/contracts`, `tiklive/core`,
`tiklive/client`), so the workspace names below are for development only.

```
                ┌────────────────────┐
                │ contracts          │  event + protocol schemas, PROTOCOL_VERSION
                └─────────┬──────────┘
          ┌───────────────┼────────────────┐
          ▼               ▼                ▼
  ┌───────────────┐ ┌─────────────┐ ┌────────────────┐
  │ core          │ │ client      │ │ tiklive client │ (dist/tiklive.js, no deps)
  │ TikTok side   │ │             │ └───────▲────────┘
  └───────┬───────┘ └──────┬──────┘         │ /tiklive.js
          │                │                │
          ▼                ▼                │
  ┌──────────────────────────────────────┐  │
  │ tiklive (packages/server)            │──┘  serves bundle, static overlays
  │ SessionManager → Session → HTTP/WS   │
  └──────────────────────────────────────┘
          ▲                    ▲
     overlays, dashboards   OBS, apps
```

| Workspace package    | Published as         | Depends on                                         | Role                                                                                                                |
| -------------------- | -------------------- | -------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| `packages/contracts` | `tiklive/contracts`  | `effect` (Schema only)                             | Event and protocol schemas. Types come from here.                                                                   |
| `packages/core`      | `tiklive/core`       | contracts, `effect`                                | Talks to TikTok. Exposes the `LiveConnection` stream, the `TikTokWeb` service, errors, decoders, and a demo stream. |
| `packages/server`    | `tiklive`            | core, contracts, client (for the bundle), `effect` | Shares sessions over HTTP and WebSocket. Ships the `tiklive` CLI.                                                   |
| `packages/client`    | `tiklive/client`     | contracts (types only)                             | Browser and Node client. Built into one file with no runtime dependencies.                                          |
| `examples/overlays`  | bundled in `tiklive` | `/tiklive.js`                                      | Dashboard and OBS overlays served by the CLI unless `--static` replaces them.                                       |

The client's only import from contracts is types, so `dist/tiklive.js` contains no Effect code.

## Data flow

From TikTok to an overlay:

```
TikTok webcast WebSocket
  │  binary frames: protobuf envelope, gzipped payload
  ▼
core/LiveConnection   decodeSocketFrame → RawMessage[]
  │                   skip history unless includeHistory; drop msgIds seen in the last 5000
  │                   decodeLiveEvent → LiveEvent (unknown methods are skipped)
  │  Stream<ConnectionEvent>   (buffer 1024, backpressure: suspend)
  ▼
server/Session        one per streamer
  │                   • stats (likes, diamonds, follows, …) and status snapshot
  │                   • history: last 50 events, excluding likes and viewers
  │                   • PubSub (sliding, 512 per subscriber): events + status + actions
  ▼
server/SessionManager shares one Session per streamer (RcMap)
  │                   • acquire (per-socket) or watch (--watch / REST)
  │                   • idle timeout (60s) after the last user leaves
  ▼
server/http           /ws subscribers filter by event type, send replay, forward PubSub
  │                   /api/* REST, /tiklive.js, static files
  ▼
overlay (TikLive client) → handlers
```

Two details matter for correctness:

- **Ordering within one streamer.** A subscriber subscribes to the PubSub before reading status and a
  replay snapshot. Each event publication gets a per-session sequence number, assigned atomically with
  history insertion and publication. The snapshot contains retained events plus their inclusive sequence
  range. After replay, the route skips queued replayable publications within that range. Earlier queued
  events evicted from history still go out live; likes and viewer counts always go out live. Each matching
  publication is delivered once, subject to sliding-buffer loss, even when objects or ids are reused.
  Replay and the remaining live queue each preserve publication order, but replay goes first, so older
  queued events can follow newer replayed events. Without replay, no queued publications are skipped.
  `Session.recentEvents` still returns plain events; the additive `replaySnapshot` API and `SessionMessage`
  Event variant's `seq` expose the boundary to library consumers. Sequence numbers are not sent on the wire.
- **Slow subscribers.** Each subscriber's PubSub is sliding. A slow socket loses its oldest
  undelivered messages instead of making the server buffer without limit. Library users who
  consume `LiveConnection` directly get backpressure instead (see below).

## How it reaches TikTok

1. **Room lookup.** `GET tiktok.com/api-live/user/room/?uniqueId=…` returns the current room ID and whether the
   user is live. When the answer is inconclusive, tiklive checks the public LIVE and profile pages.
   If it finds only a room ID, it checks that room's status using the unsigned webcast room info endpoint.
2. **Device cookie.** A plain `GET tiktok.com/` issues an anonymous `ttwid` cookie.
3. **WebSocket.** Connects to `wss://webcast-ws.tiktok.com/webcast/im/ws_proxy/ws_reuse_supplement/` (falls back
   to `webcast-ws.us.tiktok.com`) with that cookie. It sends an `im_enter_room` frame, a heartbeat every 10
   seconds, and acknowledgements for batches that request them and have a valid log ID.
4. **Decoding.** Frames are protobuf envelopes holding gzipped batches of webcast messages (`WebcastChatMessage`,
   `WebcastGiftMessage`, and so on). A small hand-written decoder in [`packages/core/src/proto`](../packages/core/src/proto)
   reads only the fields overlays need, so new fields from TikTok don't break it.

TikTok's website adds a signed HTTP request (`X-Bogus` / `X-Gnarly`) before it opens the socket. Libraries
normally need a signing service or a browser for that. The socket doesn't depend on the request, so tiklive
skips it. That request also provides the resume cursor, which is why tiklive has none (see Known gaps).

## Connection lifecycle (`LiveConnection`)

`LiveConnection.connect(username)` is a `Stream` of `ConnectionEvent`s:

| Event          | When                                                                                                                         |
| -------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| `Connected`    | The socket opened and the room was entered. Carries `roomId`, `room` (absent when you pass `roomId` yourself), and `wsHost`. |
| `Event`        | A normalized `LiveEvent`                                                                                                     |
| `Raw`          | Every webcast message, when `includeRaw: true`                                                                               |
| `Disconnected` | `reason` is `network`, `streamEnd`, or `offline`. `willReconnect` says whether a retry follows.                              |

Each connection attempt does three things:

1. **Room lookup.** [The resolver](../packages/core/src/roomLookup.ts) checks the room API, then the
   JSON in `/@user/live`, then `/@user`. It stops on an explicit ended status (4) or a live status (2)
   with a valid room ID. An ended stream can still have an ID, and a live account's profile can have an
   empty ID. If the resolver has an ID but no status, it calls
   `GET https://webcast.tiktok.com/webcast/room/info/?aid=1988&room_id=…` once to verify the room and
   read its title, viewer count, start time and cover. All lookups are unsigned and share one timeout.

   Both the API and profile must report a missing account for `UserNotFound` to stop polling. Other
   inconclusive results become a retryable `TikTokRequestError` with a message for each attempted source.
   The error keeps the API's HTTP status and rate-limit flag (empty body or HTTP 429).

2. **Device cookie.** A plain `GET https://www.tiktok.com/` returns an anonymous `ttwid` cookie.
   It's cached. If the socket later refuses to open, a fresh cookie is fetched once and the open
   is retried.
3. **Socket.** Connects to `wss://webcast-ws.tiktok.com/webcast/im/ws_proxy/ws_reuse_supplement/`
   and falls back to `webcast-ws.us.tiktok.com`. It sends the `ttwid` cookie and an
   `im_enter_room` frame tagged with a random enter ID. A heartbeat with a rising sequence number
   goes out every 10 seconds. Batches that ask for an ack (`needAck`) are acked with their
   `internalExt`. TikTok answers each heartbeat, so if nothing arrives for 30 seconds (`idleTimeout`),
   the socket counts as dropped and the stream reconnects.

**Why there's no signing.** TikTok's website signs an `im/fetch` request (`X-Bogus`, `X-Gnarly`)
before it opens the socket. The socket itself doesn't depend on that request. Skipping it is why
tiklive needs no signing service, no login, and no headless browser. The cost is that the signed
request normally gives you a resume cursor, and tiklive doesn't have one. Events during a reconnect
gap can be lost.

**Reconnects.** After a drop once connected, the stream retries with exponential backoff: 1 s,
doubling, capped at 30 s, with ±20% jitter. It makes up to 10 attempts (both configurable). Each
retry does a fresh room lookup, because rooms change when a streamer restarts. The stream ends
with `Disconnected { reason: "streamEnd" | "offline" }` when TikTok says the stream ended, or when
the room lookup says the user is no longer live.

**Failure rules:**

- Before the first successful connection, any failure fails the stream immediately. `UserOffline`
  and `SocketOpenFailed` are examples.
- After a connection was established, only `UserNotFound` and `ReconnectFailed` fail the stream.
  Other problems retry.

Interrupting the stream closes the socket.

## Sessions (`server/Session`)

A session follows one streamer and runs until its scope closes.

- **Live streamer:** connects and records `Connected`, `Event`, and `Disconnected`.
- **Offline streamer:** the stream ends with `offline`, so the state goes to `waiting`. The session
  waits `pollInterval` (30 s) and tries again.
- **`UserNotFound`:** the session goes to `error` and stops trying.
- **Other failures:** the session goes to `error` and retries after `pollInterval`.
- **Demo:** the username `demo` runs `demoEvents` (fake events) instead of connecting.

Stats update on each event. Reconnecting to the same room preserves totals and fills in missing room
details without clearing previously known ones. A new room starts with fresh stats and metadata.
A status push is published at most once per second, and only when the stats changed. State changes
publish immediately.

## Session manager (`server/SessionManager`)

- One session per streamer, held in an `RcMap` (reference-counted, so each streamer has one session).
- `acquire(username)` is used by a WebSocket subscription. It holds a reference for as long as the
  subscription lives, and also counts subscribers.
- `watch(username)` (`--watch`, `PUT /api/sessions/:user`) holds a scope that stays open until
  `unwatch`.
- When the last reference is released, the session stays alive for `idleTimeout` (60 s by default)
  and then stops. Watched sessions don't stop this way.

## HTTP layer (`server/http`)

Live event, status and action publications are JSON-encoded once and shared by their WebSocket
subscribers. The cache uses weak publication keys, so it does not retain old messages. Event filters,
action opt-in and replay handling still run per subscription; snapshots and replay envelopes are
encoded separately.

The `guarded` wrapper in `HttpRouter` checks `/ws` and the API routes except `/api/health` in this order.

1. Host allowlist (blocks DNS rebinding)
2. Origin check
3. Authorization: the `authorize` hook if given, otherwise the token (constant-time compare)

Static files get security headers and a Content-Security-Policy. Paths are resolved and checked
to stay inside the static directory.

Static files, `/tiklive.js`, `/media/:file` and `/api/health` bypass all three checks. The media
library API requires the configured authorization, but a viewer with a file URL can load that file directly.

## Server composition (`server/server`)

`Server.layer(options)` takes the `HttpRouter` routes and provides `SessionManager`, `RulesStore`,
`MediaStore`, `SoundSearch`, `PointsStore` and one `RuleEngine` shared by the sessions and the routes. `SessionManager` needs a
TikTok connection layer. By default that's `LiveConnection.layer()`, which uses the runtime's global
`fetch` and `WebSocket`. `ServerOptions.tiktok` replaces it, which is how you add a proxy or a fake in tests.

`Server.layer` doesn't bind a port. It needs an `HttpServer` layer. The bundled ones are in
`packages/server/src/platform/bun.ts` and `node.ts`. The CLI picks one at runtime by checking for `Bun`.

## Actions (`server/rules`)

Actions are rules like "when someone sends a Rose, play a sound and show a GIF". The server evaluates them,
and players (`/overlays/actions.html`) only play what they're sent.

- `RulesStore` holds the rules: `<dataDir>/rules.json`, or memory when there's no data directory. Every
  save replaces the whole list and bumps a revision number. A save based on an older revision fails, so two
  open editor tabs can't overwrite each other. Writes go to a temporary file and are then renamed. A file
  that doesn't decode is moved aside and the server starts with no rules.
- `PointsStore` (`points/PointsStore.ts`) keeps viewer points per streamer, in `<dataDir>/points/<streamer>.json`
  or memory. `SessionManager` records each event there before the rules run on it, so a rule sees the
  viewer's new total. Event writes are batched (at most about every 5 seconds, and once more on stop). Settings,
  adjustments and resets are written before they take effect. Each streamer has its own board lock, so
  a slow load or dashboard save does not block event recording for other streamers. Disk writes remain
  serialized and version-checked. Leaderboard queries select the requested rank prefix with a bounded
  heap instead of sorting every viewer for a small page.
- `MediaStore` keeps uploads in `<dataDir>/media/` with an `index.json`. `/media/:file` only serves names in
  the index, so a request can't reach other paths.
- `SoundSearch` (`rules/SoundSearch.ts`) finds sounds on MyInstants. Browsers can't call the site (no CORS), so the
  server reads its public search page and caches results for 10 minutes. Imports copy the MP3 into the media
  library, so overlays never depend on myinstants.com. Downloads are limited to MyInstants sound URLs, and
  redirects are refused, so the server isn't an open proxy.
- `RuleEngine` runs `evaluate` (`rules/evaluate.ts`, pure) for each event. It keeps cooldowns and like
  counters per streamer, in memory. With no rules, it skips the clock and viewer-points lookup while
  still tracking likes and stream resets. Rules are read on each event, so edits apply immediately.
  Its optional `fireWithExtras` method resolves template extras lazily; custom engines that only implement
  `fire` keep working. It also sends the `webhook` steps of the actions it fires (`rules/webhook.ts`
  builds the requests). These go from the server, not the browser, so they can reach LAN addresses. They run in
  fibers owned by the layer's scope, at most four at once, each with a five-second timeout and no retries.
  The engine drops new webhooks when 100 requests are waiting or running. `Session` publishes the results as `Action` messages after the event. Test events from `/simulate` and
  demo events go through the same path.
- The WebSocket forwards `Action` messages only to subscriptions with `actions: true`. They skip the
  `events` filter and are never replayed, so a reconnecting player doesn't play old actions again.

Running the rules once on the server, not in each overlay, keeps cooldowns and like milestones right
when several players are open.

## Client (`packages/client`)

`TikLive` is a plain class over the global `WebSocket`. It has no Effect, because overlays are plain
browser pages and the client should stay small and dependency-free.
Its types are imported from contracts and erased at build time. Reconnects use backoff, and every
reconnect sends the subscription again. Only clients that opt into `replay: true` request history.

## Errors

Errors are `Schema.TaggedError`s, so they serialize and pattern-match well:

| Error                | Raised by      | Meaning                                                                                              |
| -------------------- | -------------- | ---------------------------------------------------------------------------------------------------- |
| `UserNotFound`       | room lookup    | The account doesn't exist, or is hidden                                                              |
| `UserOffline`        | room lookup    | An initial offline lookup fails the stream. A subsequent offline lookup ends it with `Disconnected`. |
| `TikTokRequestError` | HTTP calls     | Failed request, unexpected response, or rate limit (`rateLimited`, `status`)                         |
| `SocketOpenFailed`   | socket         | No WebSocket host accepted the connection. Has `hosts`                                               |
| `ReconnectFailed`    | reconnect loop | Dropped and `maxAttempts` retries failed. Has `attempts` and `lastError`                             |

`ConnectError` is the union of the ones a `connect` stream can fail with.

## Why Effect

- **Lifecycle.** Sessions, sockets, reconnect timers and subscriptions all need cleanup when someone
  leaves. Scopes and fibers handle that, and interrupting a stream closes its socket.
- **Typed failures.** Each step declares its errors, so the session can tell a permanent failure
  (`UserNotFound`) from one worth retrying (`TikTokRequestError`, `ReconnectFailed`).
- **Testability.** TikTok access is behind the `TikTokWeb` and `WebSocketConstructor` services. Tests swap
  in fakes (`packages/core/src/testing.ts`) and use `TestClock` for timing.
- **Schemas.** The same `Schema` definitions validate injected events (the simulate endpoint), client
  messages, and the server's outgoing types.

## Known gaps

These are things the code does that the design doesn't intend, or things that aren't wired up yet:

- **`internal` error code** is in the schema but never sent.
- **`ServerOptions.port` and `host`** are read only by the platform layers, not by `Server.layer`. Passing
  them to `Server.layer` does nothing.
- **`encodeEnterRoom` takes an optional `cursor`**, but nothing sends one. TikTok's socket has no resume
  cursor in tiklive's flow (see Reconnects above).
- **`packages/core/scripts/record.ts`** is a fixture-recording script that is not part of the package API.
