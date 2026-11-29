# ledg for Visual Studio Code

Language support for [ledg](https://github.com/SitanHuang/ledg) journals
(`*.ledg`, `*.ledg2`) and budget files (`*.budgets.ledg2`), backed by the
`ledg lsp` language server:

- syntax highlighting
- live diagnostics that recompiles the whole book as you
  type, with errors shown at the line that caused them
- account completion with fuzzy search
- useful statistics on hovering accounts, value expressions and balance assertions
- Go-to Definition for accounts
- budget files: completion of settings, trackers and accounts, and each
  budget's progress on hover
- proper whitespace handling fix: Makes <kbd>Tab</kbd> always insert a tab,
  and <kbd>Enter</kbd> after a transaction or posting line starts the next
  posting at its account field ("&nbsp;&nbsp;⇥"); <kbd>Enter</kbd> on an
  empty posting line automatically ends the sub-transaction indent
- proper line commenting fix (<kbd>Ctrl</kbd>+<kbd>/</kbd>): aka., puts `; ` in the first
  column so that the comment is not parsed as metadata
- status bar will show the inferred journal root file being compiled, its size and compile time

## Requirements

`ledg` with the `lsp` command on the `PATH` of the machine that hosts the
workspace (with Remote - SSH, the remote machine), or set `ledg.serverPath`.

## Journal Root File Detection

This is determined by the `file` attribute of the nearest `.ledg2rc` in a working file's directory or a
parent directory, otherwise the `file` from `~/.ledg2rc`. This can be overwritten by **ledg: Select
Journal File** or by clicking the status bar item to set `ledg.bookFile` for the
workspace.

## Settings

- `ledg.serverPath`: the ledg executable (default `ledg`)
- `ledg.bookFile`: root journal for every file, absolute or relative to the
  workspace folder; empty to detect it from `.ledg2rc`

## Building

From the ledg repository root:

```sh
npm run vscode:package   # builds vscode/ledg.vsix
npm run vscode:install   # also installs it with the `code` command
```

In a Remote - SSH window, run `npm run vscode:install` in the integrated
terminal so that `code` installs the extension on the remote machine.
