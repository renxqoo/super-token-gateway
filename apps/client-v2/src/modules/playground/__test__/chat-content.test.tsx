import type { UIMessage } from 'ai';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { afterEach, expect, test, vi } from 'vitest';
import { playgroundMessages } from '../../../i18n/testing/playground-messages';
import { Transcript } from '../chat-content';

afterEach(() => vi.unstubAllGlobals());

function renderReply(text: string, busy = false) {
  const message: UIMessage = {
    id: 'reply',
    role: 'assistant',
    parts: [{ type: 'text', text }],
  };
  const onRegenerate = vi.fn();
  render(
    <NextIntlClientProvider locale="en" messages={playgroundMessages('en')}>
      <Transcript
        model={{ id: 'published/chat', slug: 'chat', name: 'Chat', locale: 'en' }}
        messages={[message]}
        busy={busy}
        waiting={false}
        feedback={null}
        errorId="chat-error"
        onRegenerate={onRegenerate}
      />
    </NextIntlClientProvider>,
  );
  return onRegenerate;
}

test.each([
  ['plain text', '好的。'],
  ['a fenced reply', '```text\n好的。\n```'],
  ['multiple code blocks', 'Examples:\n\n```ts\nconst answer = 42;\n```\n\n```sh\necho done\n```'],
])(
  'a reply with %s does not show duplicate copy buttons and copies the complete message',
  async (_, text) => {
    const clipboard = vi.fn(() => Promise.resolve());
    vi.stubGlobal('navigator', { clipboard: { writeText: clipboard } });
    const onRegenerate = renderReply(text);

    expect(screen.getAllByRole('button', { name: 'Copy' })).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: 'Copy' }));
    await waitFor(() => expect(clipboard).toHaveBeenCalledWith(text));
    expect(screen.getByRole('button', { name: 'Copied' })).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Regenerate response' }));
    expect(onRegenerate).toHaveBeenCalledOnce();
  },
);

test('an unfinished code block does not expose a second copy action while streaming', () => {
  renderReply('```ts\nconst answer = 42;', true);

  expect(screen.queryByRole('button', { name: 'Copy' })).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Regenerate response' })).not.toBeInTheDocument();
  expect(screen.getByText('const answer = 42;')).toBeVisible();
});
