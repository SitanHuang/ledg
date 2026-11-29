// Order of printable ASCII at the primary level of ICU's root collation.
// Upper and lower case of a letter share a place.
const ORDER = [
  " ", "_", "-", ",", ";", ":", "!", "?", ".", "'", "\"", "(", ")", "[", "]", "{", "}", "@", "*", "/", "\\", "&", "#",
  "%", "`", "^", "+", "<", "=", ">", "|", "~", "$", ..."0123456789", ..."abcdefghijklmnopqrstuvwxyz",
];
const PRIMARY = new Uint8Array(128);
ORDER.forEach((c, i) => {
  PRIMARY[c.charCodeAt(0)] = i + 1;
  PRIMARY[c.toUpperCase().charCodeAt(0)] = i + 1;
});

const isPrintableAscii = (code: number) => code >= 32 && code <= 126;

// Whether the locale, as Node's ICU picks it from the environment, orders
// ASCII as the root collation does. Other locales, such as Czech, use
// localeCompare.
const ROOT_ORDER = /^(?:C|POSIX|en)(?:[_.@-]|$)/i.test(
  // An empty variable counts as unset
  // eslint-disable-next-line @typescript-eslint/prefer-nullish-coalescing
  process.env.LC_ALL || process.env.LC_MESSAGES || process.env.LANG || "C",
);

function restIsAscii(text: string, from: number): boolean {
  for (let i = from; i < text.length; i++) {
    if (!isPrintableAscii(text.charCodeAt(i))) return false;
  }
  return true;
}

/**
 * Compares as `a.localeCompare(b)` does. For printable ASCII it avoids loading
 * ICU, which takes tens of milliseconds at startup. Other text is passed to
 * localeCompare, which is faster once ICU is loaded.
 */
export function compareText(a: string, b: string): number {
  if (!ROOT_ORDER) return a.localeCompare(b);
  const length = Math.min(a.length, b.length);
  // Case decides only when the strings are otherwise equal, and lowercase
  // sorts first
  let caseOrder = 0;
  for (let i = 0; i < length; i++) {
    const x = a.charCodeAt(i), y = b.charCodeAt(i);
    if (x === y) continue;
    if (!isPrintableAscii(x) || !isPrintableAscii(y)) return a.localeCompare(b);

    const order = PRIMARY[x] - PRIMARY[y];
    if (order) {
      return restIsAscii(a, i) && restIsAscii(b, i) ? order : a.localeCompare(b);
    }
    caseOrder ||= x > y ? -1 : 1;
  }
  if (!restIsAscii(a, length) || !restIsAscii(b, length)) return a.localeCompare(b);
  return a.length - b.length || caseOrder;
}
