import { fireEvent, render, screen } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { expect, test } from 'vitest';
import { selectClientMessages } from '../../../i18n/client-message-scope';
import { readPublishedTestMessages } from '../../../i18n/testing/published-messages';
import { ModelExamples } from '../model-examples';
import { ExampleMedia } from '../example-media';
import { modelPageMessages } from '../testing/messages';
import { createModelPage } from './model-page-fixture';
import type { ModelExample } from '../../model-content';

function show(example: ModelExample) {
  return render(
    <NextIntlClientProvider
      locale="en"
      timeZone="UTC"
      messages={{ cmsModel: modelPageMessages.en }}
    >
      <ExampleMedia example={example} />
    </NextIntlClientProvider>,
  );
}

test.each(['en', 'zh'])(
  'audio example controls use localized names on the %s detail route',
  (locale) => {
    const messages = readPublishedTestMessages(locale);
    const [sample] = createModelPage('audio').examples;
    render(
      <NextIntlClientProvider
        locale={locale}
        timeZone="UTC"
        messages={{
          ...selectClientMessages(messages, 'root'),
          ...selectClientMessages(messages, 'public'),
          ...selectClientMessages(messages, 'playground'),
        }}
      >
        <ExampleMedia
          presentation="detail"
          example={{ ...sample, mediaType: 'audio', mediaUrl: '/assets/sample.mp3' }}
        />
      </NextIntlClientProvider>,
    );
    expect(screen.getByRole('button', { name: messages.workspace.play })).toBeVisible();
    expect(screen.getByLabelText(messages.workspace.position)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: messages.workspace.volume })).toBeInTheDocument();
    fireEvent.play(screen.getByLabelText(sample.alt ?? sample.title));
    expect(screen.getByRole('button', { name: messages.workspace.pause })).toBeVisible();
  },
);

test('text results preserve structured content and render HTML as inert text', () => {
  const [sample] = createModelPage('text').examples;
  const outputText = '{"title":"<img src=x onerror=alert(1)>"}';
  show({
    ...sample,
    mediaType: 'text',
    outputText,
    provenance: { kind: 'illustration', sourceLabel: 'OneAster editorial' },
  });
  expect(screen.getByRole('region', { name: 'Example output' })).toHaveTextContent(outputText);
  expect(screen.queryByRole('img')).not.toBeInTheDocument();
  expect(screen.getByText('Design example, not a measured output from this model.')).toBeVisible();
  expect(screen.getByText('OneAster editorial')).toBeVisible();
});

test('failed images expose a readable failure without removing provenance', () => {
  const [sample] = createModelPage().examples;
  show({
    ...sample,
    mediaType: 'image',
    mediaUrl: '/assets/model-pages/product-studio.webp',
    alt: 'Ivory bottle',
    provenance: { kind: 'illustration', sourceLabel: 'OneAster', sourceUrl: 'javascript:alert(1)' },
  });
  fireEvent.error(screen.getByRole('img', { name: 'Ivory bottle' }));
  expect(screen.queryByRole('img')).not.toBeInTheDocument();
  expect(screen.getByText('The media could not be loaded. Please retry.')).toBeVisible();
  expect(screen.queryByRole('link')).not.toBeInTheDocument();
});

test.each(['audio', 'text'] as const)(
  'selected %s example shows its description once in the case list and once in the output panel',
  (kind) => {
    const [sample] = createModelPage('text').examples;
    const description = 'An editorial sample for the selected use case.';
    render(
      <NextIntlClientProvider
        locale="en"
        timeZone="UTC"
        messages={{ cmsModel: modelPageMessages.en, catalog: { loadMore: 'Load more' } }}
      >
        <ModelExamples
          kind={kind}
          presentation="detail"
          fields={[]}
          examples={[
            { ...sample, prompt: '', description, mediaType: 'text', outputText: 'Result' },
          ]}
        />
      </NextIntlClientProvider>,
    );
    expect(screen.getAllByText(description)).toHaveLength(2);
  },
);
