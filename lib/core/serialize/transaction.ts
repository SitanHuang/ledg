import { Account } from "../accounting/account.ts";
import { Amount, AmountFormatOptions } from "../accounting/amount.ts";
import { Transaction } from "../accounting/transaction.ts";
import { BalanceAssertionOperator } from "../accounting/types.ts";
import { Metadata, MetadataReservedKey } from "../data/ledgObject.ts";
import { RationalFormatOptions } from "../math/rational.ts";
import { LINE_ENDING } from "../parsing/journal/inputStreamJournalReader.ts";
import { timestamp } from "../types.ts";
import { isUtcMidnight, toUTCDateString, toUTCDatetimeString } from "../utils/dateUtils.ts";

export type AmountSerializationOptions = Omit<
  AmountFormatOptions,
  "useGrouping" | "groupSeparator" | "decimalSeparator"
>;

interface _BaseOptions {
  lineDelimiter: LINE_ENDING;
  /** default false */
  newLineAtStart?: boolean;
  /** default true */
  newLineAtEnd?: boolean;
}

export type SerializationOptions =
  | (_BaseOptions & {
    /**
     * When available, use Amount.sourceString (default).
     *
     * If set to false, the resolved values will be printed at 10 dp.
     */
    useSourceText: true;
    ledgerCompatible?: false;

    /** Not allowed when useSourceText = true */
    amountFormat?: never;
  })
  | (_BaseOptions & ({
    ledgerCompatible?: false;
  } | {
    ledgerCompatible: true;
    useSourceText?: false;
  }) & {
    useSourceText?: false;
    amountFormat?: AmountSerializationOptions;
});

const defaultAmountFormat: RationalFormatOptions = {
  minFractionDigits: 0,
  useGrouping: 0,
  groupSeparator: '',
  decimalSeparator: '.',
  displayPrecision: 10,
  showPlus: false,
};

