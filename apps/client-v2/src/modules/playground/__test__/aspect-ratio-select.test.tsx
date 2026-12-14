import { renderWithPlaygroundQuery as render } from '../testing/query-provider';
import { fireEvent, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { NextIntlClientProvider } from 'next-intl';
import { expect, test, vi } from 'vitest';
import { creationMessages } from '../../../i18n/testing/creation-messages';
import { playgroundMessages } from '../../../i18n/testing/playground-messages';
import { ImagePlayground } from '../image-playground';
import { Choice, FieldFeedback } from '../fields';
import { MediaDraftEdit } from '../media-draft';

vi.mock('../../auth', () => ({
  useAuth: () => ({
    user: { id: '42', issuer: 'https://core.example' },
    status: 'authenticated',
    revision: 0,
  }),
  getAuthReturnTo: (value: string) => value,
}));
vi.mock('../../../lib/navigation', () => ({
  useRouter: () => ({ refresh: vi.fn() }),
  usePathname: () => '/en/create',
  Link: ({ children }: { children: React.ReactNode }) => <span>{children}</span>,
}));

test('changing resolution clears an unsupported aspect ratio instead of displaying a valid first option', async () => {
  render(
    <NextIntlClientProvider
      locale="en"
      messages={{
        ...playgroundMessages('en'),
        creation: creationMessages,
        mediaStudio: { state: { submitting: 'Submitting' } },
        studio: { loginTitle: 'Sign in', signIn: 'Sign in', unavailable: 'Unavailable' },
        console: { keyPage: { close: 'Close', cancel: 'Cancel' } },
      }}
    >
      <ImagePlayground
        presentation="creation"
        model={{ id: 'image', slug: 'image', name: 'Image', locale: 'en' }}
        examples={[]}
        capabilities={{
          kind: 'image',
          modelId: 'image',
          text: true,
          references: 0,
          minPrompt: 1,
          maxPrompt: 1000,
          specifications: [
            { resolution: '1K', aspectRatios: ['auto', '1:1', '9:8'] },
            { resolution: '2K', aspectRatios: ['auto', '1:1'] },
          ],
        }}
      />
    </NextIntlClientProvider>,
  );
  const user = userEvent.setup();
  let aspect = screen.getByRole('combobox', { name: 'Aspect Ratio' });
  const generate = screen.getByRole('button', { name: /^Generate/ });
  expect(aspect).toHaveTextContent('Auto');
  fireEvent.change(screen.getByRole('textbox', { name: 'Prompt' }), {
    target: { value: 'A landscape' },
  });
  await user.click(aspect);
  await user.click(screen.getByRole('option', { name: /^9:8$/ }));
  expect(aspect).toHaveTextContent('9:8');
  expect(generate).toBeEnabled();
  fireEvent.change(screen.getByRole('combobox', { name: 'Resolution' }), {
    target: { value: '2K' },
  });
  aspect = screen.getByRole('combobox', { name: 'Aspect Ratio' });
  expect(aspect).toHaveTextContent(/^$/);
  expect(generate).toBeDisabled();
  await user.click(aspect);
  expect(screen.queryByRole('option', { name: /^9:8$/ })).toBeNull();
  await user.click(screen.getByRole('option', { name: /^1:1$/ }));
  expect(aspect).toHaveTextContent('1:1');
  expect(generate).toBeEnabled();
  fireEvent.change(screen.getByRole('combobox', { name: 'Resolution' }), {
    target: { value: '1K' },
  });
  expect(screen.getByRole('combobox', { name: 'Aspect Ratio' })).toHaveTextContent('1:1');
  expect(generate).toBeEnabled();
});

test('aspect dropdown exposes field errors and only notifies draft edits when a choice changes', async () => {
  const edit = vi.fn(() => new AbortController().signal);
  const onChange = vi.fn();
  render(
    <MediaDraftEdit value={edit}>
      <FieldFeedback value={{ label: 'Aspect Ratio', id: 'aspect-error' }}>
        <Choice
          variant="dropdown"
          label="Aspect Ratio"
          value="auto"
          onChange={onChange}
          options={[{ value: 'auto', label: 'Auto' }, { value: '1:1' }]}
        />
        <p id="aspect-error">Choose a supported ratio</p>
      </FieldFeedback>
    </MediaDraftEdit>,
  );
  const user = userEvent.setup();
  const aspect = screen.getByRole('combobox', { name: 'Aspect Ratio' });
  expect(aspect).toHaveAttribute('aria-invalid', 'true');
  expect(aspect).toHaveAccessibleDescription('Choose a supported ratio');
  aspect.focus();
  await user.keyboard('{ArrowDown}{Escape}');
  expect(aspect).toHaveFocus();
  expect(onChange).not.toHaveBeenCalled();
  expect(edit).not.toHaveBeenCalled();
  await user.click(aspect);
  await user.click(screen.getByRole('option', { name: /^1:1$/ }));
  expect(onChange).toHaveBeenCalledWith('1:1');
  expect(edit).toHaveBeenCalledOnce();
});
