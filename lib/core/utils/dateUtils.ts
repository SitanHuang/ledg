import sugar from "../../../external/sugar.js";
import { Result, timestamp } from "../types.ts";

export class SmartDateParseError extends Error {
  private readonly __smartDateParseErrorBrand = undefined;
}

export function parseSmartDate(date: string): Result<timestamp> {
  // if (/^[\d]{4}$/.exec(date)) {
  //   date += '-01-01 00:00:00';
  // }

  // const isoResult = Date.parse(date + 'Z');

  // if (!Number.isNaN(isoResult)) {
  //   return isoResult;
  // }

  // ISO dates and times need no Sugar, which is slow to load
  if (/^\d{4}-\d{2}-\d{2}(?:[ T]\d{2}:\d{2}(?::\d{2})?)?$/.test(date)) {
    const iso = parseStrictIsoUtc((date.length === 16 ? date + ":00" : date) + "Z");
    // An impossible date, such as Feb 30, is an error rather than a date in March
    return isNaN(iso) ? new SmartDateParseError(`"${date}" is not a valid date.`) : iso;
  }

  const result = sugar().Date.create(date).getTime();

  if (isNaN(result)) {
    return new SmartDateParseError(`"${date}" cannot be parsed as a smart date.`);
  }

  return relabelLocalDateAsUtc(new Date(result));
}

const pad = (n: number, width = 2) => n.toString().padStart(width, '0');

export function relabelLocalDateAsUtc(date: Date): timestamp {
  const year = date.getFullYear();
  const month = pad(date.getMonth() + 1);
  const day = pad(date.getDate());
  const hours = pad(date.getHours());
  const minutes = pad(date.getMinutes());
  const seconds = pad(date.getSeconds());
  const milliseconds = date.getMilliseconds().toString().padStart(3, '0');

  // We use this bc the year argument in Date.UTC is funky
  const utcIso = `${String(year).padStart(4, "0")}-${month}-${day}T${hours}:${minutes}:${seconds}.${milliseconds}Z`;

  return Date.parse(utcIso);
}

export function isUtcMidnight(ts: timestamp | Date): boolean {
  const date = ts instanceof Date ? ts : new Date(ts);
  return (
    date.getUTCHours() === 0 &&
    date.getUTCMinutes() === 0 &&
    date.getUTCSeconds() === 0 &&
    date.getUTCMilliseconds() === 0
  );
}

export function getUTCTodayMidnight(): timestamp {
  return toUTCMidnight(relabelLocalDateAsUtc(new Date()));
}

export function toUTCMidnight(ts: timestamp | Date): timestamp {
  const time = ts instanceof Date ? ts.getTime() : ts;
  // By arithmetic, since parsing the date text back misreads years below 100
  return time - (((time % DAY_MS) + DAY_MS) % DAY_MS);
}

const DAY_MS = 86_400_000;

export function toUTCDateString(ts: timestamp | Date) {
  const date = ts instanceof Date ? ts : new Date(ts);
  return `${String(date.getUTCFullYear()).padStart(4, "0")}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())}`;
}

export function toUTCTimeString(ts: timestamp | Date) {
  const date = ts instanceof Date ? ts : new Date(ts);
  return `${pad(date.getUTCHours())}:${pad(date.getUTCMinutes())}:${pad(date.getUTCSeconds())}`;
}

export function toUTCDatetimeString(ts: timestamp | Date) {
  const date = ts instanceof Date ? ts : new Date(ts);
  return `${String(date.getUTCFullYear()).padStart(4, "0")}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())} ${pad(date.getUTCHours())}:${pad(date.getUTCMinutes())}:${pad(date.getUTCSeconds())}`;
}

export type DateSquashFlag = "y" | "m" | "w" | "d" | "h";

export type DateSquashFlags = `${DateSquashFlag}${DateSquashFlag | ""}${DateSquashFlag | ""}${DateSquashFlag | ""}`

/**
 * Calculates calendar difference between two dates.
 *
 * @param ts1
 * @param ts2
 */
