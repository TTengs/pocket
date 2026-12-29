/** States reported by the YouTube IFrame player (mirrors `YT.PlayerState`, usable before the API loads). */
export enum YouTubeState {
  Unstarted = -1,
  Ended = 0,
  Playing = 1,
  Paused = 2,
  Buffering = 3,
  Cued = 5,
}
