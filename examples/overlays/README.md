# Example overlays

The dashboard and seven OBS overlays are plain HTML and JavaScript. Run `bun run dev` or `bun run start`
from the repo root. Both build the browser client at `/tiklive.js` and serve this folder at
http://127.0.0.1:8080/. The published CLI serves the same pages by default.

## Dashboard pages

- `index.html` shows the live chat, filters, goals, gifts and top gifters.
- `overlays.html` previews overlays, adjusts options and copies OBS URLs. Try
  [the demo previews](http://127.0.0.1:8080/overlays.html?username=demo) without a saved username.
- `actions.html` lets you create and test rules for media, speech, scene changes and webhooks.
- `media.html` manages uploaded files, recordings and imported sounds.
- `viewers.html` shows the points leaderboard, earning settings and adjustments.
- `settings.html` changes the saved username and appearance.

## OBS browser sources

| File                        | What it shows                                                        |
| --------------------------- | -------------------------------------------------------------------- |
| `overlays/chat.html`        | Live chat with optional gifts, follows and joins                     |
| `overlays/alerts.html`      | Queued gift, follow, subscription and share alerts                   |
| `overlays/goal.html`        | A progress bar for a metric you choose                               |
| `overlays/timer.html`       | A countdown that gifts, follows, subscriptions and shares can extend |
| `overlays/leaderboard.html` | Top gifters and likers this stream, or viewer points across streams  |
| `overlays/wheel.html`       | A wheel triggered by gifts or chat commands                          |
| `overlays/actions.html`     | The player for media, speech and OBS scene changes                   |

The URL parameters, the OBS setup, and how to write your own overlay are in
[docs/user/overlays.md](../../docs/user/overlays.md). The client API is in
[docs/user/library.md](../../docs/user/library.md).
