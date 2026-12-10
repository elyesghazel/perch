/** The daemon accepts a thread title of 1 to 256 UTF-8 bytes (not characters)
 *  without control characters. */
export const TITLE_MAX_BYTES = 256;

const encoder = new TextEncoder();

export function utf8Bytes(text: string): number {
  return encoder.encode(text).length;
}

/** What to fix in a title before the daemon would refuse it, or "". */
export function titleProblem(title: string): string {
  const text = title.trim();
  if (!text) return "";
  if (/\p{Cc}|(?![\u200C\u200D])\p{Cf}/u.test(text)) return "Remove the control or invisible direction characters from the title.";
  const bytes = utf8Bytes(text);
  if (bytes > TITLE_MAX_BYTES) {
    return `The title is ${bytes} bytes; the limit is ${TITLE_MAX_BYTES} bytes. Shorten it (an emoji or a kanji takes 3 to 4 bytes).`;
  }
  return "";
}
