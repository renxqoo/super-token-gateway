import { fireEvent, render, screen } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { expect, test, vi } from 'vitest';
import { ShowcaseAction } from '../showcase-action';
import { remixShowcaseFixture } from '../../models/testing';
import { creationMessages } from '../../../i18n/testing/creation-messages';
import { playgroundMessages } from '../../../i18n/testing/playground-messages';
import type { ImageCapabilities } from '../contract';
const capabilities: ImageCapabilities = {
  kind: 'image',
  modelId: 'image',
  text: true,
  references: 1,
  minPrompt: 1,
  maxPrompt: 1000,
  specifications: [{ resolution: '1K', aspectRatios: ['1:1'] }],
};
const showcase = remixShowcaseFixture({
  operation: 'image.generate',
  prompt: 'Image',
  settings: { resolution: '2K', aspectRatio: '1:1' },
  references: [],
});
test.each([undefined, capabilities])(
  'known unavailable or unconfirmed capabilities explain the limitation and only expose a read recheck',
  (current) => {
    const apply = vi.fn();
    const refresh = vi.fn();
    render(
      <NextIntlClientProvider
        locale="en"
        messages={{ ...playgroundMessages('en'), creation: creationMessages }}
      >
        <ShowcaseAction
          example={{ key: showcase.key, title: showcase.title, prompt: '', showcase }}
          capabilities={current}
          onApply={apply}
          onRefresh={refresh}
        />
      </NextIntlClientProvider>,
    );
    expect(screen.queryByRole('button', { name: 'Make something like this' })).toBeNull();
    expect(screen.getByRole('status')).toHaveTextContent(
      'This recipe cannot currently run with this model.',
    );
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(refresh).toHaveBeenCalledOnce();
    expect(apply).not.toHaveBeenCalled();
  },
);
