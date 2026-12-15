import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, test, vi } from 'vitest';
import { CoreCreateKeyDialog } from '../core-create-key-dialog';
import { actions, Scope } from '../testing/core-keys-fixture';

function setup() {
  const port = actions();
  const completed = vi.fn();
  const view = render(
    <Scope port={port}>
      <CoreCreateKeyDialog actions={port} onClose={vi.fn()} onCreated={completed} />
    </Scope>,
  );
  fireEvent.change(screen.getByLabelText('Key name'), { target: { value: 'My project' } });
  return { port, completed, ...view };
}

test('inline model picker keeps selection across search and vendor filters, blocks unavailable models, and submits chosen models', async () => {
  const { port } = setup();
  vi.mocked(port.models).mockResolvedValue({
    ok: true,
    data: [
      { id: 'anthropic/claude-sonnet-4', available: true, vendor: 'Anthropic', modality: 'text' },
      { id: 'openai/gpt-4.1', available: true, vendor: 'OpenAI', modality: 'text' },
      { id: 'openai/dall-e-3', available: true, vendor: 'OpenAI', modality: 'image' },
      { id: 'openai/offline', available: false, vendor: 'OpenAI', modality: 'text' },
    ],
  });
  await userEvent.click(screen.getByRole('button', { name: 'Specific models' }));
  expect(await screen.findByRole('checkbox', { name: 'openai/offline' })).toBeDisabled();
  const search = screen.getByRole('searchbox', { name: 'Search model IDs' });
  fireEvent.change(search, { target: { value: 'SONNET' } });
  fireEvent.click(screen.getByRole('checkbox', { name: 'anthropic/claude-sonnet-4' }));
  fireEvent.change(search, { target: { value: '' } });
  fireEvent.change(screen.getByLabelText('All types'), { target: { value: 'image' } });
  fireEvent.click(screen.getByRole('checkbox', { name: 'openai/dall-e-3' }));
  fireEvent.change(screen.getByLabelText('All types'), { target: { value: 'all' } });
  fireEvent.click(screen.getByRole('button', { name: 'Remove openai/dall-e-3' }));
  fireEvent.click(screen.getByRole('button', { name: 'Create API key' }));
  expect(port.create).toHaveBeenCalledExactlyOnceWith({
    name: 'My project',
    budgetMicro: '1000000',
    models: ['anthropic/claude-sonnet-4'],
  });
});

test('batch paste imports only matched available catalog models and reports ignored entries', async () => {
  const { port } = setup();
  vi.mocked(port.models).mockResolvedValue({
    ok: true,
    data: [
      { id: 'anthropic/claude-sonnet-4', available: true },
      { id: 'openai/gpt-4.1', available: true },
      { id: 'openai/offline', available: false },
    ],
  });
  await userEvent.click(screen.getByRole('button', { name: 'Specific models' }));
  await screen.findByRole('checkbox', { name: 'openai/gpt-4.1' });
  fireEvent.click(screen.getByRole('button', { name: 'Paste' }));
  const textarea = screen.getByPlaceholderText(
    'Paste model IDs separated by commas, spaces or new lines',
  );
  fireEvent.change(textarea, {
    target: { value: 'anthropic/claude-sonnet-4, openai/gpt-4.1\nopenai/offline nonexistent/id' },
  });
  expect(screen.getByText('2 matched')).toBeVisible();
  expect(screen.getByText('2 ignored')).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: 'Import' }));
  expect(screen.getByRole('checkbox', { name: 'anthropic/claude-sonnet-4' })).toBeChecked();
  expect(screen.getByRole('checkbox', { name: 'openai/gpt-4.1' })).toBeChecked();
  expect(screen.getByRole('checkbox', { name: 'openai/offline' })).not.toBeChecked();
});

test('specific model mode requires at least one model and rejects more than fifty models before submit', async () => {
  const { port } = setup();
  vi.mocked(port.models).mockResolvedValue({
    ok: true,
    data: Array.from({ length: 55 }, (_, index) => ({ id: `model-${index}`, available: true })),
  });
  await userEvent.click(screen.getByRole('button', { name: 'Specific models' }));
  const selectAll = await screen.findByRole('checkbox', { name: 'Select all' });
  fireEvent.click(screen.getByRole('button', { name: 'Create API key' }));
  expect(port.create).not.toHaveBeenCalled();
  expect(screen.getByRole('alert')).toHaveTextContent(
    'Select at least 1 model, or switch to All models.',
  );
  fireEvent.click(selectAll);
  expect(screen.getByText('55 selected')).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: 'Create API key' }));
  expect(port.create).not.toHaveBeenCalled();
  expect(screen.getByRole('alert')).toHaveTextContent('Choose up to 50 models');
});

test('select all follows search results, supports selected-only view, and clears cleanly', async () => {
  const { port } = setup();
  vi.mocked(port.models).mockResolvedValue({
    ok: true,
    data: [
      { id: 'org/chat', available: true },
      { id: 'org/coder-a', available: true },
      { id: 'org/coder-b', available: true },
      { id: 'org/coder-offline', available: false },
    ],
  });
  await userEvent.click(screen.getByRole('button', { name: 'Specific models' }));
  fireEvent.click(await screen.findByRole('checkbox', { name: 'org/chat' }));
  const selectAll = screen.getByRole('checkbox', { name: 'Select all' });
  expect(selectAll).toBePartiallyChecked();
  const search = screen.getByRole('searchbox', { name: 'Search model IDs' });
  fireEvent.change(search, { target: { value: 'CODER' } });
  fireEvent.click(selectAll);
  expect(selectAll).toBeChecked();
  expect(screen.getByText('3 selected')).toBeVisible();
  fireEvent.change(search, { target: { value: 'missing' } });
  expect(selectAll).toBeDisabled();
  expect(screen.getByText('No matching models.')).toBeVisible();
  fireEvent.change(search, { target: { value: '' } });
  fireEvent.click(screen.getByRole('button', { name: /Selected\s*3/ }));
  expect(screen.queryByRole('checkbox', { name: 'org/coder-offline' })).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Clear selection' }));
  expect(screen.getByText('0 selected')).toBeVisible();
});

test('empty catalogs and failed loads expose no manual or demo fallback and can be retried', async () => {
  const { port } = setup();
  vi.mocked(port.models)
    .mockResolvedValueOnce({ ok: false, error: { kind: 'invalid-response' } })
    .mockResolvedValueOnce({ ok: true, data: [] });
  await userEvent.click(screen.getByRole('button', { name: 'Specific models' }));
  await screen.findByRole('alert');
  expect(screen.getByRole('checkbox', { name: 'Select all' })).toBeDisabled();
  expect(screen.queryByRole('textbox', { name: 'Allowed model IDs' })).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
  await screen.findByText('No models are available.');
  expect(screen.getByRole('checkbox', { name: 'Select all' })).toBeDisabled();
  expect(port.models).toHaveBeenCalledTimes(2);
});
