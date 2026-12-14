import type { ReactNode } from 'react';
import { render } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { NavigationStateProvider } from '../../../../lib/navigation-state';
import { readPublishedTestMessages } from '../../../../i18n/testing/published-messages';

export function renderPricing(children: ReactNode) {
  return render(
    <NextIntlClientProvider locale="en" messages={readPublishedTestMessages('en')} timeZone="UTC">
      <NavigationStateProvider>{children}</NavigationStateProvider>
    </NextIntlClientProvider>,
  );
}
