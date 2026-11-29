import { mkdirSync, writeFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { ConfigParser } from './configparser.ts';

function load(lines: string[]) {
  mkdirSync('~testout', { recursive: true });
  writeFileSync('~testout/configparser.ledg2rc', lines.join('\n'));
  const parser = new ConfigParser();
  return { parser, result: parser.load('~testout/configparser.ledg2rc') };
}

describe('ConfigParser', () => {
  it('keeps a ";" inside a value and strips comments after whitespace', () => {
    const { parser } = load([
      '; comment',
      '[accounts]',
      'amount-format = minFractionDigits=0; USD: displayPrecision=0',
      'file = book.ledg ; my book',
      'url = "a#b"  # quoted',
    ]);
    expect(Object.fromEntries(parser.walkEntries('accounts'))).toMatchObject({
      'amount-format': 'minFractionDigits=0; USD: displayPrecision=0',
      file: 'book.ledg',
      url: 'a#b',
    });
  });

  it('counts blank lines in error line numbers', () => {
    const { result } = load(['[accounts]', '', 'not a setting']);
    expect((result as Error).message).toMatch(/Line 2/);
  });
});
