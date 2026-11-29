# Editors

A posting line is two spaces, a tab, the account, a tab and the amount. Most
editors turn tabs into spaces or the other way around, so use one of the
plugins below; they keep the whitespace exact.

## VS Code

Install the [ledg extension](https://marketplace.visualstudio.com/items?itemName=SitanHuang.ledg)
from the Marketplace. It needs `ledg` on your `PATH` (with Remote - SSH, on the
remote machine), or the `ledg.serverPath` setting.

- <kbd>Tab</kbd> inserts a tab, and <kbd>Enter</kbd> after a transaction or
  posting starts the next posting.
- Errors are shown as you type, at the line that caused them, in any file of
  the journal.
- Account names complete one level at a time after each `.`, or by
  [glob](reports.md#account-globs), such as `*flight`.
- Hover an account for its balance on that date, an amount expression for its
  value, or a [balance assertion](balance-assertions.md) to see whether it
  holds and the balance it is compared with.
- <kbd>Ctrl</kbd>+<kbd>/</kbd> comments lines out at the first column.
- The status bar shows which journal is compiled. Click it to choose another.

See [vscode/README.md](../vscode/README.md) for the settings.

## Vim and Neovim

From a clone of the repository:

```sh
npm run vim:install               # Vim
npm run vim:install -- --nvim     # Neovim
```

The plugin adds highlighting, folding, whitespace handling, account
completion on `.` and <kbd>Tab</kbd>, and `gc`/`gcc` comments at the first
column. With coc.nvim or Neovim's built-in client, it can also use the
language server for errors and hover. See [vim/README.md](../vim/README.md).

## Budget files

Both plugins recognize [budget files](budgets.md) (`*.budgets.ledg2`).
Settings, trackers and accounts are highlighted, and account names are
completed as keys and after `-a`. With the language server, settings, trackers and periods
complete too, and hovering a budget's name, tracker or account shows how it
stands in the current period.

## Other editors

Any editor with Language Server Protocol support can run `ledg lsp` as a
language server for files ending in `.ledg`.

## Which journal is compiled

An editor works on a single file, but errors and balances depend on the whole
journal. For each file, ledg uses the `file` of the nearest `.ledg2rc` that has
one, in the file's directory or above it, and otherwise the `file` of
`~/.ledg2rc`. Put a
`.ledg2rc` at the top of each journal's directory:

```ini
file = /home/me/books/main.ledg
```

In VS Code you can also pick the journal from the status bar; in Vim, set
`g:ledg_book`.
