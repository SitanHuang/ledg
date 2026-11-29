/**
 * The subset of Language Server Protocol 3.17 structures used by the ledg
 * language server. Positions use the protocol's default UTF-16 offsets, which
 * coincide with JavaScript string indices.
 */

export type DocumentUri = string;

export interface Position {
  /** 0-based line. */
  line: number;
  /** 0-based UTF-16 offset within the line. */
  character: number;
}

export interface Range {
  start: Position;
  end: Position;
}

export interface Location {
  uri: DocumentUri;
  range: Range;
}

export interface TextEdit {
  range: Range;
  newText: string;
}

export interface TextDocumentIdentifier {
  uri: DocumentUri;
}

export interface TextDocumentItem {
  uri: DocumentUri;
  languageId: string;
  version: number;
  text: string;
}

export interface TextDocumentPositionParams {
  textDocument: TextDocumentIdentifier;
  position: Position;
}

export interface DidOpenTextDocumentParams {
  textDocument: TextDocumentItem;
}

export interface DidChangeTextDocumentParams {
  textDocument: TextDocumentIdentifier & { version: number };
  /** With full document sync, the last change carries the entire text. */
  contentChanges: { text: string }[];
}

export interface DidSaveTextDocumentParams {
  textDocument: TextDocumentIdentifier;
}

export interface DidCloseTextDocumentParams {
  textDocument: TextDocumentIdentifier;
}

export interface DocumentFormattingParams {
  textDocument: TextDocumentIdentifier;
}

export const DiagnosticSeverity = { Error: 1, Warning: 2, Information: 3, Hint: 4 } as const;

export interface Diagnostic {
  range: Range;
  severity: (typeof DiagnosticSeverity)[keyof typeof DiagnosticSeverity];
  source: string;
  message: string;
}

export interface PublishDiagnosticsParams {
  uri: DocumentUri;
  diagnostics: Diagnostic[];
}

export const CompletionItemKind = { Field: 5, Module: 9, Value: 12, Keyword: 14, Folder: 19 } as const;
export const CompletionItemTag = { Deprecated: 1 } as const;

export interface CompletionItem {
  label: string;
  kind?: (typeof CompletionItemKind)[keyof typeof CompletionItemKind];
  tags?: (typeof CompletionItemTag)[keyof typeof CompletionItemTag][];
  detail?: string;
  sortText?: string;
  filterText?: string;
  textEdit?: TextEdit;
}

export interface CompletionList {
  isIncomplete: boolean;
  items: CompletionItem[];
}

export interface MarkupContent {
  kind: "markdown" | "plaintext";
  value: string;
}

export interface Hover {
  contents: MarkupContent;
  range?: Range;
}

export const TextDocumentSyncKind = { None: 0, Full: 1, Incremental: 2 } as const;

export interface InitializeParams {
  rootUri?: DocumentUri | null;
  initializationOptions?: {
    /** Root journal for every document, absolute or relative to rootUri. */
    bookFile?: string;
  };
}

export interface InitializeResult {
  capabilities: {
    textDocumentSync: {
      openClose: boolean;
      change: (typeof TextDocumentSyncKind)[keyof typeof TextDocumentSyncKind];
      save: boolean;
    };
    completionProvider: { triggerCharacters: string[] };
    hoverProvider: boolean;
    definitionProvider: boolean;
    documentFormattingProvider: boolean;
  };
  serverInfo: { name: string, version?: string };
}

export function range(line: number, start: number, end: number): Range {
  return { start: { line, character: start }, end: { line, character: end } };
}
