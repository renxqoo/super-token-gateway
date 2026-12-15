import { StrictMode, useState } from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import {
  NavigationStateProvider,
  NavigationStateScopeProvider,
  useNavigationState,
  usePrepareNavigation,
} from '../navigation-state';

const storageKey = 'oneaster.navigation-state';

function validDraft(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 20_000;
}

function Draft({ id = 'public.draft' }: { id?: string }) {
  const [value, setValue] = useNavigationState(id, '', validDraft);
  return <input aria-label={id} value={value} onChange={(event) => setValue(event.target.value)} />;
}

function Prepare({ target = '/zh/docs?model=vendor%2Fmodel#quickstart' }: { target?: string }) {
  const prepare = usePrepareNavigation();
  const [result, setResult] = useState<boolean | null>(null);
  return (
    <>
      <button onClick={() => setResult(prepare(target))}>Switch language</button>
      <output>{String(result)}</output>
    </>
  );
}

function seed(overrides: Record<string, unknown> = {}) {
  sessionStorage.setItem(
    storageKey,
    JSON.stringify({
      version: 1,
      createdAt: Date.now(),
      target: window.location.href,
      entries: { 'public.draft': 'A short public draft' },
      ...overrides,
    }),
  );
}

beforeEach(() => {
  sessionStorage.clear();
  window.history.replaceState({}, '', '/en/docs?model=vendor%2Fmodel#quickstart');
});

afterEach(() => {
  sessionStorage.clear();
  window.history.replaceState({}, '', '/');
});

test('a language-only preparation hands public UI state to one exact target and consumes it once', () => {
  const first = render(
    <NavigationStateProvider>
      <Draft />
      <Prepare />
    </NavigationStateProvider>,
  );
  fireEvent.change(screen.getByRole('textbox'), { target: { value: 'A short public draft' } });
  expect(sessionStorage.getItem(storageKey)).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Switch language' }));
  expect(screen.getByRole('status')).toHaveTextContent('true');
  first.unmount();
  window.history.replaceState({}, '', '/zh/docs?model=vendor%2Fmodel#quickstart');
  const second = render(
    <NavigationStateProvider>
      <Draft />
    </NavigationStateProvider>,
  );
  expect(screen.getByRole('textbox')).toHaveValue('A short public draft');
  expect(sessionStorage.getItem(storageKey)).toBeNull();
  second.unmount();
  render(
    <NavigationStateProvider>
      <Draft />
    </NavigationStateProvider>,
  );
  expect(screen.getByRole('textbox')).toHaveValue('');
});

test('a pending snapshot never changes server HTML and is restored only after mounting', () => {
  seed();
  const html = renderToStaticMarkup(
    <NavigationStateProvider>
      <Draft />
    </NavigationStateProvider>,
  );
  expect(html).not.toContain('A short public draft');
  expect(sessionStorage.getItem(storageKey)).not.toBeNull();
  render(
    <NavigationStateProvider>
      <Draft />
    </NavigationStateProvider>,
  );
  expect(screen.getByRole('textbox')).toHaveValue('A short public draft');
});

test.each([
  { target: 'https://other.example/en/docs?model=vendor%2Fmodel#quickstart' },
  { target: `${window.location.origin}/en/docs?model=other#quickstart` },
  { target: `${window.location.origin}/en/docs?model=vendor%2Fmodel#other` },
  { createdAt: Date.now() - 30_001 },
  { createdAt: Date.now() + 30_000 },
  { version: 2 },
  { entries: [] },
  { entries: null },
  { entries: { __bad: 'ignored' } },
  { entries: { 'public.draft': 42 } },
])('a mismatched, expired or invalid snapshot is discarded: %j', (snapshot) => {
  seed(snapshot);
  render(
    <NavigationStateProvider>
      <Draft />
    </NavigationStateProvider>,
  );
  expect(screen.getByRole('textbox')).toHaveValue('');
  expect(sessionStorage.getItem(storageKey)).toBeNull();
});

