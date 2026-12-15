import { render, screen, within } from '@testing-library/react';
import { expect, test } from 'vitest';
import { AuthPage } from '../auth-page';
import { AuthTestProvider } from './auth-test-provider';
import { createFormProps, siteStatus } from './auth-ui-test-fixtures';

test('the supplied account switch link preserves an already validated return target', () => {
  render(
    <AuthTestProvider>
      <AuthPage
        mode="login"
        {...createFormProps()}
        siteStatus={{ ok: true, data: siteStatus }}
        switchHref="/register?next=%2Fconsole%2Fkeys"
      />
    </AuthTestProvider>,
  );
  expect(screen.getByRole('link', { name: 'Create an account' })).toHaveAttribute(
    'href',
    '/register?next=%2Fconsole%2Fkeys',
  );
});

test('login page renders live showcase pricing rows without fabricating fallback prices', () => {
  const view = render(
    <AuthTestProvider>
      <AuthPage
        mode="login"
        {...createFormProps()}
        siteStatus={{ ok: true, data: siteStatus }}
        showcaseRates={[
          { id: 'img', label: 'GPT Image 2 · 2K', price: '$0.05 / img', discount: '-88.3%' },
          { id: 'vid', label: 'Grok Imagine Video 1.5', price: '$0.012 / sec', discount: '-85.0%' },
        ]}
      />
    </AuthTestProvider>,
  );
  const aside = view.container.querySelector('aside');
  if (!aside) throw new Error('Expected auth showcase aside');
  expect(within(aside).getByText('50+ Leading Models · One Unified Console')).toBeInTheDocument();
  expect(within(aside).getByText('GPT Image 2 · 2K')).toBeInTheDocument();
  expect(within(aside).getByText('$0.05 / img')).toBeInTheDocument();
  expect(within(aside).getByText('-88.3%')).toBeInTheDocument();
  expect(within(aside).queryByText('OpenAI SDK')).not.toBeInTheDocument();

  view.rerender(
    <AuthTestProvider>
      <AuthPage
        mode="login"
        {...createFormProps()}
        siteStatus={{ ok: true, data: siteStatus }}
        showcaseRates={[]}
      />
    </AuthTestProvider>,
  );
  expect(within(aside).getByText('OpenAI SDK')).toBeInTheDocument();
  expect(within(aside).queryByText('$0.05 / img')).not.toBeInTheDocument();
});

test('register page renders localized workspace checklist, field hints, and legal agreement links', () => {
  render(
    <AuthTestProvider locale="en">
      <AuthPage
        mode="register"
        {...createFormProps()}
        siteStatus={{ ok: true, data: { ...siteStatus, emailVerificationRequired: true } }}
        switchHref="/login?next=%2Fconsole"
      />
    </AuthTestProvider>,
  );
  expect(
    screen.getByText('Create your OneAster developer account in under a minute.'),
  ).toBeVisible();
  expect(screen.getByText('1–20 chars')).toBeVisible();
  expect(screen.getByText('8–128 chars')).toBeVisible();
  expect(screen.getByPlaceholderText('6-character code')).toBeVisible();
  expect(screen.getByText('Pay-as-you-go Credits · Never Expire')).toBeInTheDocument();
  expect(screen.getByText('50+ frontier LLM, image, video & audio models')).toBeInTheDocument();
  const termsLinks = screen.getAllByRole('link', { name: 'Terms' });
  const privacyLinks = screen.getAllByRole('link', { name: 'Privacy' });
  expect(termsLinks).toHaveLength(2);
  expect(privacyLinks).toHaveLength(2);
  for (const link of termsLinks) expect(link).toHaveAttribute('href', '/legal/terms');
  for (const link of privacyLinks) expect(link).toHaveAttribute('href', '/legal/privacy');
});

test('chinese locale renders translated auth page subtitles, legal links, and showcase copy', () => {
  render(
    <AuthTestProvider locale="zh">
      <AuthPage
        mode="register"
        {...createFormProps()}
        siteStatus={{ ok: true, data: siteStatus }}
      />
    </AuthTestProvider>,
  );
  expect(screen.getByText('不到一分钟即可创建你的 OneAster 开发者账户。')).toBeVisible();
  expect(screen.getByText('1–20 字符')).toBeVisible();
  expect(screen.getByText('8–128 字符')).toBeVisible();
  expect(screen.getByText('按量计费余额 · 永不过期')).toBeInTheDocument();
  expect(screen.getAllByRole('link', { name: '条款' })).toHaveLength(2);
  expect(screen.getAllByRole('link', { name: '隐私' })).toHaveLength(2);
});
