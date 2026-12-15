import { expect, test } from 'vitest';
import { formatDurations } from '../video-duration-rates';

const seconds = (count: string) => `${count} seconds`;

test('regression: consecutive video durations read as one range instead of a list of every second', () => {
  const durations = Array.from({ length: 27 }, (_, index) => index + 4);
  expect(formatDurations(durations, 'en', seconds)).toBe('4–30 seconds');
});

test('durations with gaps keep every published value', () => {
  expect(formatDurations([5, 10, 15], 'en', seconds)).toBe('5 seconds, 10 seconds, 15 seconds');
});

test('two consecutive durations stay as separate values', () => {
  expect(formatDurations([4, 5], 'en', seconds)).toBe('4 seconds, 5 seconds');
});

test('ranges follow the active number locale', () => {
  expect(formatDurations([8, 9, 10], 'ar-EG', seconds)).toBe('٨–١٠ seconds');
});
