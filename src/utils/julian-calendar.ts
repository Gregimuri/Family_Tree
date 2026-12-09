import type { DateValue } from '../types';

function gregorianToJdn(day: number, month: number, year: number): number {
  const a = Math.floor((14 - month) / 12);
  const y = year + 4800 - a;
  const m = month + 12 * a - 3;
  return (
    day +
    Math.floor((153 * m + 2) / 5) +
    365 * y +
    Math.floor(y / 4) -
    Math.floor(y / 100) +
    Math.floor(y / 400) -
    32045
  );
}

function julianToJdn(day: number, month: number, year: number): number {
  const a = Math.floor((14 - month) / 12);
  const y = year + 4800 - a;
  const m = month + 12 * a - 3;
  return day + Math.floor((153 * m + 2) / 5) + 365 * y + Math.floor(y / 4) - 32083;
}

function jdnToJulian(jdn: number): { day: number; month: number; year: number } {
  const f = jdn + 1401;
  const e = 4 * f + 3;
  const g = Math.floor((e % 1461) / 4);
  const h = 5 * g + 2;
  const day = Math.floor((h % 153) / 5) + 1;
  const month = ((Math.floor(h / 153) + 2) % 12) + 1;
  const year = Math.floor(e / 1461) - 4716 + Math.floor((14 - month) / 12);
  return { day, month, year };
}

function jdnToGregorian(jdn: number): { day: number; month: number; year: number } {
  const century = Math.floor((4 * jdn + 274277) / 146097);
  const f = jdn + 1401 + Math.floor((century * 3) / 4) - 38;
  const e = 4 * f + 3;
  const g = Math.floor((e % 1461) / 4);
  const h = 5 * g + 2;
  const day = Math.floor((h % 153) / 5) + 1;
  const month = ((Math.floor(h / 153) + 2) % 12) + 1;
  const year = Math.floor(e / 1461) - 4716 + Math.floor((14 - month) / 12);
  return { day, month, year };
}

/** Gregorian calendar date → Julian calendar date. */
export function gregorianToJulian(day: number, month: number, year: number): { day: number; month: number; year: number } {
  return jdnToJulian(gregorianToJdn(day, month, year));
}

/** Julian calendar date → Gregorian calendar date. */
export function julianToGregorian(day: number, month: number, year: number): { day: number; month: number; year: number } {
  return jdnToGregorian(julianToJdn(day, month, year));
}

export function convertDateCalendar(date: DateValue, toJulian: boolean): DateValue {
  if (toJulian === !!date.julian) return date;
  if (date.text?.trim()) {
    return { ...date, julian: toJulian };
  }
  const { day, month, year } = date;
  if (!year) return { ...date, julian: toJulian };
  if (day && month) {
    const converted = toJulian
      ? gregorianToJulian(day, month, year)
      : julianToGregorian(day, month, year);
    return { day: converted.day, month: converted.month, year: converted.year, julian: toJulian };
  }
  return { year, month, day, julian: toJulian };
}

/** Old-style flag only — date parts stay as entered by the user. */
export function setDateJulianFlag(date: DateValue | undefined, julian: boolean): DateValue | undefined {
  if (!date) return julian ? { julian: true } : undefined;

  if (date.text?.trim()) {
    return { text: date.text.trim(), julian: julian || undefined };
  }

  const next: DateValue = { ...date };
  if (julian) next.julian = true;
  else delete next.julian;

  if (!next.year && !next.month && !next.day) {
    return next.julian ? next : undefined;
  }
  return next;
}
