# Configuration

Options you always use can go in a `.ledg2rc` file, so that `ledg is` means
`ledg -F /home/me/books/main.ledg is --tree --hide-zero`.

```ini
# ~/.ledg2rc
file = /home/me/books/main.ledg
tree = true
hide-zero = true
pipe-console-long = "less -X -r -S +G -~ -F -"

[cashflow]
tree = false

[add]
append-to = inbox.ledg
```

- Keys are long option names, without the `--`.
- Values are plain text, or JSON in double quotes.
- A `[command]` section applies only to that command, using its full name
  (`incomestatement` rather than `is`).
- Comments start with `#`, `//` or `;`.

## Where ledg looks

ledg reads these files in order, later ones overriding earlier ones:

1. `~/.ledg2rc`
2. `.ledg2rc` in the current directory
3. `.ledg2rc` in the directory of the journal

`-F` on the command line overrides `file` in any of them. Give `file` as an
absolute path; `~` is not expanded. `--no-config` skips all configuration
files.

Editors use the `file` of the nearest `.ledg2rc` that has one, in the edited
file's directory or above it, and otherwise the `file` of `~/.ledg2rc`. A
`.ledg2rc` at the top of a journal's directory tells them which journal to
compile. See [Editors](editors.md#which-journal-is-compiled).

## Common settings

| key | effect |
|---|---|
| `file` | the journal to read |
| `default-currency` | currency of amounts without one (default `$`) |
| `show-default-currency` | shows the default currency's code |
| `amount-format`, `display-precision` | how numbers are shown; see [Reports](reports.md#output) |
| `date-format`, `datetime-format`, `locale` | how dates are shown; see `ledg --help` |
| `light-theme` | colors for terminals with a light background |
| `pipe-console-long` | a pager for output taller than the terminal |
| `pipe-console-short` | a command for output shorter than the terminal |
| `asset`, `liability`, `equity`, `income`, `expense` | account patterns of the [financial statements](reports.md#financial-statements) |
