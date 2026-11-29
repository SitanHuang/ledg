# vim-ledg

Compatible with and built from ledg v1.0.

### Installation
*require VIM 8.2*

From the ledg project root:

```sh
npm run vim:install                    # copies into ~/.vim (~/vimfiles on Windows)
npm run vim:install -- --nvim          # copies into ~/.config/nvim
npm run vim:install -- --target <dir>  # any runtime directory
```

### Features

This vim plugin includes filetypes for:

  - journal files
    - \*.ledg and \*.ledg2, price files (\*.prices.ledg) included
  - config files
    - \*.config.ledg
  - budget files
    - \*.budgets.ledg2 (see docs/budgets.md), with account completion
    - \*.budgets.ledg (ledg v1)

And provides features:

  - syntax highlighting
  - syntax-based folding
  - error highlight
    - JSON linting in config files
    - incorrect whitespace in journal files
  - snippets
    - in journal files, at the start of a line:
      - press 20 and hit space for today's date
      - press virt, tags or payee and hit space for a metadata line

### Comments

In journal files, `gc{motion}`, `gcc` and visual `gc` toggle `; ` in the first
column. A `;` after the two-space indentation starts metadata rather than a
comment, so these mappings replace those of comment plugins (and the built-in
`gc` of Vim 9.1 and Neovim), which insert it after the indentation. Set
`g:ledg_no_comment_maps` to `1` to keep another plugin's `gc`.

### Account completion

In journal files, account names complete one segment at a time:

  - `<Tab>` from the description into an empty account field opens the
    top-level menu; `<Tab>` still always inserts a literal tab
  - typing `.` inside an account opens the menu for the next segment, so
    `Expenses.Food.` offers the children of `Expenses.Food`
  - `<C-x><C-o>` completes the segment under the cursor at any time

Accounts come from `ledg accounts --names`, run in the background when a
journal is opened and after every save. The last successfully loaded list is
kept, so completion keeps working while the journal does not parse; accounts
opened in the current buffer are offered before it is saved.

The book is found the same way the CLI finds it, by running ledg in the
directory of the nearest `.ledg2rc` above the file.

Options:

  - `g:ledg_executable`: ledg command (default: first of `ledg`, `ledg2`)
  - `g:ledg_book` / `b:ledg_book`: root journal file, overriding `.ledg2rc`
  - `g:ledg_complete_on_tab`: set to `0` to not open the menu on `<Tab>`
  - `g:ledg_autocomplete`: set to `1` to show the menu while typing
    (Vim 9.1+ `'autocomplete'`)
  - `g:ledg_complete`: set to `'none'` when a language server provides
    completion instead

### Language server

`ledg lsp` adds live diagnostics (the book is recompiled as you type), account
globs in completion (`*flight`, `..amz`), hover balances, and go to an
account's `open` directive. With [coc.nvim](https://github.com/neoclide/coc.nvim),
add to `:CocConfig`:

```json
{
  "languageserver": {
    "ledg": {
      "command": "ledg",
      "args": ["lsp"],
      "filetypes": ["ledg"],
      "rootPatterns": [".ledg2rc"]
    }
  }
}
```

With Neovim 0.11+'s built-in client:

```lua
vim.lsp.config('ledg', { cmd = { 'ledg', 'lsp' }, filetypes = { 'ledg' }, root_markers = { '.ledg2rc' } })
vim.lsp.enable('ledg')
```

Then set `let g:ledg_complete = 'none'` so that the plugin's own completion
does not compete with the language server's. `<Tab>` keeps inserting a literal
tab in journal files; accept a suggestion with `<CR>` or `<C-y>`.
