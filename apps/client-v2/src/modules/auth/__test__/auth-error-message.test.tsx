import { render, screen } from '@testing-library/react';
import { expect, test } from 'vitest';
import { AuthErrorMessage } from '../auth-error-message';

import { AuthTestProvider } from './auth-test-provider';

test('business messages remain escaped text bounded to 1024 characters', () => {
  render(
    <AuthTestProvider>
      <AuthErrorMessage
        error={{ kind: 'business', message: `<img src=x onerror=alert(1)>${'a'.repeat(1100)}` }}
      />
    </AuthTestProvider>,
  );
  expect(screen.getByRole('alert').textContent).toHaveLength(1024);
  expect(screen.getByRole('alert').querySelector('img')).toBeNull();
});

test('nonbusiness login failures use neutral localized text', () => {
  render(
    <AuthTestProvider>
      <AuthErrorMessage error={{ kind: 'unauthenticated', message: 'Account does not exist' }} />
    </AuthTestProvider>,
  );
  expect(screen.getByRole('alert')).not.toHaveTextContent('Account does not exist');
});
