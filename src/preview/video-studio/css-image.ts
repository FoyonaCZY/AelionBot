// Pictures in the studio's styles. A data URL in CSS is carried, whole, through every style and layout pass, and in a
// custom property (--vs-poster) it is handed down to every descendant: a project whose posters were a megabyte each
// spent half a second laying out each frame while scrubbing. Big data URLs go into CSS as short blob: URLs instead,
// made once per picture and kept while a studio is open.

const SHORT_ENOUGH = 4096;
/** How long the URLs outlive the last studio: a studio replaced by another renders the new one before the old one's
 * cleanup runs, and the new one may already be showing the same pictures. */
const RELEASE_DELAY_MS = 30_000;
const blobUrls = new Map<string, string>();
let holders = 0;
let releaseTimer: ReturnType<typeof setTimeout> | undefined;

/** A data, blob or http URL as a CSS image value. */
export function cssImage(url: string): string {
  return `url("${shortImageUrl(url).replace(/["\\\n\r]/g, (char) => encodeURIComponent(char))}")`;
}

/** Keeps the blob URLs alive while a studio is open; a while after the last one closes they are released. */
export function retainCssImages(): () => void {
  holders++;
  clearTimeout(releaseTimer);
  let released = false;
  return () => {
    if (released) return;
    released = true;
    if (--holders > 0) return;
    releaseTimer = setTimeout(() => {
      if (holders > 0) return;
      for (const url of blobUrls.values()) URL.revokeObjectURL(url);
      blobUrls.clear();
    }, RELEASE_DELAY_MS);
  };
}

function shortImageUrl(url: string): string {
  if (url.length <= SHORT_ENOUGH || !url.startsWith('data:')) return url;
  const known = blobUrls.get(url);
  if (known) return known;
  const blob = dataUrlBlob(url);
  if (!blob) return url;
  const short = URL.createObjectURL(blob);
  blobUrls.set(url, short);
  return short;
}

function dataUrlBlob(url: string): Blob | undefined {
  const comma = url.indexOf(',');
  const header = comma > 5 ? url.slice(5, comma) : '';
  if (!header.endsWith(';base64')) return undefined;
  try {
    return new Blob([decodeBase64(url.slice(comma + 1))], { type: header.slice(0, -';base64'.length) });
  } catch {
    return undefined;
  }
}

const nativeFromBase64 = (Uint8Array as unknown as { fromBase64?: (text: string) => Uint8Array<ArrayBuffer> })
  .fromBase64;

function decodeBase64(text: string): Uint8Array<ArrayBuffer> {
  if (nativeFromBase64) return nativeFromBase64(text);
  const binary = atob(text);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index++) bytes[index] = binary.charCodeAt(index);
  return bytes;
}
