import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { NextIntlClientProvider, useTranslations, type AbstractIntlMessages } from 'next-intl';
import { expect, test, vi } from 'vitest';
import { PlaygroundScope, type PlaygroundAccess } from '../access';
import { playgroundMessages } from '../../../i18n/testing/playground-messages';

vi.mock('../../auth', () => ({
  useAuth: () => ({ user: null, status: 'anonymous', revision: 0 }),
  getAuthReturnTo: (value: string) => value,
}));
const push = vi.hoisted(() => vi.fn());
vi.mock('../../../lib/navigation', () => ({
  useRouter: () => ({ push }),
  usePathname: () => '/models/test',
}));

function renderScope(
  messages: AbstractIntlMessages,
  children = vi.fn<(access: PlaygroundAccess) => React.JSX.Element>(() => (
    <p>Published playground</p>
  )),
) {
  render(
    <NextIntlClientProvider
      locale="en"
      messages={{
        studio: { unavailable: 'Published unavailable' },
        console: { keyPage: { close: 'Close', cancel: 'Cancel' } },
        ...messages,
      }}
    >
      <PlaygroundScope modelId="test">{children}</PlaygroundScope>
    </NextIntlClientProvider>,
  );
  return children;
}

test('missing published Playground messages show the CMS unavailable message without injecting local copy', () => {
  const children = renderScope({});
  expect(screen.getByRole('status')).toHaveTextContent('Published unavailable');
  expect(children).not.toHaveBeenCalled();
});

test('an incomplete Playground publication cannot render an interactive workspace', () => {
  const messages = structuredClone(playgroundMessages('en'));
  Reflect.deleteProperty(messages.playground, 'systemPrompt');
  const children = renderScope(messages);
  expect(children).not.toHaveBeenCalled();
  expect(screen.queryByText('Published playground')).not.toBeInTheDocument();
});

test('a complete CMS Playground publication renders the workspace through its existing provider', () => {
  const children = renderScope(playgroundMessages('en'));
  expect(children).toHaveBeenCalledWith(
    expect.objectContaining({ identity: null, restoring: false }),
  );
  expect(screen.getByText('Published playground')).toBeInTheDocument();
  expect(screen.queryByRole('status')).not.toBeInTheDocument();
});

function PublishedGreeting() {
  const t = useTranslations('playground');
  return <p>{t('greeting')}</p>;
}

test('an empty site disclaimer does not disable interaction with the published Playground', async () => {
  const user = userEvent.setup();
  const messages = structuredClone(playgroundMessages('en'));
  messages.playground.greeting = 'CMS editorial greeting';
  renderScope(
    {
      ...messages,
      site: { demoLabel: '' },
      studio: {
        unavailable: 'Published unavailable',
        loginTitle: 'Sign in to continue',
        signIn: 'Sign in',
      },
    },
    vi.fn(({ requestSignIn }) => (
      <>
        <PublishedGreeting />
        <button onClick={(event) => requestSignIn(event.currentTarget)}>
          Open published Playground
        </button>
      </>
    )),
  );
  expect(screen.getByText('CMS editorial greeting')).toBeInTheDocument();
  const trigger = screen.getByRole('button', { name: 'Open published Playground' });
  await user.click(trigger);
  expect(screen.getByRole('dialog', { name: 'Sign in to continue' })).toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: 'Cancel' }));
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  expect(trigger).toBeVisible();
});

test('sign in preserves creation model and kind instead of dropping the query', async () => {
  window.history.replaceState(null, '', '/en/create?model=custom-video&kind=video');
  const user = userEvent.setup();
  renderScope(
    {
      ...playgroundMessages('en'),
      studio: { unavailable: 'Unavailable', loginTitle: 'Sign in to continue', signIn: 'Sign in' },
    },
    vi.fn(({ requestSignIn }) => (
      <button onClick={(event) => requestSignIn(event.currentTarget)}>Generate</button>
    )),
  );
  await user.click(screen.getByRole('button', { name: 'Generate' }));
  await user.click(screen.getByRole('button', { name: /^Sign in$/ }));
  expect(push).toHaveBeenCalledWith(
    '/login?next=%2Fmodels%2Ftest%3Fmodel%3Dcustom-video%26kind%3Dvideo%23studio',
  );
  window.history.replaceState(null, '', '/');
});
