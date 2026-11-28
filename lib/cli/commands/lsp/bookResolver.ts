import { statSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { isOk } from "../../../core/types.ts";
import { ConfigParser } from "../../argparse/configparser.ts";

export interface BookResolverOptions {
  /** Command name whose .ledg2rc section may also set `file`. */
  readonly commandName: string;
  readonly fallback?: string;
  /** Directory above which no .ledg2rc is read. */
  readonly ceiling?: string;
}

/**
 * Finds the root journal ("book") that a document belongs to: the `file` of
 * the nearest .ledg2rc in the document's directory or one of its parents,
 * otherwise `fallback`, otherwise the document itself.
 *
 * Unlike the CLI, which reads only ./.ledg2rc and ~/.ledg2rc, parents are
 * searched because an editor opens files deep inside a book's directory.
 */
export class BookResolver {
  private readonly fileByDirectory = new Map<string, string | undefined>();

  constructor(private readonly options: BookResolverOptions) { }

  resolve(documentPath: string): string {
    return this.configuredFile(dirname(documentPath)) ?? this.options.fallback ?? documentPath;
  }

  private configuredFile(directory: string): string | undefined {
    if (this.fileByDirectory.has(directory)) {
      return this.fileByDirectory.get(directory);
    }

    let file = this.readFileKey(directory);

    const parent = dirname(directory);
    if (file === undefined && parent !== directory && directory !== this.options.ceiling) {
      file = this.configuredFile(parent);
    }

    this.fileByDirectory.set(directory, file);
    return file;
  }

  /** The `file` set by `directory`/.ledg2rc, resolved against `directory`. */
  private readFileKey(directory: string): string | undefined {
    const configPath = resolve(directory, ".ledg2rc");
    if (!statSync(configPath, { throwIfNoEntry: false })?.isFile()) {
      return undefined;
    }

    const parser = new ConfigParser();
    try {
      if (!isOk(parser.load(configPath))) return undefined;
    } catch {
      return undefined; // unreadable
    }

    const file = parser.getConfigGroup(this.options.commandName).get("file");
    return file ? resolve(directory, file) : undefined;
  }
}
