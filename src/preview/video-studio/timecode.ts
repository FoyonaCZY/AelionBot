// Time in the studio is microseconds; what people read and type is SMPTE-style timecode (HH:MM:SS:FF).
// Pure functions only: the timeline, the transport and the tests share them.

export const US_PER_SEC = 1_000_000;

/** A usable frame rate: the project's, or 30 when it has none. */
export function frameRate(fps: number | undefined): number {
  return typeof fps === 'number' && Number.isFinite(fps) && fps > 0 ? fps : 30;
}

/** The length of one frame. */
export function frameUs(fps: number): number {
  return US_PER_SEC / frameRate(fps);
}

export function usToFrame(us: number, fps: number): number {
  return Math.round((Math.max(0, us) * frameRate(fps)) / US_PER_SEC);
}

export function frameToUs(frame: number, fps: number): number {
  return Math.round((frame * US_PER_SEC) / frameRate(fps));
}

/** The start of the frame nearest to `us`. */
export function snapToFrame(us: number, fps: number): number {
  return frameToUs(usToFrame(us, fps), fps);
}

/**
 * HH:MM:SS:FF. Frames are counted at the project's real rate and labelled at the nominal one (29.97 counts 30 a
 * second), non-drop-frame, the way most editors show NTSC rates by default.
 */
export function formatTimecode(us: number, fps: number): string {
  const nominal = Math.round(frameRate(fps));
  const total = usToFrame(Number.isFinite(us) ? us : 0, fps);
  const frames = total % nominal,
    seconds = Math.floor(total / nominal);
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${pad(Math.floor(seconds / 3600))}:${pad(Math.floor(seconds / 60) % 60)}:${pad(seconds % 60)}:${pad(frames)}`;
}

/** A short ruler label: M:SS at a second or more apart, SS:FF (or the frame) below that. */
export function formatRulerLabel(us: number, stepUs: number, fps: number): string {
  const nominal = Math.round(frameRate(fps));
  const total = usToFrame(us, fps),
    seconds = Math.floor(total / nominal),
    frames = total % nominal;
  const pad = (value: number) => String(value).padStart(2, '0');
  const clock =
    seconds >= 3600
      ? `${Math.floor(seconds / 3600)}:${pad(Math.floor(seconds / 60) % 60)}:${pad(seconds % 60)}`
      : `${Math.floor(seconds / 60)}:${pad(seconds % 60)}`;
  if (stepUs >= US_PER_SEC) return clock;
  return frames ? `${clock}:${pad(frames)}` : clock;
}

/**
 * Reads what someone typed into a timecode field: HH:MM:SS:FF and its shorter forms (MM:SS:FF, SS:FF), a run of
 * digits filled from the right like the field of an editor (`1500` is 15 s 00 f), or seconds with a decimal point
 * (`12.5`). Undefined when it is not a time.
 */
export function parseTimecode(text: string, fps: number): number | undefined {
  const value = text.trim();
  if (!value) return undefined;
  const nominal = Math.round(frameRate(fps));
  const fromParts = (parts: number[]) => {
    const [h, m, s, f] = [0, 0, 0, 0, ...parts].slice(-4) as [number, number, number, number];
    if ([h, m, s, f].some((part) => !Number.isFinite(part) || part < 0)) return undefined;
    return frameToUs((h * 3600 + m * 60 + s) * nominal + f, fps);
  };
  if (/^\d+(\.\d+)?s?$/.test(value) && value.includes('.')) return Math.round(parseFloat(value) * US_PER_SEC);
  if (/^\d+$/.test(value)) {
    const digits = value.slice(-8).padStart(8, '0');
    return fromParts([0, 2, 4, 6].map((at) => Number(digits.slice(at, at + 2))));
  }
  if (/^\d{1,3}([:;.]\d{1,2}){1,3}$/.test(value)) return fromParts(value.split(/[:;.]/).map(Number));
  return undefined;
}

/** Seconds with one decimal, for lengths shown beside a name (3.2). */
export function formatSeconds(us: number): string {
  return (Math.round(us / 100_000) / 10).toFixed(1);
}
