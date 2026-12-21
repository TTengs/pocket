# pocket

Drum along to tabs while listening to Spotify.

Pocket is a personal, local web app. It plays the real recording through Spotify and shows a
Guitar Pro drum tab (rendered with [alphaTab](https://alphatab.net)) with a cursor that follows the
Spotify playback position, like Songsterr.

## Requirements

- **Node.js 24** (e.g. via nvm: `nvm install 24 && nvm use 24`).
- **Google Chrome**. The Spotify Web Playback SDK needs a desktop browser with EME/Widevine.
- **Spotify Premium**. The Web Playback SDK only works for Premium accounts.
- A **Spotify app** on the [Spotify developer dashboard](https://developer.spotify.com/dashboard):
  - Redirect URI: **`http://127.0.0.1:4200/callback`** (exactly; Spotify rejects `localhost`).
  - APIs used: *Web API* and *Web Playback SDK*.
  - While the app is in development mode, add your Spotify account under *User Management*.
  - The client ID lives in [`src/environments/environment.ts`](src/environments/environment.ts).
    Login uses the Authorization Code flow with PKCE, so there is no client secret.

## Setup and run

```bash
npm install      # the project .npmrc points at the public npm registry
npm start        # serves on http://127.0.0.1:4200
```

Open **http://127.0.0.1:4200** (not `localhost`, or the Spotify redirect won't match).

Other scripts:

```bash
npm test         # unit tests (Vitest) for the timing/sync model
npm run build    # production build into dist/pocket
```

## Usage

1. **Load a tab.** Use *Open tab…* for any Guitar Pro file, or *Samples…* for the bundled
   `creep.gp` / `karma-police.gp`. The drum track is selected automatically; the track dropdown
   switches to another track. Only the selected track is rendered.
2. **Log in with Spotify**, then press **Connect player**. This creates a "Pocket" device in the
   browser and transfers playback to it.
3. **Search** for the song and pick a result to start playing it. Use the transport buttons to
   play/pause, jump ±5 s, or go back to just before bar 1. The volume slider sets the Spotify
   player's volume (saved globally).
4. **Sync the cursor** in the right-hand panel:
   - **BPM**: defaults to the tempo in the Guitar Pro file. Type a value to override it if the
     recording is faster or slower than the tab. Use *reset* to go back to the file tempo.
   - **Start offset**: where bar 1 begins in the recording, in ms. The quickest way to set it is to
     pause exactly on the first beat of bar 1 and press *Set to current position*, then fine-tune it
     with the ±10/±100 buttons.
   - **Bar sync points**: live recordings rarely stay exactly on the grid. If the cursor is right at
     first but drifts later (e.g. the band stretches a break), pause on the first beat of the bar
     where it went off and press *Pin bar N to current position* (or press **B** while playing). The
     bar nearest to the cursor is used unless you type a bar number. Bars before the pin keep their
     timing, and the tempo between pins is derived from the pinned times. Each pin can be
     fine-tuned in ms, replayed (▶) or removed (✕); the list also shows the tempo the band played
     before each pin.
   - **Latency**: a global −500…+500 ms compensation for audio output delay (e.g. Bluetooth
     headphones). Positive values hold the cursor back.
5. **Click any beat** in the tab to seek Spotify to that point.

Keyboard shortcuts (ignored while typing in a text or number field):

| Key       | Action                                   |
| --------- | ---------------------------------------- |
| Space     | Play / pause                             |
| ← / →     | Seek −5 s / +5 s                         |
| Home      | Back to 2 s before bar 1                 |
| B         | Pin the bar nearest to the cursor to now |

BPM override, start offset and bar sync points are saved in `localStorage` per Spotify track + tab
file name. Latency and volume are saved globally.

## How it works

- `src/app/tab/alphatab.service.ts` runs alphaTab in `PlayerMode.EnabledExternalMedia`, so alphaTab
  never plays audio itself. Its synth is not used; all audio comes from Spotify.
- `src/app/spotify/` holds the PKCE login (`SpotifyAuthService`), Web API calls (`SpotifyApiService`)
  and the Web Playback SDK wrapper (`SpotifyPlayerService`). The SDK player reports its position via
  `player_state_changed` and `getCurrentState()`, and the app interpolates between reports with
  `performance.now()`.
- `src/app/sync/timing.ts` is a small, pure timing model. It turns the file tempo, BPM override,
  start offset and per-bar sync points into **anchors** (score position ↔ media time). It is
  fully unit tested in `timing.spec.ts`.
- `src/app/sync/sync.service.ts` implements alphaTab's `IExternalMediaHandler` on top of Spotify,
  applies the anchors as alphaTab sync points, and pushes the latency-corrected Spotify position to
  alphaTab about every 50 ms while playing. User clicks on beats are forwarded as Spotify seeks.
- `angular.json` copies alphaTab's music font, worker/worklet modules and soundfont next to the app,
  because alphaTab only ships a Vite/webpack plugin. The soundfont is copied but not loaded, since
  playback is external.

## Roadmap

- [x] Phase 1: tab rendering
- [x] Phase 2: Spotify playback
- [x] Phase 3: cursor sync with manual BPM, start offset and latency
- [x] Per-bar sync points for recordings that drift, volume, keyboard shortcuts
- [ ] Tap-to-sync (tap along to generate sync points for every bar)
