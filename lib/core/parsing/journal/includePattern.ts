import { globSync } from "glob";
import { readdirSync, statSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";

/**
 * Returns the files an include pattern matches, sorted. Braces, and "*" or "?"
 * in the file name, are matched here. Other patterns, and all patterns on
 * Windows, are passed to glob, whose first call takes tens of milliseconds.
 */
export function matchIncludePattern(directory: string, pattern: string): string[] {
  // glob paths must not include "\" due to the need for escaping glob
  // patterns; if we're on windows, we make exception for this and accept
  // the limitation that the user can never match a file with "*" etc. in
  // its name
  const windowsPathsNoEscape = process.platform === "win32";
  // Globstars, character classes, extended globs and escapes go to glob
  const expanded = windowsPathsNoEscape || /\*\*|[[\]()!+@\\]/.test(pattern) ? undefined : expandBraces(pattern);
  const simple = expanded?.every(path => !/[*?{}]/.test(dirname(path)) && !/[{}]/.test(basename(path)));
  if (!expanded || !simple) {
    // Matched relative to the directory, so that "[1]" or "{a,b}" in its path is not read as a pattern
    return globSync(pattern, { cwd: directory, absolute: true, nodir: true, windowsPathsNoEscape }).sort(); // we sort lexicographically
  }

  const matches = new Set<string>();
  for (const relative of expanded) {
    const path = resolve(directory, relative);
    const name = basename(path);
    if (!/[*?]/.test(name)) {
      if (isFile(path)) matches.add(resolve(path));
      continue;
    }

    // As in glob, "*" and "?" match within the file name only, and match a
    // leading dot only if the pattern starts with one
    const regex = new RegExp("^" + name.replace(/[.+^${}()|\\]/g, "\\$&").replace(/\*/g, ".*").replace(/\?/g, ".") + "$", "s");
    const parent = dirname(path);
    let names: string[];
    try {
      names = readdirSync(parent);
    } catch {
      continue;
    }
    for (const candidate of names) {
      if (regex.test(candidate) && (name.startsWith(".") || !candidate.startsWith(".")) && isFile(join(parent, candidate))) {
        matches.add(resolve(parent, candidate));
      }
    }
  }
  return [...matches].sort();
}

/**
 * Expands "a.{x,y}" to "a.x" and "a.y". Returns undefined for nested,
 * unclosed or comma-less braces and ranges such as "{1..3}", which are left
 * to glob.
 */
function expandBraces(pattern: string): string[] | undefined {
  const open = pattern.indexOf("{");
  if (open < 0) return [pattern];
  const close = pattern.indexOf("}", open);
  const body = pattern.substring(open + 1, close);
  // Braces without a comma are literal in glob
  if (close < 0 || body.includes("{") || body.includes("..") || !body.includes(",")) return undefined;

  const results: string[] = [];
  for (const option of body.split(",")) {
    const rest = expandBraces(pattern.substring(0, open) + option + pattern.substring(close + 1));
    if (!rest) return undefined;
    results.push(...rest);
  }
  return results;
}

function isFile(path: string): boolean {
  return statSync(path, { throwIfNoEntry: false })?.isFile() ?? false;
}
