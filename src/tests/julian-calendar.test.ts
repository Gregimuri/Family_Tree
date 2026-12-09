import { describe, it, expect } from 'vitest';
import { ageBetweenDates, dateToText } from '../models/person-utils';
import { gregorianToJulian, julianToGregorian, setDateJulianFlag } from '../utils/julian-calendar';

describe('julian conversion', () => {
  it('converts historical dates and round-trips', () => {
    const samples = [
      { g: [14, 2, 1918], j: [1, 2, 1918] },
      { g: [1, 3, 1900], j: [17, 2, 1900] },
      { g: [1, 3, 1800], j: [18, 2, 1800] },
      { g: [15, 10, 1582], j: [5, 10, 1582] },
    ] as const;
    for (const sample of samples) {
      expect(gregorianToJulian(sample.g[0], sample.g[1], sample.g[2])).toEqual({
        day: sample.j[0],
        month: sample.j[1],
        year: sample.j[2],
      });
      expect(julianToGregorian(sample.j[0], sample.j[1], sample.j[2])).toEqual({
        day: sample.g[0],
        month: sample.g[1],
        year: sample.g[2],
      });
    }
  });

  it('does not treat a julian birthday as already passed on the gregorian new year', () => {
    const age = ageBetweenDates(
      { year: 1900, month: 12, day: 25, julian: true },
      { year: 1901, month: 1, day: 1 },
    );
    expect(age).toBeNull();
  });
});

describe('julian date flag', () => {
  it('toggles old-style flag without changing date parts', () => {
    const original = { year: 1897, month: 7, day: 1 };

    const withFlag = setDateJulianFlag(original, true)!;
    expect(withFlag).toEqual({ year: 1897, month: 7, day: 1, julian: true });
    expect(dateToText(withFlag)).toBe('01.07.1897\u00a0ст.');

    const withoutFlag = setDateJulianFlag(withFlag, false)!;
    expect(withoutFlag).toEqual({ year: 1897, month: 7, day: 1 });
    expect(dateToText(withoutFlag)).toBe('01.07.1897');

    const again = setDateJulianFlag(withoutFlag, true)!;
    expect(again).toEqual({ year: 1897, month: 7, day: 1, julian: true });
  });

  it('preserves text dates and only adds suffix on display', () => {
    const textDate = { text: 'ок. 1875' };
    const flagged = setDateJulianFlag(textDate, true)!;
    expect(flagged).toEqual({ text: 'ок. 1875', julian: true });
    expect(dateToText(flagged)).toBe('ок. 1875\u00a0ст.');
    expect(setDateJulianFlag(flagged, false)).toEqual({ text: 'ок. 1875' });
  });
});
