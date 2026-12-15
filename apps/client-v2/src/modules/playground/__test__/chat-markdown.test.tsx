import { render, screen } from '@testing-library/react';
import type { UIMessage } from 'ai';
import { NextIntlClientProvider } from 'next-intl';
import { expect, test } from 'vitest';
import { Transcript } from '../chat-content';
import { ChatMarkdown } from '../chat-markdown';
import { playgroundMessages } from '../../../i18n/testing/playground-messages';

test('assistant output keeps code intact and refuses executable HTML, unsafe links and remote tracking images', () => {
  const view = render(
    <NextIntlClientProvider locale="en" messages={playgroundMessages('en')}>
      <ChatMarkdown
        text={
          '## Heading\n\n```ts\nconst answer = 42;\n```\n\n| Value |\n| --- |\n| 42 |\n\n<script>alert(1)</script>\n\n[unsafe](javascript:alert(1))\n\n![remote](https://tracker.example/private)'
        }
      />
    </NextIntlClientProvider>,
  );
  expect(view.container.querySelector('script')).toBeNull();
  expect(view.container.querySelector('img')).toBeNull();
  expect(screen.getByText('unsafe').getAttribute('href')).not.toMatch(/^javascript:/);
  expect(screen.getByText('ts')).toBeVisible();
  expect(view.container.querySelector('pre code')).toHaveTextContent('const answer = 42;');
});

test('a long reply stays visible while growing and renders its full Markdown at completion', () => {
  const model = { id: 'demo/chat', slug: 'demo-chat', name: 'Demo', locale: 'en' } as const;
  const text = `## Start of reply\n\n${' long text'.repeat(26_000)}\n\n## End of reply`;
  const messages: UIMessage[] = [
    { id: 'question', role: 'user', parts: [{ type: 'text', text: 'Show me the full reply' }] },
    { id: 'answer', role: 'assistant', parts: [{ type: 'text', text }] },
  ];
  function transcript(busy: boolean, streaming: boolean) {
    return (
      <NextIntlClientProvider locale="en" messages={playgroundMessages('en')}>
        <Transcript
          model={model}
          messages={messages}
          busy={busy}
          streaming={streaming}
          waiting={false}
          feedback={null}
          errorId="chat-error"
        />
      </NextIntlClientProvider>
    );
  }
  const view = render(transcript(true, true));
  expect(screen.getByRole('log').textContent).toContain(text);
  expect(screen.queryByRole('heading', { name: 'End of reply' })).toBeNull();
  view.rerender(transcript(false, false));
  expect(screen.getByRole('heading', { name: 'Start of reply' })).toBeVisible();
  expect(screen.getByRole('heading', { name: 'End of reply' })).toBeVisible();
  view.rerender(transcript(true, false));
  expect(screen.getByRole('heading', { name: 'End of reply' })).toBeVisible();
});
