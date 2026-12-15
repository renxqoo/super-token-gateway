import { render, screen } from '@testing-library/react';
import { NextIntlClientProvider, useLocale, useMessages, useTranslations } from 'next-intl';
import { expect, test } from 'vitest';
import { ScopedMessagesProvider } from '../scoped-messages-provider';
import { selectClientMessages } from '../client-message-scope';
import { hasMessageNamespace } from '../message-contract';
import { testMessages } from '../testing/messages';
import { readPublishedTestMessages } from '../testing/published-messages';

function VisibleCopy({ namespace }: { namespace: 'site' | 'catalog' | 'billing' }) {
  const t = useTranslations(namespace);
  const locale = useLocale();
  const messages = useMessages();
  const key = namespace === 'catalog' || namespace === 'billing' ? 'title' : 'models';
  return (
    <p lang={locale} data-namespaces={Object.keys(messages).join(',')}>
      {t(key)}
    </p>
  );
}

test('route providers keep the root locale and shared labels while replacing route-specific messages', () => {
  const messages = readPublishedTestMessages('en');
  function Page({ consoleRoute }: { consoleRoute: boolean }) {
    return (
      <NextIntlClientProvider locale="en" messages={selectClientMessages(messages, 'root')}>
        <VisibleCopy namespace="site" />
        <ScopedMessagesProvider
          messages={selectClientMessages(messages, consoleRoute ? 'console' : 'public')}
        >
          <VisibleCopy namespace={consoleRoute ? 'billing' : 'catalog'} />
        </ScopedMessagesProvider>
      </NextIntlClientProvider>
    );
  }
  const view = render(<Page consoleRoute={false} />);
  const catalog = screen.getByText(messages.catalog.title);
  expect(catalog).toHaveAttribute('lang', 'en');
  expect(catalog.dataset.namespaces?.split(',')).not.toContain('billing');
  expect(catalog.dataset.namespaces?.split(',')).not.toContain('playground');
  expect(screen.getByText(messages.site.models)).toBeVisible();
  view.rerender(<Page consoleRoute />);
  expect(screen.getByText(messages.billing.title)).toBeVisible();
  expect(screen.getByText(messages.billing.title).dataset.namespaces?.split(',')).not.toContain(
    'playground',
  );
  expect(screen.getByText(messages.billing.title).dataset.namespaces?.split(',')).not.toContain(
    'creation',
  );
  const paymentLabels = selectClientMessages(messages, 'console').payments;
  expect(paymentLabels).toHaveProperty('orderDetails');
  expect(paymentLabels).not.toHaveProperty('previewEstimate');
  view.rerender(<Page consoleRoute={false} />);
  expect(screen.getByText(messages.catalog.title)).toBeVisible();
  expect(screen.queryByText(messages.billing.title)).not.toBeInTheDocument();
});

test('nested model and pricing routes add their UI messages without losing catalog labels', () => {
  const messages = readPublishedTestMessages('en');
  const root = selectClientMessages(messages, 'root');
  const publication = selectClientMessages(messages, 'public');
  const model = selectClientMessages(messages, 'playground');
  const pricing = selectClientMessages(messages, 'pricing');
  const auth = selectClientMessages(messages, 'auth');
  expect({ ...root, ...publication, ...model }).toMatchObject({
    site: messages.site,
    catalog: messages.catalog,
    cmsModel: messages.cmsModel,
    modelDetail: messages.modelDetail,
    modelSections: messages.modelSections,
    console: { keyPage: { close: messages.console.keyPage.close } },
  });
  expect({ ...root, ...publication, ...pricing }).toMatchObject({
    auth: messages.auth,
    catalog: messages.catalog,
    mediaStudio: messages.mediaStudio,
  });
  expect(auth.console).toEqual({
    profile: { passkey: messages.console.profile.passkey, title: messages.console.profile.title },
  });
  expect(Object.keys(auth).toSorted()).toEqual(['authPage', 'console', 'creation']);
  expect(auth.authPage).toEqual(messages.authPage);
  expect(pricing.pricingPage).toEqual(messages.pricingPage);
  expect(selectClientMessages(messages, 'blog').modelUX).toEqual(messages.modelUX);
  expect(publication.mediaStudio).toEqual({ title: { music: 'Music generation' } });
});

test('home message scope keeps only the keys consumed by homepage components', () => {
  const messages = readPublishedTestMessages('en');
  const home = selectClientMessages(messages, 'home');
  expect(home.homeDisplay).toEqual(messages.homeDisplay);
  expect(home.docs).toEqual({ copy: 'Copy' });
  expect(home.demo).toEqual({ titles: { close: messages.demo.titles.close } });
  expect(home.catalog).toMatchObject({
    viewDetails: messages.catalog.viewDetails,
    publishedCategories: messages.catalog.publishedCategories,
    publishedFilters: { output: messages.catalog.publishedFilters.output },
    sort: { featured: messages.catalog.sort.featured },
    directory: { perSecond: messages.catalog.directory.perSecond },
  });
  expect(home.catalog).not.toHaveProperty('title');
  expect(home.cmsModel).toMatchObject({
    apiDocumentation: messages.cmsModel.apiDocumentation,
  });
  expect(home.cmsModel).not.toHaveProperty('parameters');
  expect(home.cmsModel).not.toHaveProperty('ownPrice');
  expect(home.cmsModel).not.toHaveProperty('pricing');
  expect(home.home).toEqual({
    closingsection: messages.home.closingsection,
    herotitle: messages.home.herotitle,
    walkthrough: { openConsole: messages.home.walkthrough.openConsole },
  });
  expect(home.console).toEqual({ keyPage: { create: messages.console.keyPage.create } });
});

test.each(['de', 'en', 'es', 'fr', 'id', 'ja', 'ko', 'pt', 'ru', 'zh', 'zh-TW', 'ar'])(
  '%s includes complete team copy only in the console message scope',
  (locale) => {
    const messages = testMessages[locale];
    expect(hasMessageNamespace(selectClientMessages(messages, 'console'), 'teams')).toBe(true);
    expect(selectClientMessages(messages, 'root')).not.toHaveProperty('teams');
  },
);

function CopyLabel() {
  const t = useTranslations('cmsModel');
  return <p>{t('copied')}</p>;
}

test('billing keeps the localized copy confirmation after adding its checkout messages', () => {
  const messages = readPublishedTestMessages('en');
  render(
    <NextIntlClientProvider locale="en" messages={selectClientMessages(messages, 'console')}>
      <ScopedMessagesProvider messages={selectClientMessages(messages, 'consoleBilling')}>
        <CopyLabel />
      </ScopedMessagesProvider>
    </NextIntlClientProvider>,
  );
  expect(screen.getByText(messages.cmsModel.copied)).toBeVisible();
});
