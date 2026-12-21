/** Formats milliseconds as m:ss.mmm (or m:ss with `withMs = false`). */
export function formatMs(ms: number, withMs = true): string {
  const sign = ms < 0 ? '-' : '';
  const abs = Math.abs(Math.round(ms));
  const minutes = Math.floor(abs / 60_000);
  const seconds = Math.floor((abs % 60_000) / 1000);
  const millis = abs % 1000;
  const base = `${sign}${minutes}:${String(seconds).padStart(2, '0')}`;
  return withMs ? `${base}.${String(millis).padStart(3, '0')}` : base;
}
