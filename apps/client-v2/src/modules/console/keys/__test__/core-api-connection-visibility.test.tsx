import { render, screen, within } from '@testing-library/react';
import { expect, test } from 'vitest';
import { CoreKeysPage } from '../index';
import { actions, keysSnapshot, Scope } from '../testing/core-keys-fixture';

test('SDK endpoints and security quickstart link remain visible when the key list fails or is empty', () => {
  const port = actions();
  const { rerender } = render(
    <Scope port={port}>
      <CoreKeysPage
        initial={keysSnapshot({ ok: false, error: { kind: 'network' } })}
        actions={port}
        apiOrigin="https://api.oneaster.test"
      />
    </Scope>,
  );
  expect(screen.getByRole('textbox', { name: 'OpenAI API' })).toHaveValue(
    'https://api.oneaster.test/v1',
  );
  expect(screen.getByRole('textbox', { name: 'Anthropic (Claude) API' })).toHaveValue(
    'https://api.oneaster.test',
  );
  expect(screen.getAllByRole('link', { name: 'Read the quickstart' })).toHaveLength(1);
  rerender(
    <Scope port={port}>
      <CoreKeysPage
        initial={keysSnapshot({ ok: true, data: { items: [], total: '0', page: 1, size: 20 } })}
        actions={port}
        apiOrigin="https://api.oneaster.test"
      />
    </Scope>,
  );
  expect(screen.getByRole('cell', { name: 'No keys found' })).toBeVisible();
  expect(screen.getByRole('textbox', { name: 'OpenAI API' })).toHaveValue(
    'https://api.oneaster.test/v1',
  );
  expect(screen.getByRole('textbox', { name: 'Anthropic (Claude) API' })).toHaveValue(
    'https://api.oneaster.test',
  );
  expect(screen.getAllByRole('link', { name: 'Read the quickstart' })).toHaveLength(1);
});

test('a missing API origin keeps documentation available without a stray dash or copy target', () => {
  const port = actions();
  render(
    <Scope port={port}>
      <CoreKeysPage
        initial={keysSnapshot({ ok: true, data: { items: [], total: '0', page: 1, size: 20 } })}
        actions={port}
        apiOrigin={null}
      />
    </Scope>,
  );
  const region = screen.getByRole('region', { name: 'API integration' });
  expect(within(region).getByRole('link', { name: 'Read the documentation' })).toBeVisible();
  expect(within(region).queryByRole('textbox')).toBeNull();
  expect(within(region).queryByRole('button')).toBeNull();
  expect(within(region).queryByText('-', { exact: true })).toBeNull();
});
