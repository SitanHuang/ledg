# Reports

Every command reads the journal given by `-F` (or the `file` of your
[configuration](configuration.md)) and prints a report. Most commands have a
short alias, shown in parentheses.

| command | shows |
|---|---|
| `accounts` (`acc`) | the balance of each account |
| `register` (`reg`) | postings, one per line, with a running total |
| `info` (`inf`) | transactions with their postings and metadata |
| `print` | transactions in journal syntax |
| `incomestatement` (`is`) | income and expenses per period |
| `balancesheet` (`bs`) | assets and liabilities per period |
| `balancesheetequity` (`bse`) | assets, liabilities and equity per period |
| `cashflow` (`cf`) | changes in assets per period |
| `query` | custom multi-period reports, optionally plotted |
| `tags` (`tag`) | number of transactions per tag or metadata value |
| `events` (`eve`) | events, and how long ago they were |
| `budget` (`bud`) | [budgets](budgets.md) and trackers |
| `add` | appends a transaction to the journal |
| `git` | runs git in the journal's directory |
| `lsp` | the language server, for [editors](editors.md) |

Run `ledg <command> --help` for all the options of a command. Most commands
share the options below.

- [Filtering](#filtering)
- [Account globs](#account-globs)
- [Dates](#dates)
- [Periods](#periods)
- [Financial statements](#financial-statements)
- [Valuation](#valuation)
- [Output](#output)
- [Commands](#commands)

## Filtering

| option | keeps |
|---|---|
| `-a <glob>`, `--account <glob>` | postings to accounts matching the [glob](#account-globs) |
| `-f <date>`, `--from <date>` | entries on or after the date |
| `-t <date>`, `--to <date>` | entries before the date |
| `-m <key>:<regex>`, `--modifier` | entries whose metadata `key` matches the regex, ignoring case |
| `-m <key>:false` | entries without the metadata `key` |
| `--real` | real postings, leaving out virtual ones |
| `--cleared` | postings that are not pending |
| `--pending` | pending postings |
| `--date2` | uses auxiliary dates instead of primary dates |

`-m` also accepts `description` (or `desc`), which searches transaction and
posting descriptions, and `id`.

```sh
ledg reg -a exp.food -f 2024-01 -t 2024-04
ledg reg -m desc:rent
ledg info -m payee:luigi
```

## Account globs

`-a` takes a short pattern instead of a full account name. A pattern has one
part per level of the name, separated by dots, and each part matches a level
that contains its letters in that order, ignoring case. The pattern must
cover the whole name.

| pattern | matches |
|---|---|
| `exp` | `Expense` itself, but not the accounts below it |
| `exp.food` | `Expense.Food` |
| `inc.sl` | `Income.Salary` |
| `exp.` | accounts one level below `Expense`, such as `Expense.Food` |
| `exp.*` | every account below `Expense`, at any depth |
| `..amz` | three-level accounts whose last level contains `a`, `m`, `z` |
| `*card` | accounts at any depth whose last level contains `c`, `a`, `r`, `d` |
| `{asset,liab}.` | accounts one level below `Asset` or `Liability` |
| `exp.food\|inc.sl` | `Expense.Food` and `Income.Salary` |

`*` matches any characters, including dots, so it spans levels. `{a,b}`
matches either text as written. `|` separates whole patterns, and an account
matching any of them is included; quote such a pattern in the shell, as in
`-a 'exp.food|inc.sl'`. Other characters, such as `+` or `(`,
match themselves. Escape a special character with `\`, as in
`acc\*.cash`.

Two prefixes switch to other kinds of matching:

- `\v` makes the rest a regular expression, as in `\v^(?!Equity)`, which
  matches every account not under `Equity`.
- `!` matches the rest literally, as in `!Equity`, which matches `Equity` only.

## Dates

`--from`, `--to` and other date options accept `2024-01-31` as well as shorter
and relative forms such as `2024-01`, `2024`, `jan 2024`, `today`, `last month`,
`3 days ago` and `2024-01-15 10:00`. `--from` is inclusive and `--to` is
exclusive, so `-f 2024-01 -t 2024-02` is January.

## Periods

`incomestatement`, `balancesheet`, `balancesheetequity`, `cashflow` and
`query` split their range into periods:

| option | period |
|---|---|
| `--daily`, `--weekly`, `--monthly`, `--quarterly`, `--yearly` | a fixed interval |
| `--pd <n>`, `--pm <n>`, `--py <n>` | `n` days, months or years (combinable) |
| `--single-period` | the whole range |
| `--cml`, `--cumulative` | each period includes all earlier ones |
| `--avg`, `--average` | adds the average of the periods |

```sh
ledg is -f 2024 -t 2025 --monthly --avg
```

Without `--from` and `--to`, the financial statements cover the current year up
to the start of next month; the `query` command is a special case that uses
an unbounded date range by default, and so `--from` and `--to` need to be
explicitly provided in order to specify the period interval.

## Financial statements

The financial statements find accounts by name:

| option | default |
|---|---|
| `--asset` | accounts starting with `Asset` |
| `--liability` | accounts starting with `Liability` |
| `--equity` | accounts starting with `Equity` |
| `--income` | accounts starting with `Income` |
| `--expense` | accounts starting with `Expense` |

Each takes an [account glob](#account-globs). For example, if your expenses are
under `Spending`, set `expense = \v^spending` in your
[configuration](configuration.md).

## Valuation

`-c <currency>` converts amounts to one currency using your
[prices](journal.md#prices):

```sh
ledg bs -c USD
```

`--valuation-strategy` (`--vs`) chooses the date of the exchange rates:

- `eop`: the end of each period (also `--eop`);
- `txnDate`: each transaction's date;
- a date, such as `--vs 2024-12-31`.

## Output

| option | effect |
|---|---|
| `--tr`, `--tree` | shows accounts as a tree |
| `--sp`, `--sum-parent` | adds subaccounts into their parents |
| `--dep <n>`, `--max-depth <n>` | shows accounts up to `n` levels deep |
| `--hz`, `--hide-zero` | hides rows that are zero in every period |
| `--sum` | adds a total line |
| `-%`, `--percent` | shows each row as a percentage of its subreport's total |
| `--inv`, `--invert` | flips signs |
| `-s`, `--sort` | sorts rows by `accountId`, `asc` or `desc` |
| `--format` | `ascii` (default), `csv` or `html` |
| `--dp <n>` | decimal places shown; `inf` shows amounts as fractions |
| `--amount-format` | number and currency formats, per currency |

`--amount-format` takes a list of settings, optionally per currency:

```sh
ledg acc --amount-format 'minFractionDigits=0; EUR: currencyCodeLocation="left"'
```

## Commands

### accounts

The sum of each account's postings in the range, which is its balance when
there is no `--from`.

```sh
ledg acc --tree --hz
ledg acc -a exp. -f 2024-01 -t 2024-02
ledg acc --names          # account names only, one per line
```

### register

Each posting with a running total. `--related` shows the other postings of
the same transactions instead; `--skip <date>` hides earlier postings but
keeps them in the running total.

```sh
ledg reg -a assets.checking --skip 2024-06
```

### info and print

`info` shows whole transactions, including their metadata, from the start of
the current month unless `--from` is given. A transaction is shown when any
of its postings matches `-a`.

`print` writes transactions back in journal syntax. `--resolve` writes
calculated amounts as numbers, `--ledger` writes Ledger/hledger syntax, and
`--prices` includes price directives.

```sh
ledg info -f 2024-01 -a exp.food
ledg print --ledger > book.journal
```

### incomestatement, balancesheet, balancesheetequity, cashflow

The standard financial statements, split into [periods](#periods). The income
statement and cash flow show what happened in each period; the balance sheets
show balances at the end of each period.

```sh
ledg is --monthly
ledg bs -f 2020 -t 2025 --yearly -c USD
```

### query

Builds a report from several subreports, one per quoted argument. Each
subreport takes its own `--name`, `-a`, `--cumulative`, `--invert` and
filters (see `ledg query --query-help`); `--plot` draws them in the terminal.

```sh
ledg query -f 2024 -t 2025 --monthly --plot -- \
  "--name Assets -a asset. --cumulative" \
  "--name Spending -a exp."
```

### tags

Counts transactions for each value of the `tags` metadata, or of the field
given by `--field`.

```sh
ledg tags
ledg tags --field payee
```

### events

Lists [events](journal.md#events) and the time since each.

### budget

Reports [budgets](budgets.md). It shows what is used and left on each account
budget and tracker and, while a budget runs, the pace and projection.

```sh
ledg budget
ledg budget summer --simple
ledg budget monthly --at "last month"
```

### add

Appends a transaction to the journal, or to the file given by `--append-to`.
Arguments are the description, then accounts (as globs) each followed by an
amount; the last account may have no amount. Use `desc:<text>` before an
amount to give a posting a description, and `[...]` around a glob for a
virtual posting. ledg shows the transaction and asks before writing it.

The new transaction is validated as if it were the last one in the whole
journal. When `--append-to` is used, balance assertions that come later in the
journal are not rechecked, and so they may fail the next time the journal is
read. With `--resolve`, amounts are rounded to 10 decimal places when written,
and so a non-terminating amount such as `[1 USD] / 3` may cause a
balance assertion to fail once the journal is read again.

```sh
ledg add "Coffee" exp.food "4.50 USD" liab.card
ledg add --date 2024-01-31 "Card payment" liab.card "154.36 USD = 0 USD" assets.checking
```

### git

Runs git in the directory of the journal, so that `ledg git commit -am
"January"` works from anywhere.
