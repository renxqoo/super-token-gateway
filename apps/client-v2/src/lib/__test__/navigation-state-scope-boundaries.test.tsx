import { render } from '@testing-library/react';
import { expect, test } from 'vitest';
import {
  NavigationStateProvider,
  NavigationStateScopeProvider,
  useNavigationState,
} from '../navigation-state';

function Consumer({ id = 'draft' }: { id?: string }) {
  useNavigationState(id, '', (value): value is string => typeof value === 'string');
  return null;
}

test.each(['account-id:g000', 'account-id:000', `account-id:${'a'.repeat(12292)}`, 'a'.repeat(81)])(
  'invalid or oversized scope rejects registration: %s',
  (scope) => {
    expect(() =>
      render(
        <NavigationStateProvider>
          <NavigationStateScopeProvider scope={scope}>
            <Consumer />
          </NavigationStateScopeProvider>
        </NavigationStateProvider>,
      ),
    ).toThrow();
  },
);

test('bounded encoded scopes support maximum consumer keys without broadening the consumer key budget', () => {
  const scope = `account-id:${'a'.repeat(12288)}`;
  const view = render(
    <NavigationStateProvider>
      <NavigationStateScopeProvider scope={scope}>
        <Consumer id={'a'.repeat(80)} />
      </NavigationStateScopeProvider>
    </NavigationStateProvider>,
  );
  view.unmount();
  expect(() =>
    render(
      <NavigationStateProvider>
        <NavigationStateScopeProvider scope={scope}>
          <Consumer id={'a'.repeat(81)} />
        </NavigationStateScopeProvider>
      </NavigationStateProvider>,
    ),
  ).toThrow('Navigation state key is invalid');
});
