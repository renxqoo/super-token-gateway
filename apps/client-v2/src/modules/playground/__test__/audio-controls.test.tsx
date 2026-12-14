import { render, screen } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { expect, test, vi } from 'vitest';
import { playgroundMessages } from '../../../i18n/testing/playground-messages';
import { AudioControls } from '../audio-controls';
import { initialAudioDraft } from '../audio-draft';

test('regression: speech without published style support does not offer style instructions', () => {
  const capabilities = { operations: ['speech'] as const, fieldLimits: { voice: 128 } };
  const draft = initialAudioDraft(
    { id: 'speech-2.8-hd', slug: 'speech', name: 'Speech', locale: 'en' },
    { capabilities, voices: [] },
  );
  render(
    <NextIntlClientProvider locale="en" messages={playgroundMessages('en')}>
      <AudioControls
        operation="speech"
        capabilities={capabilities}
        voices={[]}
        draft={draft}
        update={vi.fn()}
        onFile={vi.fn()}
        invalid={false}
        onInvalid={vi.fn()}
      />
    </NextIntlClientProvider>,
  );
  expect(screen.queryByPlaceholderText('e.g. speak slowly and gently')).not.toBeInTheDocument();
});
