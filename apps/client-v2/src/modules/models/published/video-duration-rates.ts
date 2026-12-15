export function formatDurations(
  durations: readonly number[],
  formattingLocale: string,
  seconds: (count: string) => string,
) {
  const format = new Intl.NumberFormat(formattingLocale);
  const [first] = durations;
  const last = durations.at(-1);
  const contiguous =
    first !== undefined &&
    last !== undefined &&
    durations.length >= 3 &&
    durations.every((duration, index) => duration === first + index);
  if (contiguous) return seconds(format.formatRange(first, last));
  return new Intl.ListFormat(formattingLocale, { type: 'unit' }).format(
    durations.map((duration) => seconds(format.format(duration))),
  );
}
