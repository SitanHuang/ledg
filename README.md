# ledg2

[![VS Code extension](https://vsmarketplacebadges.dev/version/SitanHuang.ledg.svg)](https://marketplace.visualstudio.com/items?itemName=SitanHuang.ledg)
[![VS Code installs](https://vsmarketplacebadges.dev/installs-short/SitanHuang.ledg.svg)](https://marketplace.visualstudio.com/items?itemName=SitanHuang.ledg)

ledg is a double-entry accounting program that follows [Plain Text Accounting](https://plaintextaccounting.org/) principles. You wholly own your
financial records in text files, and ledg's job is to validate them and produce financial reports.

**[Manual](docs/README.md)**: [getting started](docs/getting-started.md) ·
[journal format](docs/journal.md) · [balance assertions](docs/balance-assertions.md) ·
[budgets](docs/budgets.md) ·
[reports](docs/reports.md) · [configuration](docs/configuration.md) ·
[editors](docs/editors.md)

ledg2 is a rewrite of [ledg v1](https://github.com/SitanHuang/ledg/tree/ledg1).
Most commands are compatible with v1, and v1 journal syntax is a subset of
v2's. See the [breaking changes from v1 to v2](https://github.com/SitanHuang/ledg/releases/tag/v2.0.0-alpha).

- [Features](#features)
- [Install](#install)
- [Journal syntax](#journal-syntax)
- [Roadmap](#roadmap)
- [Screenshots](#screenshots)

## Features

- **Multiple currencies**, with timestamped prices and valuation.
- **Fractional arithmetics.** Amounts are stored as fractions without loss of precision.
- **Value expressions** in amounts, such as
  `[1 EUR] + round([1 USD] * 1.075, 2)`.
- **Chronological processing.** Transactions are processed by date rather than by parse order for working with multi-file journals.
- **[Balance assertions](docs/balance-assertions.md)**, on postings
  (`-10 USD = 500 USD`) and as `assert` directives.
- **Powerful built-in [budgeting](docs/budgets.md)** with per-account budgets, goal and limit trackers on any query, and projections. See the [screenshot](#budgets).
- **Powerful built-in reports** such as income statements, balance sheets, in-terminal plotting, and more. See [Screenshots](#screenshots).
- **Editor support**, with plugins for Vim and VS Code.
- **Account life cycle management**
- **Primary and auxiliary dates** for flexible cash/accrual-based accounting
- **Performance.** [Three times faster](benchmarks/benchmark.md) than
  hledger on journals of 50,000 transactions.
- **Test-driven development.** v2 was written test-first; see an
  [example integration test](lib/core/integration_tests/queryEngineExecutor.integration.test.ts).

## Install

Download the `ledg2` Linux binary from the
[releases](https://github.com/SitanHuang/ledg/releases), make it executable,
and put it on your `PATH` as `ledg`, the name used below. Or build from source
with Node.js:

1. Clone the repository.
2. `npm install`
3. `npm run esbuild`, which writes `bin/ledg2.cjs` with a node shebang.
4. Rename `bin/ledg2.cjs` to `ledg` and move it to your `PATH`. On Windows,
   run `node bin/ledg2.cjs`, or
   [build a single executable](https://nodejs.org/api/single-executable-applications.html).

Then set up your editor:

- **Vim**: `npm run vim:install`, or copy the `vim` directory into your Vim
  runtime. See [vim/README.md](vim/README.md), which also covers the language
  server with coc.nvim and Neovim.
- **VS Code**: install the [ledg extension](https://marketplace.visualstudio.com/items?itemName=SitanHuang.ledg).
  It runs `ledg lsp`, so `ledg` must be on your `PATH` (or set
  `ledg.serverPath`).
- **Other editors** with Language Server Protocol support can run `ledg lsp`.
- **fish**: copy `autocomplete/ledg.autocomplete.fish` to
  `~/.config/fish/completions`.

`ledg --help` and `ledg <command> --help` list the options.
[Getting started](docs/getting-started.md) goes through a first journal.

## Journal syntax

```
YYYY-MM-DD [!] Description [#UUID]
(2 spaces);TransactionProperty: (JSON)
(2 spaces)Posting description(TAB)Account.Sub1.Sub2(TAB)Amount
(2 spaces);PostingProperty: (JSON)
(2 spaces)(TAB)Account.Sub1.Sub2
```

`!` marks a pending transaction. The `#UUID` is an id assigned by ledg. The
mix of spaces and tabs comes from v1, which assumed that journals were only
written by ledg commands. The Vim plugin and the VS Code extension insert the
whitespace for you, and so does the `add` command:

![add command](assets/add.png)

More examples (the [journal format](docs/journal.md) describes each):

```
2025-01-01 open Equity.OpeningBalance

; ^ the "open" keyword makes this transaction an opening directive, which is subject
;   to account status and balance assertion checks at runtime

P 0000-01-01 USD 0.9 EUR
P 0000-01-01 13:01:02 USD 0.999 EUR
; ^ price directives

2023-01-01 event bday My Dog's Birthday
; ^ event directives with type "bday" and description "My Dog's Birthday"

2040-01-01 00:00:00 open Asset.Checking.BoA #zea7jjfG
  ;tag:"TAG_IS_A_SPECIAL_METADATA"
  ;jsonMetadataName: {"desc": "any JSON data works as metadata value"}
  	Equity.OpeningBalance
  	Asset.Checking.BoA	-1 * [1 USD] / 3
  ; desc: "^ postings can have their own metadata that overrides that of the transaction"
  ; desc2: " (postings inherit metadata from transaction by default)"

2040-01-01 ! Use exclamation mark for pending/uncleared transactions
; this transaction has no postings

2040-01-01=2040-01-05 Auxiliary date example
  	[Equity.OpeningBalance]	0
  ; ! =2040-01-05 00:01:32
;   ^ postings can override dates & pending status too
;   use brackets to indicate virtual postings (sets virt:true to the posting)

2040-01-01 00:00:01 close Asset.Checking.BoA
  	Asset.Checking.BoA	1 * [1 USD] / 3
  	Equity.OpeningBalance

2040-01-02 open Asset.Checking.Chase
2040-01-02 open Income.Salary

2040-01-02 Paycheck
  	Asset.Checking.Chase	2400 USD = 2400 USD
  	Income.Salary
; ^ a balance assertion: the account's balance after this posting

2040-01-31 assert Asset.Checking.Chase = 2400 USD
; ^ the same as a directive; see docs/balance-assertions.md

; we can also include other ledg files:
include years/**/*.ledg
include ./prices/**/*.ledg

```

## Roadmap

- [ ] re-implement the v1 batch editing commands, with scoped edits per the v2 spec
- [ ] recurring transaction generators
- [x] budgets and trackers
- [x] explicit balance assertions
- [ ] more value expression functions; only `floor`, `round` and `ceil` exist so far
  - `evaluate`, to convert an amount into another currency
  - `runningBalance`, the running balance of the transaction at parse time

## Screenshots

*The numbers in these reports and plots were made up for testing.*

### Budgets

![budget command](assets/budget.png)

### Reports

![plotting & query engine](assets/burn.png)
![incomestatement reports](assets/is.png)
![add command](assets/add.png)
![info command](assets/inf.png)
![register reports](assets/reg.png)
![cashflow reports](assets/cf.png)
