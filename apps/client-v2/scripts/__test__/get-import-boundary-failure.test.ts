import { resolve } from 'node:path';
import { expect, test } from 'vitest';
import { getImportBoundaryFailure } from '../get-import-boundary-failure';

const root = resolve('src');

test.each([
  ['modules/home/__test__/home-page.test.tsx', '@/modules/models/testing/pricing'],
  ['modules/auth/account-query-provider.tsx', '@/lib/query'],
  ['modules/playground/request-recovery.ts', '@/modules/console/analytics/cache'],
  ['modules/playground/creation-continuation.tsx', '@/modules/console/billing/cache'],
  ['app/[locale]/layout.tsx', '@/modules/playground/creation-continuation'],
  ['app/create/page.tsx', '@/modules/creation/server'],
  ['app/[locale]/(creation)/studio-page.tsx', '@/modules/creation/creation-screen'],
  ['app/[locale]/(site)/creative-hub/page.tsx', '@/modules/creation/creative-hub'],
  ['modules/creation/read-creation.server.ts', '@/modules/playground/server'],
  ['app/home-screen.tsx', '../modules/home/server'],
  ['app/home/page.tsx', '../../modules/home/server'],
  ['app/page.tsx', '@/modules/site/server'],
  ['app/home/page.tsx', '@/modules/home/server'],
  ['app/models/page.tsx', '@/modules/models/published/server'],
  ['app/api/playground/route.ts', '@/modules/playground/server'],
  ['app/auth/actions.ts', '../../modules/auth/server'],
  ['app/layout.tsx', '../modules/auth/server'],
  ['app/home-screen.tsx', '../modules/console/routes'],
  ['app/console/layout.tsx', '../../modules/console/account/index'],
  ['app/console/page.tsx', '../../modules/console/analytics/index'],
  ['app/console/billing/page.tsx', '../../../modules/console/billing/index'],
  ['app/console/support/page.tsx', '@/modules/console/support'],
  ['app/api/console/support/attachments/route.ts', '@/modules/console/support/server'],
  ['modules/console/support/support-detail-page.tsx', '@/modules/console/account'],
  ['modules/home/home-page.tsx', '../catalog/index'],
  ['modules/home/__test__/home-page.test.tsx', '../../catalog/messages'],
  ['modules/console/console-menu.tsx', './routes'],
  ['components/layout/site-frame.tsx', '@/modules/console/routes'],
  ['i18n/locale-bundles/en.ts', '../../modules/home/messages/en.json'],
  ['i18n/locale-bundles/zh-tw.ts', '../../modules/models/detail/messages/playground/zh-TW.json'],
  ['i18n/locale-bundles/zh.ts', '../../modules/console/analytics/messages/zh.json'],
  ['i18n/locale-bundles/ar.ts', '../../modules/console/billing/messages/ar.json'],
  ['i18n/locale-bundles/it.ts', '../../modules/home/messages/it.json'],
  ['i18n/locale-bundles/es-mx.ts', '../../modules/models/catalog/messages/es-MX.json'],
  ['app/page.tsx', '@/modules/models/detail/index'],
  ['modules/console/analytics/dashboard.tsx', '@/modules/console/billing/index'],
  ['modules/console/keys/key-row.tsx', '@/modules/console/account'],
])('explicit public entry permits %s importing %s', (file, specifier) => {
  expect(getImportBoundaryFailure(root, resolve(root, file), specifier)).toBeNull();
});

test.each([
  ['modules/home/__test__/home-page.test.tsx', '@/modules/models/testing/model-pricing'],
  ['app/create/page.tsx', '@/modules/creation/read-creation.server'],
  ['modules/creation/creation-screen.tsx', '@/modules/playground/media-workspace'],
  ['app/page.tsx', '@/modules/demo'],
  ['app/page.tsx', '@/modules/examples/index'],
  ['modules/home/home-page.tsx', '../demo/create-demo-store'],
  ['app/page.tsx', '@/modules/models/catalog'],
  ['app/home/page.tsx', '../../modules/home/read-home-showcase.server'],
  ['app/page.tsx', '@/modules/models/playground'],
  ['app/home-screen.tsx', '../modules/models/private/index'],
  ['app/home-screen.tsx', '../modules/console/domain/get-console-href'],
  ['app/home-screen.tsx', '../modules/console/analytics/token-activity-chart'],
  ['app/home-screen.tsx', '@/modules/console/analytics/internal/index'],
  ['app/console/support/page.tsx', '@/modules/console/support/create-support-service.server'],
  ['modules/console/analytics/dashboard.tsx', '@/modules/console/support/support-input'],
  ['modules/console/support/support-detail-page.tsx', '@/modules/console/billing/payment-contract'],
  ['modules/home/home-page.tsx', '../catalog/domain/index'],
  ['app/home-screen.tsx', '../modules/home/messages/en.json'],
  ['i18n/locale-bundles/en.ts', '../../modules/home/messages/zh.json'],
  ['i18n/locale-bundles/en.ts', '../../modules/home/internal/en.json'],
  ['i18n/locale-bundles/en.ts', '../../modules/console/keys/messages/en.json'],
  ['i18n/locale-bundles/en.ts', '../../modules/models/detail/messages/private/en.json'],
])('private module import remains rejected from %s through %s', (file, specifier) => {
  expect(getImportBoundaryFailure(root, resolve(root, file), specifier)).toBe(
    `Import bypasses public module entry: ${specifier}`,
  );
});

