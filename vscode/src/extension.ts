import { basename, isAbsolute, resolve } from "node:path";
import * as vscode from "vscode";
import { LanguageClient, LanguageClientOptions, ServerOptions } from "vscode-languageclient/node";
import { CommentMode, commentLines } from "./comment";
import { newlineEdit } from "./newline";

/** Mirrors LedgBookStatus in lib/lsp/server.ts. */
interface BookStatus {
  book: string;
  ok: boolean;
  error?: string;
  transactions: number;
  accounts: number;
  loadMs: number;
}

let client: LanguageClient | undefined;
let statusItem: vscode.StatusBarItem;

export async function activate(context: vscode.ExtensionContext): Promise<void> {
  statusItem = vscode.window.createStatusBarItem("ledg.book", vscode.StatusBarAlignment.Left, 100);
  statusItem.name = "ledg Journal";
  statusItem.command = "ledg.selectBookFile";

  context.subscriptions.push(
    statusItem,
    vscode.commands.registerCommand("ledg.selectBookFile", selectBookFile),
    vscode.commands.registerCommand("ledg.restartServer", restartServer),
    vscode.commands.registerTextEditorCommand("ledg.newline", insertNewline),
    vscode.commands.registerTextEditorCommand("ledg.toggleLineComment", (editor, edit) => comment(editor, edit, "toggle")),
    vscode.commands.registerTextEditorCommand("ledg.addLineComment", (editor, edit) => comment(editor, edit, "add")),
    vscode.commands.registerTextEditorCommand("ledg.removeLineComment", (editor, edit) => comment(editor, edit, "remove")),
    vscode.window.onDidChangeActiveTextEditor(() => void refreshStatus()),
    vscode.workspace.onDidChangeConfiguration((event) => {
      if (event.affectsConfiguration("ledg")) void restartServer();
    }),
  );

  await startServer();
}

export async function deactivate(): Promise<void> {
  await client?.stop();
}

function workspaceFolder(): string | undefined {
  return vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
}

async function startServer(): Promise<void> {
  const config = vscode.workspace.getConfiguration("ledg");
  const command = config.get<string>("serverPath") || "ledg";
  const bookFile = config.get<string>("bookFile");

  // The server resolves .ledg2rc files like the CLI, so run it where the
  // workspace is, as if the user ran `ledg` there.
  const serverOptions: ServerOptions = { command, args: ["lsp"], options: { cwd: workspaceFolder() } };
  const clientOptions: LanguageClientOptions = {
    documentSelector: [{ scheme: "file", language: "ledg" }, { scheme: "file", language: "ledg-budget" }],
    initializationOptions: bookFile ? { bookFile } : {},
  };

  client = new LanguageClient("ledg", "ledg", serverOptions, clientOptions);

  try {
    await client.start();
  } catch (error) {
    client = undefined;
    statusItem.hide();
    void vscode.window.showErrorMessage(
      `ledg: could not start the language server ("${command} lsp"). ` +
      `Check the ledg.serverPath setting. ${(error as Error)?.message ?? ""}`,
    );
    return;
  }

  client.onNotification("ledg/status", () => void refreshStatus());
  await refreshStatus();
}

async function restartServer(): Promise<void> {
  const previous = client;
  client = undefined;
  await previous?.stop();
  await startServer();
}

/** Shows the book of the active ledg document in the status bar. */
async function refreshStatus(): Promise<void> {
  const document = vscode.window.activeTextEditor?.document;
  if (!client || (document?.languageId !== "ledg" && document?.languageId !== "ledg-budget")) {
    statusItem.hide();
    return;
  }

  const status = await client
    .sendRequest<BookStatus | null>("ledg/status", { textDocument: { uri: document.uri.toString() } })
    .catch(() => null);

  if (!status) {
    statusItem.text = "$(book) ledg";
    statusItem.tooltip = "Loading journal…";
    statusItem.backgroundColor = undefined;
    statusItem.show();
    return;
  }

  const counts = `${status.transactions.toLocaleString()} txns · ${status.accounts.toLocaleString()} accts`;
  statusItem.text = `$(${status.ok ? "book" : "error"}) ${basename(status.book)} · ${counts} · ${status.loadMs} ms`;
  statusItem.backgroundColor = status.ok ? undefined : new vscode.ThemeColor("statusBarItem.errorBackground");

  const tooltip = new vscode.MarkdownString();
  tooltip.appendMarkdown(`**${status.book}**\n\n`);
  tooltip.appendText(status.ok ? `Compiled in ${status.loadMs} ms.` : `Error: ${status.error ?? "see Problems"}`);
  tooltip.appendMarkdown(`\n\n${counts} (last successful compile)\n\nClick to choose another journal file.`);
  statusItem.tooltip = tooltip;

  statusItem.show();
}

/** Enter in ledg documents; see newline.ts for why it is not onEnterRules. */
function insertNewline(editor: vscode.TextEditor, edit: vscode.TextEditorEdit): void {
  for (const selection of editor.selections) {
    const line = editor.document.lineAt(selection.start.line);
    const before = line.text.substring(0, selection.start.character);
    const after = selection.isSingleLine ? line.text.substring(selection.end.character) : "";

    const { replaceBefore, insert } = newlineEdit(before, after);
    const start = replaceBefore === undefined ? selection.start : line.range.start;
    edit.replace(new vscode.Range(start, selection.end), (replaceBefore ?? "") + insert);
  }
}

/** Line comments in ledg documents; see comment.ts. */
function comment(editor: vscode.TextEditor, edit: vscode.TextEditorEdit, mode: CommentMode): void {
  const lineNumbers = new Set<number>();
  for (const selection of editor.selections) {
    // A selection that ends at the start of a line does not include that line
    const last = selection.end.line > selection.start.line && selection.end.character === 0 ?
      selection.end.line - 1 : selection.end.line;
    for (let line = selection.start.line; line <= last; line++) lineNumbers.add(line);
  }

  const lines = [...lineNumbers].sort((a, b) => a - b).map(line => editor.document.lineAt(line));
  const commented = commentLines(lines.map(line => line.text), mode);

  lines.forEach((line, i) => {
    if (commented[i] !== line.text) edit.replace(line.range, commented[i]);
  });
}

interface BookPick extends vscode.QuickPickItem {
  bookFile: string;
}

async function selectBookFile(): Promise<void> {
  const config = vscode.workspace.getConfiguration("ledg");
  const current = config.get<string>("bookFile") ?? "";
  const folder = workspaceFolder();
  const absolute = (file: string) => !file || isAbsolute(file) || !folder ? file : resolve(folder, file);

  const files = await vscode.workspace.findFiles("**/*.{ledg,ledg2}", "**/node_modules/**", 2000);
  const picks: BookPick[] = [
    {
      label: "$(search) Detect from .ledg2rc",
      description: current ? undefined : "current",
      detail: "Each file uses the `file` of the nearest .ledg2rc above it.",
      bookFile: "",
    },
    ...files
      .map(uri => uri.fsPath)
      .sort()
      .map(path => ({
        label: vscode.workspace.asRelativePath(path),
        description: absolute(current) === path ? "current" : undefined,
        bookFile: path,
      })),
  ];

  const picked = await vscode.window.showQuickPick(picks, {
    title: "ledg: Journal File",
    placeHolder: "Root journal file (book) to compile",
    matchOnDetail: true,
  });
  if (!picked) return;

  // Changing the setting restarts the server (see onDidChangeConfiguration).
  await config.update(
    "bookFile",
    picked.bookFile,
    folder ? vscode.ConfigurationTarget.Workspace : vscode.ConfigurationTarget.Global,
  );
}