test.each(['not JSON', 'x'.repeat(16_385)])(
  'malformed or oversized storage is removed without breaking the page',
  (snapshot) => {
    sessionStorage.setItem(storageKey, snapshot);
    render(
      <NavigationStateProvider>
        <Draft />
      </NavigationStateProvider>,
    );
    expect(screen.getByRole('textbox')).toHaveValue('');
    expect(sessionStorage.getItem(storageKey)).toBeNull();
  },
);

test('snapshot entry and payload budgets reject excess state instead of losing the current draft', () => {
  seed({
    entries: Object.fromEntries(
      Array.from({ length: 17 }, (_, index) => [`public.${index}`, 'value']),
    ),
  });
  const view = render(
    <NavigationStateProvider>
      <Draft />
      <Prepare />
    </NavigationStateProvider>,
  );
  expect(sessionStorage.getItem(storageKey)).toBeNull();
  fireEvent.change(screen.getByRole('textbox'), { target: { value: 'x'.repeat(20_000) } });
  fireEvent.click(screen.getByRole('button', { name: 'Switch language' }));
  expect(screen.getByRole('status')).toHaveTextContent('false');
  expect(screen.getByRole('textbox')).toHaveValue('x'.repeat(20_000));
  expect(sessionStorage.getItem(storageKey)).toBeNull();
  view.unmount();
});

test('blocked writes preserve the live draft and a later retry can prepare it', () => {
  render(
    <NavigationStateProvider>
      <Draft />
      <Prepare />
    </NavigationStateProvider>,
  );
  fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Keep this text' } });
  const write = vi.spyOn(window.sessionStorage, 'setItem').mockImplementation(() => {
    throw new Error('Blocked storage');
  });
  fireEvent.click(screen.getByRole('button', { name: 'Switch language' }));
  expect(screen.getByRole('status')).toHaveTextContent('false');
  expect(screen.getByRole('textbox')).toHaveValue('Keep this text');
  write.mockRestore();
  fireEvent.click(screen.getByRole('button', { name: 'Switch language' }));
  expect(screen.getByRole('status')).toHaveTextContent('true');
  expect(sessionStorage.getItem(storageKey)).toContain('Keep this text');
});

test('blocked restoration does not prevent ordinary UI editing', () => {
  const read = vi.spyOn(window.sessionStorage, 'getItem').mockImplementation(() => {
    throw new Error('Blocked storage');
  });
  render(
    <NavigationStateProvider>
      <Draft />
    </NavigationStateProvider>,
  );
  fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Still editable' } });
  expect(screen.getByRole('textbox')).toHaveValue('Still editable');
  read.mockRestore();
});

test('removed consumers release their registration and StrictMode does not duplicate it', () => {
  const view = render(
    <StrictMode>
      <NavigationStateProvider>
        <Draft />
        <Prepare />
      </NavigationStateProvider>
    </StrictMode>,
  );
  view.rerender(
    <StrictMode>
      <NavigationStateProvider>
        <Prepare />
      </NavigationStateProvider>
    </StrictMode>,
  );
  fireEvent.click(screen.getByRole('button', { name: 'Switch language' }));
  expect(screen.getByRole('status')).toHaveTextContent('true');
  expect(sessionStorage.getItem(storageKey)).toBeNull();
  view.rerender(
    <StrictMode>
      <NavigationStateProvider>
        <Draft />
        <Prepare />
      </NavigationStateProvider>
    </StrictMode>,
  );
  expect(screen.getByRole('textbox')).toHaveValue('');
});

test('late consumers receive pending state while it is fresh and not after the handoff expires', () => {
  vi.useFakeTimers();
  seed();
  const view = render(
    <NavigationStateProvider>
      <Prepare />
    </NavigationStateProvider>,
  );
  view.rerender(
    <NavigationStateProvider>
      <Draft />
      <Prepare />
    </NavigationStateProvider>,
  );
  expect(screen.getByRole('textbox')).toHaveValue('A short public draft');
  view.unmount();
  seed();
  const late = render(
    <NavigationStateProvider>
      <Prepare />
    </NavigationStateProvider>,
  );
  act(() => {
    vi.advanceTimersByTime(30_001);
  });
  late.rerender(
    <NavigationStateProvider>
      <Draft />
      <Prepare />
    </NavigationStateProvider>,
  );
  expect(screen.getByRole('textbox')).toHaveValue('');
});

