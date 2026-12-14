import { bootstrapInitial, detailInitial } from '../testing/support-fixture';
import { beforeEach, expect, test, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { SupportDetailPage, SupportNewPage } from '../index';
import {
  actions,
  bootstrap,
  conversation,
  owner,
  Scope,
  ticketId,
} from '../testing/support-fixture';

vi.mock('../../account', () => ({
  useConsoleAccount: () => owner,
  useConsoleErrorRecovery: () => {},
}));
vi.mock('../../../../lib/navigation', () => ({
  useRouter: () => ({ push: vi.fn() }),
  Link: (props: React.ComponentProps<'a'>) => <a {...props} />,
}));
beforeEach(() => sessionStorage.clear());

async function setup() {
  const port = actions();
  render(
    <Scope>
      <SupportNewPage bootstrap={bootstrapInitial({ ok: true, data: bootstrap })} actions={port} />
    </Scope>,
  );
  await waitFor(() => expect(screen.getByRole('button', { name: 'Submit ticket' })).toBeEnabled());
  return port;
}

test('a short description prevents creation until corrected', async () => {
  const port = await setup();
  const description = screen.getByLabelText('Description');
  fireEvent.change(screen.getByLabelText('Subject'), { target: { value: 'Billing question' } });
  fireEvent.change(description, { target: { value: 'Too short' } });
  fireEvent.click(screen.getByRole('button', { name: 'Submit ticket' }));
  expect(description).toHaveAttribute('aria-invalid', 'true');

  expect(screen.getByLabelText('Subject')).not.toHaveAttribute('aria-invalid', 'true');
  expect(port.create).not.toHaveBeenCalled();
  fireEvent.change(description, {
    target: { value: 'Please investigate the balance shown on my account.' },
  });
  expect(description).not.toHaveAttribute('aria-invalid', 'true');
  expect(screen.queryByRole('alert')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Submit ticket' }));
  await waitFor(() => expect(port.create).toHaveBeenCalledOnce());
});

test('empty required fields cannot create a support ticket', async () => {
  const port = await setup();
  fireEvent.click(screen.getByRole('button', { name: 'Submit ticket' }));
  const subject = screen.getByLabelText('Subject');
  const description = screen.getByLabelText('Description');
  expect(subject).toHaveAttribute('aria-invalid', 'true');
  expect(description).toHaveAttribute('aria-invalid', 'true');

  expect(port.create).not.toHaveBeenCalled();
});

test('credentials in a description cannot be sent as a support ticket', async () => {
  const port = await setup();
  fireEvent.change(screen.getByLabelText('Subject'), {
    target: { value: 'A billing question' },
  });
  fireEvent.change(screen.getByLabelText('Description'), {
    target: { value: `Please check this key sk-${'x'.repeat(24)}` },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Submit ticket' }));

  expect(screen.getByLabelText('Subject')).not.toHaveAttribute('aria-invalid', 'true');
  expect(port.create).not.toHaveBeenCalled();
});

test('a generation ticket requires an existing task or request', async () => {
  const user = userEvent.setup();
  const port = await setup();
  fireEvent.change(screen.getByLabelText('Subject'), { target: { value: 'Generation issue' } });
  fireEvent.change(screen.getByLabelText('Description'), {
    target: { value: 'Please investigate my generation request.' },
  });
  await user.click(screen.getByRole('combobox', { name: 'Type' }));
  await user.click(screen.getByRole('option', { name: 'Generation' }));
  fireEvent.click(screen.getByRole('button', { name: 'Submit ticket' }));

  expect(port.create).not.toHaveBeenCalled();
});

test('an empty support reply cannot be sent', async () => {
  const port = actions();
  render(
    <Scope>
      <SupportDetailPage
        bootstrap={bootstrapInitial({ ok: true, data: bootstrap })}
        initial={detailInitial({ ok: true, data: conversation })}
        actions={port}
        id={ticketId}
      />
    </Scope>,
  );
  await waitFor(() => expect(screen.getByRole('button', { name: 'Send reply' })).toBeEnabled());
  fireEvent.click(screen.getByRole('button', { name: 'Send reply' }));
  const reply = screen.getByRole('textbox', { name: 'Reply' });
  expect(reply).toHaveAttribute('aria-invalid', 'true');

  expect(port.reply).not.toHaveBeenCalled();
});
