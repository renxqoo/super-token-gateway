'use client';

import { useLocalDateTime } from '../../lib/i18n';
import { Skeleton } from './skeleton';

export function LocalTime({
  timestamp,
  precision = 'second',
}: {
  timestamp: string;
  precision?: 'minute' | 'second';
}) {
  const format = useLocalDateTime();
  const dateOptions = {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  } as const;
  const timeOptions = {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  } as const;
  const date = format(timestamp, dateOptions);
  const time = format(timestamp, {
    ...timeOptions,
    second: precision === 'second' ? '2-digit' : undefined,
  });
  const text = date === null ? null : `${date} ${time}`.replace(/\p{Bidi_Control}/gu, '');
  const full = format(timestamp, {
    ...dateOptions,
    ...timeOptions,
    timeZoneName: 'longOffset',
  });
  return (
    <time
      dateTime={timestamp}
      dir="ltr"
      aria-busy={text === null}
      aria-label={full ?? undefined}
      title={full ?? undefined}
      className="whitespace-nowrap tabular-nums"
    >
      {text ?? <Skeleton className="inline-block h-4 w-28 max-w-full align-middle" />}
    </time>
  );
}
