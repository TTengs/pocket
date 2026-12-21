<img src="public/logo.svg" alt="Pocket logo" width="96" />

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
  - APIs used: _Web API_ and _Web Playback SDK_.
  - While the app is in development mode, add your Spotify account under _User Management_.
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

1. **Load a tab.** Use _Open tab…_ for any Guitar Pro file, or _Samples…_ for the bundled
   `creep.gp` / `karma-police.gp`. The drum track is selected automatically; the track dropdown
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
   - **Latency**: a global −500…+500 ms compensation for audio output delay (e.g. Bluetooth
     headphones). Positive values hold the cursor back.
5. **Click any beat** in the tab to seek Spotify to that point.
6. **Practise** with the _Playback_ and _Loop_ sections at the top of the right-hand panel:
   - **Loop**: drag across bars in the tab, type a _From/To bar_ range and press _Set_, or press
     **L** to loop the bar under the cursor. Loops always cover whole bars. Spotify jumps back to
     the loop start at the end of the last bar, and play starts from the loop if the cursor is
     outside it. Click outside the loop, press **L** again or press _Clear_ to end it.
   - **Count-in**: plays one bar of clicks (accent on the first) before playback starts, in the
     tempo of the bar you start in. With Spotify, the recording is rewound by one bar, so the
     clicks lead straight into the bar; before bar 1 they click over silence.
   - **Synth (speed)**: Spotify can't change speed, so this mode plays the tab with alphaTab's
     own synthesiser (all tracks) at 25–150 % speed, with an optional metronome. _Mute drums_
     leaves out the drum track so you can play it yourself. Loops and count-in work here too.
     Switching back to _Spotify_ continues the recording from the cursor.
7. **Forgot a symbol?** Press _🥁 Key_ in the top bar (or **K**) for the drum key: every
   instrument the drum track uses, drawn as in the tab (e.g. closed vs. open hi-hat), with how
   often it occurs. Below that it explains the markings the track uses (ghost notes in brackets,
   accents, chokes, rolls, flams) and which drums they're on. **Esc** closes it.

Keyboard shortcuts (ignored while typing in a text or number field):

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

BPM override, start offset and bar sync points are saved in `localStorage` per Spotify track + tab
file name. Latency, volume and the practice settings (speed, count-in, metronome, mute drums) are
saved globally. B, T and Z only work in Spotify mode.

## How it works

- `src/app/tab/alphatab.service.ts` runs alphaTab in `PlayerMode.EnabledExternalMedia`, so alphaTab
  never plays audio itself in Spotify mode; all audio comes from Spotify. Synth mode is opt-in.
- `src/app/spotify/` holds the PKCE login (`SpotifyAuthService`), Web API calls (`SpotifyApiService`)
  and the Web Playback SDK wrapper (`SpotifyPlayerService`). The SDK player reports its position via
  `player_state_changed` and `getCurrentState()`, and the app interpolates between reports with
  `performance.now()`.
- `src/app/tab/drum-key.ts` lists the drum articulations a track uses (name, staff position,
  notehead and technique glyphs); `drum-key-panel.ts` draws them with alphaTab's Bravura font.
- `src/app/sync/timing.ts` is a small, pure timing model. It turns the file tempo, BPM override,
  start offset and per-bar sync points into **anchors** (score position ↔ media time). It is
  fully unit tested in `timing.spec.ts`.
- `src/app/sync/sync.service.ts` implements alphaTab's `IExternalMediaHandler` on top of Spotify,
  applies the anchors as alphaTab sync points, and pushes the latency-corrected Spotify position to
  alphaTab about every 50 ms while playing. User clicks on beats are forwarded as Spotify seeks.
- `src/app/practice/playback.service.ts` is the transport the UI uses. It switches alphaTab between
  external media (Spotify) and its synthesiser (`updateSettings()` recreates the player), and
  handles loops and count-ins. A loop is a whole-bar range: in synth mode it becomes alphaTab's
  `playbackRange` + `isLooping`; with Spotify, `SyncService` seeks back to the loop start and
  keeps alphaTab's cursor inside the range. `metronome.service.ts` schedules the Spotify count-in
  clicks with Web Audio on Spotify's reported clock.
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
