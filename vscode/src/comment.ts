/**
 * Line comments for ledg documents. A comment is a ";" in the first column;
 * after the two-space indentation, ";" starts transaction or posting metadata
 * instead. VS Code's own comment commands insert the marker after the
 * indentation, so ledg documents use these instead.
 */

export type CommentMode = "toggle" | "add" | "remove";

export const COMMENT_PREFIX = "; ";

function isBlank(line: string): boolean {
  return !line.trim();
}

function isComment(line: string): boolean {
  return line.startsWith(";");
}

/**
 * Comments or uncomments lines. Blank lines are left alone; "toggle" removes
 * the comments if every other line is commented, and adds them otherwise.
 */
export function commentLines(lines: readonly string[], mode: CommentMode): string[] {
  const remove = mode === "remove" ||
    (mode === "toggle" && lines.some(line => !isBlank(line)) && lines.every(line => isBlank(line) || isComment(line)));

  return lines.map(line => {
    if (isBlank(line)) return line;
    if (!remove) return COMMENT_PREFIX + line;
    return isComment(line) ? line.replace(/^; ?/, "") : line;
  });
}
