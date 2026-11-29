import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { DocumentUri } from "./protocol/types.ts";

export interface TextDocument {
  readonly uri: DocumentUri;
  /** Absolute file system path. */
  readonly path: string;
  readonly version: number;
  readonly text: string;
  readonly lines: readonly string[];
}

function isFileUri(uri: DocumentUri): boolean {
  return uri.startsWith("file:");
}

export function uriToPath(uri: DocumentUri): string {
  return resolve(fileURLToPath(uri));
}

export function pathToUri(path: string): DocumentUri {
  return pathToFileURL(path).href;
}

/**
 * The editor's open documents, which take precedence over the files on disk
 * whenever the journal is (re)loaded.
 */
export class TextDocuments {
  private readonly byPath = new Map<string, TextDocument>();

  /** Only files belong to a book; other documents, such as "untitled:", are ignored. */
  open(uri: DocumentUri, version: number, text: string): TextDocument | undefined {
    if (!isFileUri(uri)) return undefined;
    const path = uriToPath(uri);
    const document = { uri, path, version, text, lines: text.split(/\r\n|\r|\n/) };
    this.byPath.set(path, document);
    return document;
  }

  close(uri: DocumentUri): void {
    if (isFileUri(uri)) this.byPath.delete(uriToPath(uri));
  }

  get(uri: DocumentUri): TextDocument | undefined {
    return isFileUri(uri) ? this.byPath.get(uriToPath(uri)) : undefined;
  }

  getByPath(path: string): TextDocument | undefined {
    return this.byPath.get(path);
  }

  all(): IterableIterator<TextDocument> {
    return this.byPath.values();
  }

  /** Lines of a file, from its open document if any, otherwise from disk. */
  readLines(path: string): readonly string[] {
    const document = this.byPath.get(path);
    if (document) return document.lines;

    try {
      return readFileSync(path, "utf8").split(/\r\n|\r|\n/);
    } catch {
      return [];
    }
  }
}
