import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { BookResolver } from './bookResolver.ts';

const DIR = resolve('~testout/BookResolver');

describe('BookResolver', () => {
  beforeAll(() => {
    mkdirSync(resolve(DIR, 'withFile/books/2026'), { recursive: true });
    mkdirSync(resolve(DIR, 'withoutFile/books'), { recursive: true });
    mkdirSync(resolve(DIR, 'lspSection/books'), { recursive: true });
    mkdirSync(resolve(DIR, 'none'), { recursive: true });

    writeFileSync(resolve(DIR, 'withFile/.ledg2rc'), 'file = "book.ledg2"\n[add]\npending = true\n');
    writeFileSync(resolve(DIR, 'withFile/books/.ledg2rc'), 'tree = true\n'); // no file: keep searching
    writeFileSync(resolve(DIR, 'withoutFile/.ledg2rc'), 'tree = true\n');
    writeFileSync(resolve(DIR, 'lspSection/.ledg2rc'), '[lsp]\nfile = /abs/main.ledg\n');
  });

  it('uses the file of the nearest .ledg2rc that sets one, relative to it', () => {
    const resolver = new BookResolver({ commandName: 'lsp', ceiling: DIR });
    expect(resolver.resolve(resolve(DIR, 'withFile/books/2026/china.ledg2'))).toBe(resolve(DIR, 'withFile/book.ledg2'));
  });

  it('reads the section of the command', () => {
    const resolver = new BookResolver({ commandName: 'lsp', ceiling: DIR });
    expect(resolver.resolve(resolve(DIR, 'lspSection/books/a.ledg'))).toBe('/abs/main.ledg');
  });

  it('falls back to the configured file, then to the document itself', () => {
    const document = resolve(DIR, 'withoutFile/books/a.ledg');
    expect(new BookResolver({ commandName: 'lsp', ceiling: DIR, fallback: '/home/book.ledg' }).resolve(document)).toBe('/home/book.ledg');
    expect(new BookResolver({ commandName: 'lsp', ceiling: DIR }).resolve(resolve(DIR, 'none/x.ledg'))).toBe(resolve(DIR, 'none/x.ledg'));
  });
});