test('relative and alias imports cannot escape the source workspace', () => {
  expect(getImportBoundaryFailure(root, resolve(root, 'app/page.tsx'), '../../package.json')).toBe(
    'Import escapes source workspace: ../../package.json',
  );
  expect(getImportBoundaryFailure(root, resolve(root, 'app/page.tsx'), '@/../package.json')).toBe(
    'Import escapes source workspace: @/../package.json',
  );
  expect(getImportBoundaryFailure(root, resolve(root, 'app/page.tsx'), 'next/link')).toBeNull();
});

test.each([
  ['app/auth/auth-screen.tsx', '../../modules/auth'],
  ['components/layout/site-frame.tsx', '@/modules/auth'],
  ['modules/console/console-header.tsx', '../../modules/auth'],
  ['modules/auth/auth-page.tsx', './auth-form'],
  ['modules/auth/service/create-auth-service.server.ts', './create-auth-api.server'],
  ['modules/auth/server.ts', './service/next-auth-adapters.server'],
  ['modules/auth/service/next-auth-adapters.server.ts', 'next/headers'],
  ['modules/auth/service/next-auth-adapters.server.ts', 'react'],
  ['modules/auth/service/read-auth-config.server.ts', './auth-server-types'],
  ['modules/auth/__test__/auth-form.test.tsx', '../use-auth-form'],
  ['modules/auth/auth-account-menu.tsx', './store/use-auth'],
  ['modules/auth/provider.tsx', './call-auth-action'],
  ['app/[locale]/layout.tsx', '../../modules/auth/provider'],
  ['app/[locale]/layout.tsx', '../../modules/auth/account-query-provider'],
  ['app/[locale]/(site)/home-screen.tsx', '../../../modules/auth/session'],
  ['app/[locale]/(site)/__test__/published-pages.test.tsx', '../../../../modules/home/testing'],
  ['app/[locale]/layout.tsx', '../../modules/auth/account-session-storage-cleanup'],
  ['app/[locale]/(auth)/login/page.tsx', '../../../../modules/auth/screen/auth-screen'],
  ['app/[locale]/(auth)/register/page.tsx', '../../../../modules/auth/screen/auth-screen'],
  ['modules/console/console-header.tsx', '../auth/auth-account-menu'],
])('module entry or owned implementation is allowed from %s through %s', (file, specifier) => {
  expect(getImportBoundaryFailure(root, resolve(root, file), specifier)).toBeNull();
});

test.each([
  ['app/auth/actions.ts', '../../modules/auth/service/create-auth-service.server'],
  ['app/home-screen.tsx', '../modules/auth/store/use-auth'],
  ['app/home-screen.tsx', '../modules/auth/auth-page'],
  ['app/home-screen.tsx', '../modules/auth/auth-form'],
  ['components/layout/site-frame.tsx', '@/modules/auth/store/create-auth-store'],
  ['modules/console/console-header.tsx', '../../modules/auth/store/use-auth'],
  ['modules/console/page.tsx', '../auth/store/use-auth'],
  ['modules/auth/page.tsx', '../../features/auth/use-auth'],
  ['i18n/locale-bundles/en.ts', '../../modules/auth/messages/zh.json'],
  ['app/auth/auth-screen.tsx', '../../modules/auth/messages/en.json'],
  ['i18n/locale-bundles/custom.ts', '../../modules/auth/messages/en.json'],
  ['i18n/locale-bundles/en.ts', '../../modules/auth/messages/internal/en.json'],
])('private and retired auth paths stay rejected from %s through %s', (file, specifier) => {
  expect(getImportBoundaryFailure(root, resolve(root, file), specifier)).toBe(
    `Import bypasses public module entry: ${specifier}`,
  );
});

test.each([
  ['en', 'en'],
  ['zh-tw', 'zh-TW'],
])('locale bundle %s imports only its matching auth JSON %s', (bundle, locale) => {
  const file = resolve(root, `i18n/locale-bundles/${bundle}.ts`);
  expect(
    getImportBoundaryFailure(root, file, `../../modules/auth/messages/${locale}.json`),
  ).toBeNull();
  const wrong = locale === 'en' ? 'zh' : 'en';
  const specifier = `../../modules/auth/messages/${wrong}.json`;
  expect(getImportBoundaryFailure(root, file, specifier)).toBe(
    `Import bypasses public module entry: ${specifier}`,
  );
});

