import { describe, it, expect } from 'vitest';
import { parseSmartDate, parseStrictIsoUtc, relabelLocalDateAsUtc, toUTCDateString } from './dateUtils.ts';

describe('relabelLocalDateAsUtc', () => {
  it('swaps only the timezone not the datetime', () => {
    expect(relabelLocalDateAsUtc(new Date('2024-02-28 12:02:30.129')))
      .toEqual(Date.parse('2024-02-28 12:02:30.129 UTC'));
  });
});
describe('parseStrictIsoUtc', () => {
  it('keeps Feb 29 of year 0, a leap year', () => {
    expect(toUTCDateString(parseStrictIsoUtc('0000-02-29Z'))).toBe('0000-02-29');
    expect(toUTCDateString(parseStrictIsoUtc('0080-03-01Z'))).toBe('0080-03-01');
  });
});

describe('parseSmartDate', () => {
  it('reads an ISO time with or without seconds the same way', () => {
    expect(parseSmartDate('2024-03-10 02:30')).toBe(parseSmartDate('2024-03-10 02:30:00'));
    expect(parseSmartDate('2024-03-10 02:30')).toBe(Date.parse('2024-03-10T02:30:00Z'));
  });
});