test.each(['//other.example/path', 'https://other.example/path'])(
  'external targets cannot capture UI state: %s',
  (target) => {
    render(
      <NavigationStateProvider>
        <Draft />
        <Prepare target={target} />
      </NavigationStateProvider>,
    );
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Keep local' } });
    fireEvent.click(screen.getByRole('button', { name: 'Switch language' }));
    expect(screen.getByRole('status')).toHaveTextContent('false');
    expect(sessionStorage.getItem(storageKey)).toBeNull();
  },
);

test('StrictMode effect replay preserves fresh state for consumers mounted after initial recovery', () => {
  seed();
  const view = render(
    <StrictMode>
      <NavigationStateProvider>
        <Prepare />
      </NavigationStateProvider>
    </StrictMode>,
  );
  view.rerender(
    <StrictMode>
      <NavigationStateProvider>
        <Draft />
        <Prepare />
      </NavigationStateProvider>
    </StrictMode>,
  );
  expect(screen.getByRole('textbox')).toHaveValue('A short public draft');
});

test('pending navigation values need no expiry task and cannot be delivered after their read deadline', () => {
  vi.useFakeTimers();
  seed();
  const view = render(
    <NavigationStateProvider>
      <Prepare />
    </NavigationStateProvider>,
  );
  expect(vi.getTimerCount()).toBe(0);
  vi.setSystemTime(Date.now() + 30000);
  view.rerender(
    <NavigationStateProvider>
      <Draft />
      <Prepare />
    </NavigationStateProvider>,
  );
  expect(screen.getByRole('textbox')).toHaveValue('');
  view.unmount();
  expect(vi.getTimerCount()).toBe(0);
});

test('B-HANDOFF-URL late consumers cannot receive a previous model draft after same-locale navigation', () => {
  seed();
  const view = render(
    <NavigationStateProvider>
      <Prepare />
    </NavigationStateProvider>,
  );
  window.history.replaceState({}, '', '/en/models/another-model#playground');
  view.rerender(
    <NavigationStateProvider>
      <Draft />
      <Prepare />
    </NavigationStateProvider>,
  );
  expect(screen.getByRole('textbox')).toHaveValue('');
});

test('B-HANDOFF-OWNER entering another account discards pending values before switching back', () => {
  seed({ entries: { 'account:42:public.draft': 'Account A draft' } });
  const view = render(
    <NavigationStateProvider>
      <Prepare />
    </NavigationStateProvider>,
  );
  view.rerender(
    <NavigationStateProvider>
      <NavigationStateScopeProvider scope="account:99">
        <Prepare />
      </NavigationStateScopeProvider>
    </NavigationStateProvider>,
  );
  view.rerender(
    <NavigationStateProvider>
      <NavigationStateScopeProvider scope="account:42">
        <Draft />
        <Prepare />
      </NavigationStateScopeProvider>
    </NavigationStateProvider>,
  );
  expect(screen.getByRole('textbox')).toHaveValue('');
});

test('pending state for a different initial owner is discarded before that owner can later return', () => {
  seed({ entries: { 'account:42:public.draft': 'Account A draft' } });
  const view = render(
    <NavigationStateProvider>
      <NavigationStateScopeProvider scope="account:99">
        <Prepare />
      </NavigationStateScopeProvider>
    </NavigationStateProvider>,
  );
  view.rerender(
    <NavigationStateProvider>
      <NavigationStateScopeProvider scope="account:42">
        <Draft />
        <Prepare />
      </NavigationStateScopeProvider>
    </NavigationStateProvider>,
  );
  expect(screen.getByRole('textbox')).toHaveValue('');
});
