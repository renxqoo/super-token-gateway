import { fireEvent, render, screen } from '@testing-library/react';
import { expect, test, vi } from 'vitest';
import userEvent from '@testing-library/user-event';
import { CoreCreateKeyDialog } from '../core-create-key-dialog';
import { actions, Scope } from '../testing/core-keys-fixture';

test('budget input no longer accepts letters, signs, exponent notation or excess decimal places', () => {
  render(
    <Scope>
      <CoreCreateKeyDialog actions={actions()} onClose={vi.fn()} onCreated={vi.fn()} />
    </Scope>,
  );
  const budget = screen.getByLabelText('Total budget (CREDITS)');
  for (const invalid of ['123中文', '12abc', '-12', '+12', '1e3', '1.2.3', '100.12345']) {
    fireEvent.change(budget, { target: { value: invalid } });
    expect(budget).toHaveValue('100');
  }
  fireEvent.change(budget, { target: { value: '' } });
  expect(budget).toHaveValue('');
  fireEvent.change(budget, { target: { value: '0.0001' } });
  expect(budget).toHaveValue('0.0001');
});

test('pasting invalid budget text preserves the previous amount and a valid replacement clears its error', async () => {
  const user = userEvent.setup();
  render(
    <Scope>
      <CoreCreateKeyDialog actions={actions()} onClose={vi.fn()} onCreated={vi.fn()} />
    </Scope>,
  );
  const budget = screen.getByLabelText('Total budget (CREDITS)');
  await user.click(budget);
  await user.paste('bad amount');
  expect(budget).toHaveValue('100');
  expect(budget).toHaveAttribute('aria-invalid', 'true');
  await user.clear(budget);
  await user.paste('0.0001');
  expect(budget).toHaveValue('0.0001');
  expect(budget).toHaveAttribute('aria-invalid', 'false');
});

test.each(['0', '900719925474.0992'])(
  'budget %s shows a field error on blur and accepts a corrected maximum amount',
  (value) => {
    render(
      <Scope>
        <CoreCreateKeyDialog actions={actions()} onClose={vi.fn()} onCreated={vi.fn()} />
      </Scope>,
    );
    const budget = screen.getByLabelText('Total budget (CREDITS)');
    fireEvent.change(budget, { target: { value } });
    fireEvent.blur(budget);
    expect(budget).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByRole('alert')).toBeVisible();
    fireEvent.change(budget, { target: { value: '900719925474.0991' } });
    fireEvent.blur(budget);
    expect(budget).toHaveValue('900719925474.0991');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  },
);