test.each(['../features/auth', '@/features/catalog/index', '../messages', '@/messages/zh-TW.json'])(
  'retired source root %s is rejected',
  (specifier) => {
    expect(getImportBoundaryFailure(root, resolve(root, 'app/page.tsx'), specifier)).toBe(
      `Import bypasses public module entry: ${specifier}`,
    );
  },
);

test.each([
  ['modules/auth/service/create-auth-api.server.ts', './create-auth-request.server'],
  ['modules/auth/service/create-auth-api.server.ts', '../auth-contract'],
  ['modules/auth/service/parse-auth-bundle.server.ts', './auth-value-guards.server'],
  ['modules/auth/service/create-auth-api.server.ts', '../../../lib/validation'],
  ['modules/auth/service/create-auth-api.server.ts', '@/lib/validation.ts'],
  ['modules/auth/service/create-auth-api.server.ts', 'server-only'],
  ['modules/auth/service/encrypt-login-password.server.ts', 'node:buffer'],
])('remote auth API permits its own protocol dependency from %s through %s', (file, specifier) => {
  expect(getImportBoundaryFailure(root, resolve(root, file), specifier)).toBeNull();
});

test.each([
  './create-auth-service.server',
  './create-session-cookie.server',
  './auth-server-types',
  './read-auth-config.server',
  '../server',
  '@/modules/auth/service/next-auth-adapters.server',
  '@/modules/auth/store/use-auth',
  '@/lib/i18n',
  '../../../lib/use-money-input',
  'next/headers',
  'next/cache',
  'react',
])('remote auth API rejects an outer BFF or framework dependency: %s', (specifier) => {
  expect(
    getImportBoundaryFailure(
      root,
      resolve(root, 'modules/auth/service/create-auth-api.server.ts'),
      specifier,
    ),
  ).toBe(`Auth API cannot depend on application runtime: ${specifier}`);
});

test.each([
  ['modules/auth/store/use-auth.ts', '../service/create-auth-api.server'],
  ['modules/auth/auth-form.tsx', '@/modules/auth/service/create-auth-request.server'],
  ['modules/auth/store/use-auth.ts', '../service/create-auth-service.server'],
  ['modules/auth/auth-form.tsx', './service/next-auth-adapters.server'],
  ['modules/auth/store/auth-provider.tsx', '../service/auth-server-types'],
])('client implementation %s cannot import service runtime %s', (file, specifier) => {
  expect(getImportBoundaryFailure(root, resolve(root, file), specifier)).toBe(
    `Auth client cannot import service runtime: ${specifier}`,
  );
});

test.each([
  [
    'modules/home/home-page.tsx',
    '@/app/home-screen',
    'Module cannot depend on route implementation',
  ],
  [
    'modules/models/catalog/catalog-page.tsx',
    '@/app/[locale]/(site)/models/read-catalog-state',
    'Module cannot depend on route implementation',
  ],
  [
    'lib/http/request.ts',
    '@/modules/auth/server',
    'Shared foundation cannot depend on business module',
  ],
  [
    'lib/query/query-provider.tsx',
    '@/modules/auth',
    'Shared foundation cannot depend on business module',
  ],
  [
    'modules/console/billing/wallet.ts',
    '@/lib/query/query-client',
    'Import bypasses public query entry',
  ],
  [
    'components/ui/button.tsx',
    '@/modules/auth',
    'Shared foundation cannot depend on business module',
  ],
  [
    'components/data-table/table.tsx',
    '@/modules/console',
    'Shared foundation cannot depend on business module',
  ],
  [
    'modules/console/analytics/dashboard-page.tsx',
    '@/modules/console/billing/billing-types',
    'Import bypasses public module entry',
  ],
  [
    'modules/console/keys/key-row.tsx',
    '@/modules/console/account/account-context',
    'Import bypasses public module entry',
  ],
  ['modules/auth/auth-page.tsx', '@/modules/console/routes', 'Auth cannot depend on console'],
])('ARCH-001 dependency direction is enforced for %s importing %s', (file, specifier, failure) => {
  expect(getImportBoundaryFailure(root, resolve(root, file), specifier)).toBe(
    `${failure}: ${specifier}`,
  );
});

test.each([
  [
    'lib/http/request.ts',
    '@/app/_actions/auth',
    'Shared foundation cannot depend on route implementation',
  ],
  [
    'modules/auth/auth-page.tsx',
    './testing/auth-fixtures.server',
    'Production source cannot depend on test implementation',
  ],
])(
  'ARCH-006 foundations and production sources cannot bypass ownership through %s',
  (file, specifier, failure) => {
    expect(getImportBoundaryFailure(root, resolve(root, file), specifier)).toBe(
      `${failure}: ${specifier}`,
    );
  },
);
