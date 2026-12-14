import { fireEvent, render, screen } from '@testing-library/react';
import { test, expect, vi } from 'vitest';
import { ConsoleTestProvider } from '../../../i18n/testing/console-provider';
import { ReconciliationDateControls } from '../reconciliation-date-controls';

test.each([
  ['2026-11-21T00:00:00', '2026-11-22T00:00:00', '2026-11-21'],
  ['2026-10-01T00:00:00', '2026-11-01T00:00:00', '2026-10-31'],
  ['2026-11-14T14:03:54', '2026-11-21T14:03:54', '2026-11-21'],
])('applying untouched custom dates keeps %s through %s without adding a day', (from, to, last) => {
  const range = { from: new Date(from).toISOString(), to: new Date(to).toISOString() };
  const apply = vi.fn();
  render(
    <ConsoleTestProvider>
      <ReconciliationDateControls
        preset="custom"
        range={range}
        onPresetChange={vi.fn()}
        onRangeChange={apply}
      />
    </ConsoleTestProvider>,
  );
  expect(screen.getByLabelText('End date')).toHaveValue(last);
  fireEvent.click(screen.getByRole('button', { name: /Apply filters · Custom range/i }));
  expect(apply).toHaveBeenCalledWith(range);
});