export function serializeTransaction(
  txn: Transaction,
  opts: SerializationOptions,
): string {
  const defaults: Partial<SerializationOptions> = {
    ledgerCompatible: false,
    useSourceText: true,
    newLineAtStart: false,
    newLineAtEnd: true,
  };

  opts = Object.assign(defaults, opts);

  if (opts.ledgerCompatible) {
    opts.useSourceText = false;
  }

  const { ledgerCompatible, useSourceText, lineDelimiter } = opts;

  const builder: string[] = [];

  const LN = lineDelimiter;

  if (opts.newLineAtStart) {
    builder.push(LN);
  }

  let amountFormat: RationalFormatOptions;

  const savedforceSerializable = opts?.amountFormat?.forceSerializable;

  if (opts.amountFormat) {
    amountFormat = opts.amountFormat;
    opts.amountFormat.forceSerializable = true;
  } else {
    amountFormat = defaultAmountFormat;
  }

  // A description such as "12:30 lunch" right after the date would be parsed
  // as a time, and so the date before it is written with its time
  const timeFirst = !ledgerCompatible && txn.metadata.pending !== true && !eventInHeader(txn) &&
    !txn.accountOpened && !txn.accountClosed && !txn.balanceAssertion && startsWithTime(txn.description);
  const hasDate2 = txn.date2 !== txn.date;

  builder.push(timeFirst && !hasDate2 ? toUTCDatetimeString(new Date(txn.date)) : serializeTransactionDate(txn.date));

  if (hasDate2) {
    builder.push('=', timeFirst ? toUTCDatetimeString(new Date(txn.date2)) : serializeTransactionDate(txn.date2));
  }

  if (txn.metadata.pending === true) {
    builder.push(' !');
  }
  if (eventInHeader(txn)) {
    builder.push(' event ', txn.metadata.event!);
  }
  if (txn.accountOpened) {
    builder.push(' open ', sanitizeAccount(txn.accountOpened, opts));
  } else if (txn.accountClosed) {
    builder.push(' close ', sanitizeAccount(txn.accountClosed, opts));
  } else if (txn.balanceAssertion) {
    const { account, virtual, operator, expected } = txn.balanceAssertion;
    const accountText = sanitizeAccount(account, opts);
    builder.push(
      ' assert ', virtual ? `[${accountText}]` : accountText,
      ' ', operator, ' ', serializeAssertedAmount(expected, useSourceText, amountFormat),
    );
  } else if (txn.description.length) {
    builder.push(' ', txn.description);
  }

  builder.push(' #', txn.id, LN);

  serializeModifiers(builder, txn.metadata, opts, undefined, eventInHeader(txn));

  // hledger asserts balances on postings, so an assert directive
  // becomes a zero posting that asserts the balance
  if (ledgerCompatible && txn.balanceAssertion) {
    const { account, virtual, operator, expected } = txn.balanceAssertion;
    const accountText = sanitizeAccount(account, opts);
    const assertedText = serializeAssertedAmount(expected, useSourceText, amountFormat);

    if (hasLedgerEquivalent(operator, expected)) {
      builder.push('  ', accountText, '  0 == ', assertedText, LN);
    } else {
      builder.push('  ; ledg balance assertion: ', virtual ? `[${accountText}]` : accountText,
        ' ', operator, ' ', assertedText, LN);
    }
  }

  for (const posting of txn.postings) {
    let ownDesc = posting.description === txn.description ? '' : posting.description.replaceAll("\t", ' ');
    // A description starting with ";" would be read as metadata after the
    // indent, and so a space is put before it
    if (ownDesc.startsWith(';')) ownDesc = ' ' + ownDesc;
    if (ledgerCompatible) {
      builder.push('  ');
    } else {
      builder.push('  ', ownDesc, '\t');
    }

    const account = sanitizeAccount(posting.account, opts);

    if (posting.metadata.virt === true) {
      builder.push('[', account, ']');
    } else {
      builder.push(account);
    }

    const assertion = posting.balanceAssertion;

    if ((useSourceText && posting.amount.sourceString?.length) || !useSourceText || assertion) {
      builder.push(!ledgerCompatible ? '\t' : ' '.repeat(Math.max(2, 45 - account.length - (posting.metadata.virt ? 2 : 0))));  // 2 is min by hledger
    }

    const amountText = useSourceText && posting.amount.sourceString !== undefined ?
      posting.amount.sourceString :
      (posting.amount.toString(amountFormat) || "0");

    builder.push(amountText);

    const assertionText = assertion && serializeAssertedAmount(assertion, useSourceText, amountFormat);

    const operator = posting.balanceAssertionOperator;
    const ledgerAssertion = ledgerCompatible && assertion && hasLedgerEquivalent(operator, assertion);

    if (assertionText && !ledgerCompatible) {
      builder.push(amountText ? ` ${operator} ` : `${operator} `, assertionText);
    } else if (assertionText && ledgerAssertion) {
      builder.push(' == ', assertionText);
    }

    builder.push(LN);

    if (ledgerCompatible && ownDesc) {
      builder.push('  ; ', posting.description, LN);
    }

    if (assertionText && ledgerCompatible && !ledgerAssertion) {
      builder.push('  ; ledg balance assertion: ', operator, ' ', assertionText, LN);
    }

    const pendingHeader = posting.metadata.pending === true && txn.metadata.pending !== posting.metadata.pending;
    const date1Header = posting.date !== txn.date;
    // The auxiliary date follows the posting's primary date unless the
    // transaction sets its own, and so it is written only when it does not
    const impliedDate2 = date1Header && txn.date2 === txn.date ? posting.date : txn.date2;
    const date2Header = posting.date2 !== impliedDate2;

    if (pendingHeader || date1Header || date2Header) {
      builder.push('  ;');

      if (pendingHeader) builder.push(' !');

      if (date1Header) builder.push(' ', serializeTransactionDate(posting.date));
      else if (date2Header) builder.push(' ');

      if (date2Header) builder.push('=', serializeTransactionDate(posting.date2));

      builder.push(LN);
    }

    serializeModifiers(builder, posting.metadata, opts, txn);
  }

  if (opts.newLineAtEnd) {
    builder.push(LN);
  }

  if (typeof savedforceSerializable === 'boolean' && opts.amountFormat) {
    opts.amountFormat.forceSerializable = savedforceSerializable;
  }

  return builder.join("");
}

