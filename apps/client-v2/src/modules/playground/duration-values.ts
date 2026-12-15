import type { PlaygroundField } from '../model-content';
import { settingNumber } from './settings-values';

export function normalizeDurations(values: readonly number[]) {
  return [...new Set(values.filter((value) => Number.isSafeInteger(value) && value > 0))].toSorted(
    (a, b) => a - b,
  );
}

export function durationValues(field: PlaygroundField): number[] {
  const { min, max, step = 1 } = field;
  if (field.options !== undefined)
    return normalizeDurations(
      field.options.flatMap(({ value }) => {
        const seconds = settingNumber(value);
        return seconds === undefined ? [] : [seconds];
      }),
    ).filter(
      (seconds) =>
        (min === undefined || seconds >= min) &&
        (max === undefined || seconds <= max) &&
        (field.step === undefined ||
          (step > 0 && Number.isSafeInteger(step) && (seconds - (min ?? 0)) % step === 0)),
    );
  if (
    field.type !== 'number' ||
    min === undefined ||
    max === undefined ||
    ![min, max, step].every(Number.isSafeInteger) ||
    min <= 0 ||
    max < min ||
    step <= 0
  )
    return [];
  const count = Math.floor((max - min) / step) + 1;
  return count > 1000 ? [] : Array.from({ length: count }, (_, index) => min + index * step);
}
