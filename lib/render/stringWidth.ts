import emojiRegex from "emoji-regex";
import { eastAsianWidth } from "get-east-asian-width";
import stripAnsi from "strip-ansi";

// Adapted from string-width 7.2.0 (MIT, Sindre Sorhus). The segmenter is
// created on first use. Creating it loads ICU data, which takes tens of
// milliseconds, and printable ASCII text never needs it.
let segmenter: Intl.Segmenter | undefined;
const PRINTABLE_ASCII = /^[\x20-\x7e]*$/;
const DEFAULT_IGNORABLE = /^\p{Default_Ignorable_Code_Point}$/u;

/** Columns that `text` takes in a terminal, ignoring ANSI escape codes. */
export function stringWidth(text: string): number {
  text = stripAnsi(text);
  if (PRINTABLE_ASCII.test(text)) return text.length;

  segmenter ??= new Intl.Segmenter();
  let width = 0;
  for (const { segment } of segmenter.segment(text)) {
    const codePoint = segment.codePointAt(0)!;

    // Control, zero-width, combining, surrogate, variation-selector and
    // default-ignorable characters take no columns
    if (codePoint <= 0x1F || (codePoint >= 0x7F && codePoint <= 0x9F)) continue;
    if ((codePoint >= 0x200B && codePoint <= 0x200F) || codePoint === 0xFEFF) continue;
    if ((codePoint >= 0x300 && codePoint <= 0x36F) || (codePoint >= 0x1AB0 && codePoint <= 0x1AFF) ||
      (codePoint >= 0x1DC0 && codePoint <= 0x1DFF) || (codePoint >= 0x20D0 && codePoint <= 0x20FF) ||
      (codePoint >= 0xFE20 && codePoint <= 0xFE2F)) continue;
    if (codePoint >= 0xD800 && codePoint <= 0xDFFF) continue;
    if (codePoint >= 0xFE00 && codePoint <= 0xFE0F) continue;
    if (DEFAULT_IGNORABLE.test(segment)) continue;

    if (emojiRegex().test(segment)) {
      width += 2;
      continue;
    }
    width += eastAsianWidth(codePoint, { ambiguousAsWide: false });
  }
  return width;
}