export function differenceBetweenDates(
  ts1: timestamp | Date,
  ts2: timestamp | Date,
  squash: DateSquashFlags = "ymd",
): Record<DateSquashFlag, number> {
  const d1 = ts1 instanceof Date ? ts1 : new Date(ts1);
  const d2 = ts2 instanceof Date ? ts2 : new Date(ts2);

  ts1 = d1.getTime();
  ts2 = d2.getTime();

  let y = d1.getUTCFullYear() - d2.getUTCFullYear();
  let m = d1.getUTCMonth() - d2.getUTCMonth();
  let d = d1.getUTCDate() - d2.getUTCDate();

  if (d < 0) {
    // borrow one month
    const daysLastMonth = new Date(Date.UTC(d1.getUTCFullYear(), d1.getUTCMonth(), 0)).getUTCDate();

    d += (daysLastMonth < d2.getUTCDate() ? d2.getUTCDate() : daysLastMonth);

    m--;
  }
  if (m < 0) {
    m = 12 + m;
    y--;
  }

  // yd -> take out year, rest in days
  // md -> year to day
  if (!squash.includes('y')) {
    if (squash.includes('m')) { // md
      m += y * 12;
    } else { // d
      d = Math.floor((ts1 - ts2) / (24 * 60 * 60 * 1000));
    }
  } else if (!squash.includes('m')) { // yd
    const _d2 = new Date(d2);
    _d2.setUTCFullYear(_d2.getUTCFullYear() + y);

    d = Math.floor((ts1 - _d2.getTime()) / (24 * 60 * 60 * 1000));
  }

  // take off days to weeks
  let w = 0;
  if (squash.includes("w")) {
    w = Math.floor(d / 7);
    d = d % 7;
  }

  // leftover hours
  let h = 0;
  if (squash.includes("h")) {
    // rebuild a base date by adding back the calendar units we've kept
    const base = new Date(d2.getTime());
    if (squash.includes("y")) base.setUTCFullYear(base.getUTCFullYear() + y);
    if (squash.includes("m")) base.setUTCMonth(base.getUTCMonth() + m);
    if (squash.includes("w")) base.setUTCDate(base.getUTCDate() + w * 7);
    if (squash.includes("d")) base.setUTCDate(base.getUTCDate() + d);

    h = Math.floor((ts1 - base.getTime()) / (60 * 60 * 1000));
  }


  return {
    y, m, w, d, h
  };
}
const DAYS_IN_MONTH = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];

/** The two-digit number at `i`, or -1 if either character is not a digit. */
function twoDigits(text: string, i: number): number {
  const a = text.charCodeAt(i) - 48, b = text.charCodeAt(i + 1) - 48;
  return a < 0 || a > 9 || b < 0 || b > 9 ? -1 : a * 10 + b;
}

/**
 * Date.parse for "YYYY-MM-DD[ HH:MM:SS][Z]" (or "T" before the time) that
 * rejects impossible dates and times, which Date.parse silently rolls over
 * (Feb 30 to Mar 1). Other text goes to Date.parse.
 */
export function parseStrictIsoUtc(text: string): timestamp {
  const length = text.length;
  const zoned = text.charCodeAt(length - 1) === 90; // "Z"
  const bare = zoned ? length - 1 : length;
  if ((bare !== 10 && bare !== 19) || text.charCodeAt(4) !== 45 || text.charCodeAt(7) !== 45) {
    return Date.parse(text);
  }

  const century = twoDigits(text, 0), yy = twoDigits(text, 2);
  const month = twoDigits(text, 5), day = twoDigits(text, 8);
  if (century < 0 || yy < 0 || month < 1 || month > 12 || day < 1) return NaN;

  const year = century * 100 + yy;
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  if (day > DAYS_IN_MONTH[month - 1] + (month === 2 && leap ? 1 : 0)) return NaN;

  let hours = 0, minutes = 0, seconds = 0;
  if (bare === 19) {
    const separator = text.charCodeAt(10);
    if ((separator !== 84 && separator !== 32) || text.charCodeAt(13) !== 58 || text.charCodeAt(16) !== 58) return NaN;
    hours = twoDigits(text, 11); minutes = twoDigits(text, 14); seconds = twoDigits(text, 17);
    if (hours < 0 || hours > 23 || minutes < 0 || minutes > 59 || seconds < 0 || seconds > 59) return NaN;
  }

  const date = new Date(Date.UTC(year, month - 1, day, hours, minutes, seconds));
  // Date.UTC reads years 0 to 99 as 1900 to 1999, whose Feb 29 may not exist
  if (year < 100) date.setUTCFullYear(year, month - 1, day);
  return date.getTime();
}

/**
 * Midnight UTC of the first day of this year, this month or next month, with
 * the year and month taken from the local calendar. It replaces parsing
 * "beginning of this year" and the like with Sugar.
 */
export function beginningOf(period: "this year" | "this month" | "next month"): timestamp {
  const now = new Date();
  const month = period === "this year" ? 0 : now.getMonth() + (period === "next month" ? 1 : 0);
  return Date.UTC(now.getFullYear(), month, 1);
}
