<img src="public/logo.svg" alt="Pocket logo" width="96" />

# pocket

Drum along to tabs while listening to Spotify or YouTube.

Pocket is a personal, local web app. It plays the real recording through Spotify (or a YouTube video)
and shows a Guitar Pro drum tab (rendered with [alphaTab](https://alphatab.net)) with a cursor that
follows the playback position, like Songsterr.

## Requirements

- **Node.js 24** (e.g. via nvm: `nvm install 24 && nvm use 24`).
- **Go 1.25+**, only for the [tab library server](#tab-library-server).
- **Google Chrome**. The Spotify Web Playback SDK needs a desktop browser with EME/Widevine.
- **Spotify Premium**. The Web Playback SDK only works for Premium accounts. (Not needed if you
  only use YouTube as the source.)
- A **Spotify app** on the [Spotify developer dashboard](https://developer.spotify.com/dashboard):
  - Redirect URI: **`http://127.0.0.1:4200/callback`** (exactly; Spotify rejects `localhost`).
  - APIs used: _Web API_ and _Web Playback SDK_.
  - While the app is in development mode, add your Spotify account under _User Management_.
  - The client ID lives in [`src/environments/environment.ts`](src/environments/environment.ts).
    Login uses the Authorization Code flow with PKCE, so there is no client secret.

## Setup and run

```bash
npm install      # the project .npmrc points at the public npm registry
npm start        # serves on http://127.0.0.1:4200
```

Open **http://localhost:4200**. YouTube refuses to embed some videos ("The video's owner doesn't
allow it to be played in other apps", error 150) on a bare IP origin like `127.0.0.1`, while Spotify
only accepts the `127.0.0.1` redirect URI. So `127.0.0.1` just forwards to `localhost` (including
the Spotify callback), and the first time it carries the settings saved on `127.0.0.1` along. The
timing folder chosen for _Save timing_ is per origin, so choose `public/samples` again once.

Other scripts:

```bash
npm test         # unit tests (Vitest) for the timing/sync model
npm run build    # production build into dist/pocket
```

## Tab library server

[`server/`](server) is a small Go server (standard library only). It serves the built app and a
private **tab library**: Guitar Pro files and their timing, so _Save timing_ on the iPad is a `PUT`
that every device sees. The library is protected by a password (`POCKET_PASSWORD`), not by Spotify,
so it also works on devices that can't log in to Spotify. Without the password (or without the
server) Pocket works as before with local files.

In the tab menu, _Unlock library_ asks for the password. The server then sets a signed `HttpOnly`
session cookie (180 days); _Lock library_ removes it. When unlocked, the menu shows:

- **Library**: open a tab from the library.
- **Save to library…**: store the tab you opened with _Open tab…_ (or a sample), together with its
  current timing, as `Artist - Song`. Artist and song are filled in from a file name like
  `Radiohead - Creep.gp`, otherwise from the tab's metadata; you can change them before saving.
- **Upload to library…**: upload Guitar Pro files together with their timing files as they are.
  `Song.json` (as in `public/samples`) and `Song.gp.json` (as saved for local files) are both stored
  as the timing of `Song`.

_Open tab…_ always just opens a file locally; nothing is uploaded until you choose _Save to
library…_.

| Variable          | Default          | Meaning                                                      |
| ----------------- | ---------------- | ------------------------------------------------------------ |
| `PORT`            | `8080`           | HTTP port                                                    |
| `DATA_DIR`        | `data`           | Where tabs and timing are stored (`DATA_DIR/tabs`)           |
| `POCKET_PASSWORD` | (library off)    | Password that unlocks the library; changing it logs out all  |
| `STATIC_DIR`      | (embedded build) | Serve the app from this folder instead of the embedded build |

API: `GET /api/health`, `GET /api/session`, `POST /api/login` (`{"password": "…"}`) and
`POST /api/logout` are public; `GET /api/tabs`, `GET|PUT|DELETE /api/tabs/{name}` and
`GET|PUT /api/tabs/{name}/timing` need the session cookie. Failed logins are rate limited, and
cross-site writes are rejected.

Run it locally next to `npm start` (which proxies `/api` to port 8080, see
[`proxy.conf.json`](proxy.conf.json)):

```bash
cd server
POCKET_PASSWORD=<a password> go run .
go test ./...
```

## Deploy to Railway

The [`Dockerfile`](Dockerfile) builds the app, embeds it in the Go binary and runs it as one small
container; [`railway.toml`](railway.toml) tells Railway to use it.

1. Create a Railway project from this GitHub repository.
2. Add a **volume** to the service, mounted at **`/data`** (the image sets `DATA_DIR=/data`).
3. Set the variable `POCKET_PASSWORD` to a long passphrase.
4. Under _Networking_, generate a domain (e.g. `pocket-production.up.railway.app`).
5. Add `https://<your-domain>/callback` as an extra redirect URI on the Spotify dashboard. Pocket
   uses its own origin's `/callback` everywhere except `localhost`/`127.0.0.1`.
6. Open the site, choose _Tab → Unlock library_ and use _Save to library…_ or _Upload to
   library…_ for your tabs.

The image leaves out `public/samples`, so the deployed site has no public tabs: they are only
reachable through the library. (They are still in this repository, which is public.)

Pocket is also a plain static site: without the server, any static host works (build command
`npm run build`, output directory `dist/pocket/browser`, served at the root of a domain;
[`public/_redirects`](public/_redirects) covers Netlify and Cloudflare Pages). The library is then
unavailable and _Samples…_ tabs are publicly downloadable.

On iPadOS (and iOS) the Spotify Web Playback SDK doesn't work, because every browser there uses
WebKit, which has no Widevine. Use YouTube or Synth there. _Save timing_ falls back to a download.

## Usage

1. **Load a tab.** Use _Open tab…_ for any Guitar Pro file, or _Samples…_ for the bundled
   tabs in `public/samples` (run `npm run generate:samples` after adding one there). The drum track is selected automatically; the track dropdown
   switches to another track. Only the selected track is rendered.
2. **Log in with Spotify**, then press **Connect player**. This creates a "Pocket" device in the
   browser and transfers playback to it.
3. **Search** for the song and pick a result to start playing it. When the Guitar Pro file has a
   title (and artist), Pocket searches Spotify for it automatically as soon as the player is
   connected, unless that song is already playing. Use the transport buttons to
   play/pause, jump ±5 s, or go back to just before bar 1. The volume slider sets the Spotify
   player's volume (saved globally).
4. **Sync the cursor** in the right-hand panel:
   - **BPM**: defaults to the tempo in the Guitar Pro file. Type a value to override it if the
     recording is faster or slower than the tab. Use _reset_ to go back to the file tempo.
   - **Start offset**: where bar 1 begins in the recording, in ms. The quickest way to set it is to
     pause exactly on the first beat of bar 1 and press _Set to current position_, then fine-tune it
     with the ±10/±100 buttons.
   - **Bar sync points**: live recordings rarely stay exactly on the grid. If the cursor is right at
     first but drifts later (e.g. the band stretches a break), pause on the first beat of the bar
     where it went off and press _Pin bar N to current position_ (or press **B** while playing). The
     bar nearest to the cursor is used unless you type a bar number. Bars before the pin keep their
     timing, and the tempo between pins is derived from the pinned times. Each pin can be
     fine-tuned in ms, replayed (▶) or removed (✕); the list also shows the tempo the band played
     before each pin.
   - **Tap along**: the fastest way to sync a whole song. While it plays, press **T** (or the
     _Tap downbeat_ button) on the first beat of every bar; each tap pins that bar. The first tap
     goes to the bar nearest the cursor, or to the bar number you typed. After that, taps follow
     on bar by bar, using the tempo measured between taps. Skipped bars are recognised, double
     taps are ignored, and seeking or skipping more than 4 bars starts a new run. **Z** undoes the
     last tap. Pins work with the start offset and latency, so set the latency first.
   - **Latency**: a −500…+500 ms compensation for audio output delay (e.g. Bluetooth
     headphones). Positive values hold the cursor back.
5. **Click any beat** in the tab to seek the recording to that point.
6. **YouTube instead of Spotify.** Pick _YouTube_ under _Playback_. Paste a video link or ID and
   press _Load_; _Search on YouTube ↗_ opens a YouTube search for the song in a new tab. No Spotify
   login or API key is needed. The video plays in a small embed in the side panel, and the speed
   slider (25–150 %) changes its playback rate, so you can practise slower along with the real
   recording; the cursor follows at the same rate. Sync, bar pins, tap along, loops and count-in
   all work as with Spotify. Once you've found a video that works, press _Save video for this tab_
   to store it in the tab's timing file, so it loads with the tab (in any browser). The browser
   also remembers the last video per tab, which takes precedence. Some videos (often official
   label uploads) don't allow embedding; Pocket shows an error, so pick another upload of the song.
7. **Practise** with the _Playback_ and _Loop_ sections at the top of the right-hand panel:
   - **Loop**: drag across bars in the tab, type a _From/To bar_ range and press _Set_, or press
     **L** to loop the bar under the cursor. Loops always cover whole bars. Spotify jumps back to
     the loop start at the end of the last bar, and play starts from the loop if the cursor is
     outside it. Click outside the loop, press **L** again or press _Clear_ to end it.
   - **Count-in**: plays one bar of clicks (accent on the first) before playback starts, in the
     tempo of the bar you start in. With Spotify, the recording is rewound by one bar, so the
     clicks lead straight into the bar; before bar 1 they click over silence.
   - **Synth (speed)**: Spotify can't change speed, so this mode (or YouTube) plays the tab with alphaTab's
     own synthesiser (all tracks) at 25–150 % speed, with an optional metronome. _Mute drums_
     leaves out the drum track so you can play it yourself. Loops and count-in work here too.
     Switching back to _Spotify_ continues the recording from the cursor.
8. **Forgot a symbol?** Press _🥁 Key_ in the top bar (or **K**) for the drum key: every
   instrument the drum track uses, drawn as in the tab (e.g. closed vs. open hi-hat), with how
   often it occurs. Below that it explains the markings the track uses (ghost notes in brackets,
   accents, chokes, rolls, flams) and which drums they're on. **Esc** closes it.

Keyboard shortcuts (ignored while typing in a text or number field). Space always plays/pauses,
even with a button, dropdown, checkbox or the YouTube video focused; only text fields type it:

| Key   | Action                                      |
| ----- | ------------------------------------------- |
| Space | Play / pause                                |
| ← / → | Seek −5 s / +5 s                            |
| Home  | Back to the loop start, or 2 s before bar 1 |
| L     | Loop the current bar / end the loop         |
| B     | Pin the bar nearest to the cursor to now    |
| T     | Tap a downbeat (tap along)                  |
| Z     | Undo the last tap                           |
| K     | Show / hide the drum key                    |

Timing settings (BPM override, start offset, bar sync points and latency) are kept per tab file and
playback type (Spotify, YouTube or synth) in a companion JSON file next to the tab, e.g.
`public/samples/Radiohead - Karma Police.json`. The YouTube entry also holds the video
(`videoId`). Press _Save timing for …_ in the sync panel to write it: the first time, choose the `public/samples` folder (browsers without the File System
Access API download the file instead, for you to place there). Tabs opened from the library save
their timing to the library instead. Volume, the chosen source and the
practice settings (speed, count-in, metronome, mute drums) are saved globally in `localStorage`. B, T and Z only work with a recording (Spotify or
YouTube), not in synth mode.

## How it works

The code follows a flat Angular layout: `components/` (one folder per standalone component with
separate template and styles), `services/`, `models/` (interfaces and enums) and `utils/` (pure,
unit-tested functions).

- `services/alphatab.service.ts` runs alphaTab in `PlayerMode.EnabledExternalMedia`, so alphaTab
  never plays audio itself with a recording; all audio comes from Spotify or YouTube. Synth mode is
  opt-in.
- Both recording sources implement the `MediaPlayer` interface (`models/media-player.model.ts`):
  position, duration, rate, play/pause/seek and volume. `MediaSourceService` holds the chosen source
  and exposes the active player.
- `SpotifyAuthService` (PKCE login), `SpotifyApiService` (Web API) and `SpotifyPlayerService` (Web
  Playback SDK) cover Spotify. The SDK player reports its position via `player_state_changed` and
  `getCurrentState()`, and the app interpolates between reports with `performance.now()`.
- `YouTubePlayerService` wraps the YouTube IFrame Player API. It polls `getCurrentTime()`, smooths
  it the same way and supports `setPlaybackRate()` (0.25–2).
- `utils/drum-key.ts` lists the drum articulations a track uses (name, staff position, notehead
  and technique glyphs); `drum-key-panel` draws them with alphaTab's Bravura font.
- `utils/timing.ts` is a small, pure timing model. It turns the file tempo, BPM override,
  start offset and per-bar sync points into **anchors** (score position ↔ media time). It is
  fully unit tested in `timing.spec.ts`. Positions are in recording time, so they stay valid at
  any playback rate.
- `services/sync.service.ts` implements alphaTab's `IExternalMediaHandler` on top of the active
  player, applies the anchors as alphaTab sync points, sets alphaTab's playback speed to the
  player's rate, and pushes the latency-corrected position to alphaTab about every 50 ms while
  playing. User clicks on beats are forwarded as seeks.
- `services/playback.service.ts` is the transport the UI uses. It switches alphaTab between
  external media (Spotify/YouTube) and its synthesiser (`updateSettings()` recreates the player), and
  handles loops and count-ins. A loop is a whole-bar range: in synth mode it becomes alphaTab's
  `playbackRange` + `isLooping`; with a recording, `SyncService` seeks back to the loop start and
  keeps alphaTab's cursor inside the range. `metronome.service.ts` schedules the Spotify count-in
  clicks with Web Audio on the player's reported clock (scaled by its rate).
- `angular.json` copies alphaTab's music font, worker/worklet modules and soundfont next to the app,
  because alphaTab only ships a Vite/webpack plugin. The soundfont is only loaded in synth mode.

## Roadmap

- [x] Phase 1: tab rendering
- [x] Phase 2: Spotify playback
- [x] Phase 3: cursor sync with manual BPM, start offset and latency
- [x] Per-bar sync points for recordings that drift, volume, keyboard shortcuts
- [x] Tap-to-sync (tap along to generate sync points for every bar)
- [x] Loops, count-in, slow practice with alphaTab's synth, automatic Spotify search
- [x] Drum key (symbol cheat sheet), room above the followed line
- [x] YouTube as an alternative source, with speed control
