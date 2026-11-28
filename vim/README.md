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

  - price files
    - \*.price.ledg
  - journal files
    - \*.edit.ledg
    - \*.\\d{4}.ledg
  - config files
    - \*.config.ledg
  - budget files
    - \*.budgets.ledg

And provides features:

  - syntax highlighting
  - syntax-based folding
  - error highlight
    - JSON linting in config files
    - incorrect whitespace in journal files
  - snippets
    - in journal files:
      - press i, o, O and hit space
      - press 20 and hit space
    - in price files:
      - press P and hit space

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

The book is found the same way the CLI finds it: ledg runs in the directory
of the nearest `.ledg2rc` above the file.

Options:

  - `g:ledg_executable`: ledg command (default: first of `ledg`, `ledg2`)
  - `g:ledg_book` / `b:ledg_book`: root journal file, overriding `.ledg2rc`
  - `g:ledg_complete_on_tab`: set to `0` to not open the menu on `<Tab>`
  - `g:ledg_autocomplete`: set to `1` to show the menu while typing
    (Vim 9.1+ `'autocomplete'`)
  - `g:ledg_complete`: set to `'none'` when a language server provides
    completion instead
