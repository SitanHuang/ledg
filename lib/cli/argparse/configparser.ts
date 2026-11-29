import { readFileSync, statSync } from "fs";
import { SourceableError } from "../../core/errors.ts";
import { hasResult, isOk, Maybe, Ok, Result } from "../../core/types.ts";

type ConfigGroupKey = string | symbol;
type ConfigGroup = Map<string, string>;

export class ConfigParser {
  static readonly DEFAULT_GROUP_KEY: unique symbol = Symbol("DEFAULT");

  private readonly configGroups = new Map<ConfigGroupKey, ConfigGroup>();

  /**
   * Parsed files, keyed by path and modification time. Commands that parse
   * their own options, such as each budget tracker, load the same files again.
   */
  private static readonly cache = new Map<string, { mtime: number, parsed: ConfigParser | SourceableError }>();

  load(path: string): Maybe<SourceableError> {
    const mtime = statSync(path).mtimeMs;
    let cached = ConfigParser.cache.get(path);
    if (cached?.mtime !== mtime) {
      const parser = new ConfigParser();
      const result = parser.readLines(readFileSync(path, 'utf-8').split(/\r\n|\n|\r/));
      cached = { mtime, parsed: isOk(result) ? parser : result };
      ConfigParser.cache.set(path, cached);
    }
    if (cached.parsed instanceof SourceableError) return cached.parsed;

    for (const [key, group] of cached.parsed.configGroups) {
      const target = this.getOrCreateGroupMap(key);
      for (const [name, value] of group) target.set(name, value);
    }
    return Ok;
  }

  getConfigGroup(key: ConfigGroupKey) {
    const defaults = new Map(this.configGroups.get(ConfigParser.DEFAULT_GROUP_KEY) ?? new Map());

    const result = this.getOrCreateGroupMap(key);

    return new Map([...defaults, ...result]);
  }

  private getOrCreateGroupMap(key: ConfigGroupKey) {
    let result = this.configGroups.get(key);
    if (!result) {
      this.configGroups.set(key, result = new Map());
    }
    return result;
  }

  walkEntries(key: ConfigGroupKey): [string, string][] {
    const defaultIterator = this.getConfigGroup(ConfigParser.DEFAULT_GROUP_KEY).entries();

    if (key !== ConfigParser.DEFAULT_GROUP_KEY) {
      const group = this.configGroups.get(key);

      if (group) {
        return [...defaultIterator, ...group.entries()];
      }
    }

    return [...defaultIterator];
  }

  private readLines(lines: string[]): Maybe<SourceableError> {
    let currentGroupKey: ConfigGroupKey = ConfigParser.DEFAULT_GROUP_KEY;
    let currentGroup = this.getOrCreateGroupMap(currentGroupKey);

    for (let i = 0;i < lines.length;i++) {
      const line = stripComment(lines[i]).trim();

      if (!line) {
        continue;
      }

      const groupMatch = /^\[([^[\]]+)\]$/.exec(line);
      if (groupMatch?.[1]) {
        currentGroupKey = groupMatch[1];
        currentGroup = this.getOrCreateGroupMap(currentGroupKey);
        continue;
      }

      const matches = /^([^=]+)=(.*)$/.exec(line);

      if (!matches?.[2]) {
        return new SourceableError("Invalid configuration syntax.", lines.join("\n"), i);
      }

      const val = this.parseValue(matches[2].trim());

      if (!hasResult(val)) {
        const error = new SourceableError("Invalid value syntax. Use either raw string OR JSON string.", lines.join("\n"), i);
        error.cause = val;
        return error;
      }

      currentGroup.set(matches[1].trim(), val);
    }

    return Ok;
  }

  private parseValue(raw: string): Result<string> {
    if (raw.startsWith('"') && raw.endsWith('"')) {
      try {
        raw = JSON.parse(raw);
      } catch (e) {
        return e as Error;
      }
    }
    return raw;
  }
}

/**
 * A line without its comment: "#", ";" or "//" at the start of the line or
 * after whitespace, outside quotes. A ";" inside a value, as in
 * "amount-format = minFractionDigits=0; USD: displayPrecision=0", is kept.
 */
function stripComment(line: string): string {
  let quote: string | undefined;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (quote) {
      if (c === "\\") i++;
      else if (c === quote) quote = undefined;
    } else if (c === '"' || c === "'") {
      quote = c;
    } else if ((c === "#" || c === ";" || line.startsWith("//", i)) && (i === 0 || /\s/.test(line[i - 1]))) {
      return line.substring(0, i);
    }
  }
  return line;
}
