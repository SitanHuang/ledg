import { Account } from "../../accounting/account.ts";

/**
 * AccountGlob matches account names loosely, ignoring case. A pattern has one
 * part per level of the name, separated by dots, and each part matches a level
 * that contains its letters in that order. The pattern must match the whole
 * name.
 *   ex: exp      =~ Expense
 *       exp.food =~ Expense.Food
 *       inc.sl   =~ Income.Salary
 *       exp.     =~ Expense.Food, but not Expense.Food.Dining
 *       exp.*    =~ Expense.Food, Expense.Food.Dining
 *       ..cash   =~ Asset.Current.Cash
 *       *cash    =~ any account whose last level contains c, a, s, h
 *
 *   * matches any characters, including "." (any number of levels)
 *   {a,b,c} matches one of the literal texts, no nesting
 *   \ escapes the next character, which must then follow the
 *     previous one directly
 *       ex: acc\*.cash =~ Acc*.Cash
 *
 *   regex mode
 *     "\v" at the start of a pattern makes the rest a regular expression,
 *     matched as typed. Example, every account not under Equity:
 *       \v^(?!Equity)
 *
 *   literal mode
 *     "!" at the start of a pattern matches the rest exactly as typed.
 *     Example, the account Equity only:
 *       !Equity
 *
 * ## Benchmarks relative to ledg1 using real life account set:
 *
 *  +-------------+-------------------+---------------------+
 *  | Pattern     | fzy_compile/match | glob_compile/match  |
 *  +-------------+-------------------+---------------------+
 *  | *gro.pcare  | 1.822 s           | 180.516 ms          |
 *  | *boa.chk    | 1.920 s           | 178.734 ms          |
 *  | ..amz       | 71.882 ms         | 42.617 ms           |
 *  | et.prnt     | 52.747 ms         | 37.713 ms           |
 *  | *plat       | 1.893 s           | 195.597 ms          |
 *  | inc.sal     | 34.575 ms         | 28.504 ms           |
 *  +-------------+-------------------+---------------------+
 */
export class AccountGlob {

  protected readonly compiledPattern: RegExp;

  constructor(
    public readonly pattern: string
  ) {
    if (pattern.startsWith('\\v')) {
      this.compiledPattern = new RegExp(pattern.substring(2), 'i');
      return;
    }

    const reEsc = /[-/\\^$+?.()|[\]{}*]/g;
    const quot = (s: string) => s.replace(reEsc, '\\$&');

    if (pattern.startsWith('!')) {
      this.compiledPattern = new RegExp('^' + quot(pattern.substring(1)) + '$');
      return;
    }

    let i = 0, esc = false, rx = '^';

    while (i < this.pattern.length) {
      const c = this.pattern[i++];

      // literal backslash
      if (esc) {
        rx += quot(c);
        esc = false;
        continue;
      }
      if (c === '\\') { esc = true; continue; }

      switch (c) {
        case '*':
          rx += '.*'; // "*" -> cross dot
          break;

        case '{': // {a,b,c}
          {
            let alt = '';
            while (i < this.pattern.length && this.pattern[i] !== '}') alt += this.pattern[i++];
            i++; // skip the '}'
            rx += '(?:' + alt.split(',').map(quot).join('|') + ')';
            break;
          }

        case Account.DELIMITER: rx += '[^' + Account.DELIMITER + ']*?\\' + Account.DELIMITER; break; // literal dot

        // Alternatives, each matched against the whole account
        case '|': rx += '[^' + Account.DELIMITER + ']*?$|^'; break;

        default: rx += '[^' + Account.DELIMITER + ']*?' + quot(c); // literal
      }
    }
    rx += '[^' + Account.DELIMITER + ']*?$';
    this.compiledPattern = new RegExp(rx, 'i');
  }

  execute(account: Account): boolean {
    return this.compiledPattern.test(account.identifier);
  }
}

export class CompoundAccountGlob extends AccountGlob {

  constructor(
    protected readonly globs: AccountGlob[]
  ) {
    super(globs[0].pattern);
  }

  appendPattern(...patterns: string[]) {
    this.globs.push(...patterns.map(pattern => new AccountGlob(pattern)));
  }

  override execute(account: Account): boolean {
    const globs = this.globs;
    for (let i = 0;i < globs.length;i++) {
      if (!globs[i].execute(account)) {
        return false;
      }
    }
    return true;
  }
}