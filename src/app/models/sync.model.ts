import { BarSyncPoint, BarTime, MediaRange, SongSyncSettings } from '../utils/timing';
import { PlaybackMode } from './playback-mode.enum';

/** A loop in media time; `limitMs` is the latest position pushed to alphaTab inside the loop. */
export interface MediaLoop extends MediaRange {
  limitMs: number;
}

/** A bar sync point as shown in the UI. */
export interface SyncPointRow {
  point: BarSyncPoint;
  /** 1-based bar number. */
  barNumber: number;
  /** Whether the bar is played more than once (repeats), so the occurrence matters. */
  repeated: boolean;
  /** Tempo of the recording between the previous anchor and this one. */
  bpmBefore: number | null;
  /** Whether the point is used; points for bars missing from the tab are ignored. */
  active: boolean;
}

/** What the last downbeat tap did, shown in the UI. */
export interface TapFeedback {
  bar: BarTime;
  /** Tempo measured since the previous tap, or null for the first tap of a run. */
  bpm: number | null;
  /** Taps in the current run. */
  count: number;
}

/** Sync settings of one tab for one playback mode, as saved in the tab's companion JSON file. */
export interface TabTimingSettings extends SongSyncSettings {
  latencyMs: number;
  /** YouTube only: the video the timing belongs to, loaded with the tab. */
  videoId?: string;
}

/** Contents of a tab's companion JSON file (`<tab file>.json`), keyed by playback mode. */
export type TabTimingFile = Partial<Record<PlaybackMode, TabTimingSettings>>;