/**
 * Whether the assertion can be written as hledger's "==", which counts real
 * and virtual postings and requires that no other commodity is held: true for
 * ledg's "==" with at most one commodity.
 */
function hasLedgerEquivalent(operator: BalanceAssertionOperator, expected: Amount): boolean {
  return operator === "==" && expected.getEntries().length <= 1;
}

function serializeAssertedAmount(amount: Amount, useSourceText: boolean | undefined, amountFormat: RationalFormatOptions) {
  return useSourceText && amount.sourceString !== undefined ?
    amount.sourceString :
    amount.toString(amountFormat) || "0";
}

function sanitizeAccount(acc: Account | string, opts: SerializationOptions) {
  return opts.ledgerCompatible ?
    (acc instanceof Account ? acc.getDelimitedGroups() : Account.splitIdentifier(acc)).map(x => x.replaceAll(":", ".")).join(":") :
    acc instanceof Account ? acc.identifier : acc;
}

function startsWithTime(text: string): boolean {
  const isDigit = (code: number) => code >= 48 && code <= 57;
  return isDigit(text.charCodeAt(0)) &&
    (text.charCodeAt(1) === 58 || (isDigit(text.charCodeAt(1)) && text.charCodeAt(2) === 58));
}

export function serializeTransactionDate(ts: timestamp) {
  const date = new Date(ts);

  return isUtcMidnight(date) ? toUTCDateString(date) : toUTCDatetimeString(date);
}

export function serializeModifiers(
  builder: string[],
  meta: Metadata,
  opts: SerializationOptions,
  parent?: Transaction,
  /** Whether the transaction's event is written in its header. */
  eventInHeaderLine = true,
) {
  const keys = Object.keys(meta);

   for (const key of keys) {
    switch (key as MetadataReservedKey) {
      case "tags":
        break;
      case "event":
        if ((parent && parent.metadata.event !== meta.event) || (!parent && !eventInHeaderLine)) {
          break; // posting has different event, break the switch and serialize
        }

        // otherwise, transaction level event is always skipped (fallthrough)
      case "pending":
        if (parent && parent.metadata.pending && meta.pending === false) {
          break; // need to explicitly serialize "pending: false" to override
        }
        // A transaction's explicit "pending: false" is kept, since filters can tell it apart from an unset status
        if (!parent && meta.pending === false) {
          break;
        }

      // eslint-disable-next-line no-fallthrough
      case "virt":
        // "event" and "pending", which fall through to here, are skipped. A
        // transaction keeps its own "virt", and so does a real posting in a
        // virtual transaction. A virtual posting's "virt" is skipped, since its
        // brackets already show it.
        if (key !== "virt") continue;
        if (!parent || (meta.virt === false && parent.metadata.virt === true)) break;
        continue;
    }

    if (parent && parent.metadata[key] === meta[key]) {
      continue;
    }

    builder.push('  ; ', key, ':', JSON.stringify(meta[key]), opts.lineDelimiter);
  }
}
/**
 * A transaction's event is written in its header only when it is a single
 * word and the transaction is not a directive such as "open".
 */
function eventInHeader(txn: Transaction): boolean {
  const event = txn.metadata.event;
  return typeof event === "string" && event.length > 0 && !event.includes(" ") && !event.includes("\t") &&
    !event.includes("\n") && !event.includes("\r") &&
    !txn.accountOpened && !txn.accountClosed && !txn.balanceAssertion;
}
