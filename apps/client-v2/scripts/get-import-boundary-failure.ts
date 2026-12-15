import { relative, resolve, sep } from 'node:path';

const publicModuleEntries = new Set([
  'modules/auth/provider',
  'modules/auth/account-query-provider',
  'modules/auth/session',
  'modules/auth/account-session-storage-cleanup',
  'modules/auth/auth-account-menu',
  'modules/auth/screen/auth-screen',
  'modules/auth/screen/github-return',
  'modules/auth/server',
  'modules/model-content/server',
  'modules/model-content/testing',
  'modules/models/server',
  'modules/models/footer',
  'modules/models/home',
  'modules/models/showcase-schema',
  'modules/models/published/server',
  'modules/pricing/server',
  'modules/pricing/messages/index',
  'modules/models/testing',
  'modules/models/testing/pricing',
  'modules/site/server',
  'modules/site/navigation.server',
  'modules/announcements/server',
  'modules/agreements/server',
  'modules/agreements/testing',
  'modules/blog/server',
  'modules/blog/testing',
  'modules/blog/messages/index',
  'modules/site/testing',
  'modules/home/server',
  'modules/home/testing',
  'modules/playground/server',
  'modules/playground/creation-continuation',
  'modules/playground/text',
  'modules/playground/image',
  'modules/playground/video',
  'modules/playground/audio',
  'modules/playground/catalog/server',
  'modules/playground/testing',
  'modules/creation/server',
  'modules/creation/creation-screen',
  'modules/creation/creative-hub',
  'modules/models/detail',
  'modules/models/detail/index',
  'modules/console/keys/server',
  'modules/console/teams',
  'modules/console/teams/index',
  'modules/console/teams/shell',
  'modules/console/teams/server',
  'modules/console/analytics/server',
  'modules/console/billing/server',
  'modules/console/billing/testing',
  'modules/console/billing/testing/wallet-query',
  'modules/console/billing/testing/payment-query',
  'modules/console/billing/query',
  'modules/console/billing/cache',
  'modules/console/analytics/query',
  'modules/console/analytics/cache',
  'modules/console/account/query',
  'modules/console/support',
  'modules/console/support/index',
  'modules/console/support/server',
  'modules/console/support/testing',
  'modules/console/service/server',
  'modules/console/account',
  'modules/console/account/index',
  'modules/console/keys',
  'modules/console/keys/index',
  'modules/console/analytics',
  'modules/console/billing',
  'modules/console/analytics/messages',
  'modules/console/analytics/messages/index',
  'modules/console/billing/messages',
  'modules/console/billing/messages/index',
  'modules/models/catalog/messages',
  'modules/models/catalog/messages/index',
  'modules/models/detail/messages',
  'modules/models/detail/messages/index',
  'modules/console/routes',
  'modules/console/analytics/index',
  'modules/console/billing/index',
]);
const authApiSharedEntries = new Set([
  'modules/auth/auth-contract',
  'modules/auth/auth-credential-validation',
  'modules/auth/account-profile-contract',
  'modules/auth/service/auth-value-guards.server',
  'lib/validation',
  'lib/gateway-url',
  'lib/async',
  'lib/schedule-deadline',
]);
const authApiEntries = new Set([
  'modules/auth/service/create-auth-api.server',
  'modules/auth/service/create-auth-request.server',
  'modules/auth/service/parse-auth-bundle.server',
  'modules/auth/service/encrypt-login-password.server',
  'modules/auth/service/account-security-api.server',
]);
const localeName = '[a-zA-Z]{2,8}(?:-[a-zA-Z0-9]{1,8})*';
const localeBundleConsumer = new RegExp(`^i18n/locale-bundles/(${localeName})\\.ts$`);
const messageResource = new RegExp(
  `^modules/(?:[^/]+/messages|models/(?:catalog/messages|detail/messages(?:/(?:overview|integration|playground))?)|console/(?:analytics|billing)/messages)/(${localeName})\\.json$`,
);

export function getImportBoundaryFailure(root: string, file: string, specifier: string) {
  const owner = relative(root, file).split(sep).join('/');
  let target: string | null = null;
  if (specifier.startsWith('@/')) target = resolve(root, specifier.slice(2));
  else if (specifier.startsWith('.')) target = resolve(file, '..', specifier);
  if (!target) return getAuthApiFailure(owner, '', specifier);
  if (!target.startsWith(`${root}${sep}`)) return `Import escapes source workspace: ${specifier}`;
  const consumer = relative(root, target).split(sep).join('/');
  const apiFailure = getAuthApiFailure(owner, consumer, specifier);
  if (apiFailure) return apiFailure;
  if (/^(?:features|messages)(?:\/|$)/.test(consumer))
    return `Import bypasses public module entry: ${specifier}`;
  if (/^modules\/(?:examples(?:\/|$)|demo(?:$|\/(?!messages(?:\/|$))))/.test(consumer))
    return `Import bypasses public module entry: ${specifier}`;
  const directionFailure = getDirectionFailure(owner, consumer, specifier);
  return directionFailure ?? getModuleEntryFailure(owner, consumer, specifier);
}

function getModuleEntryFailure(owner: string, consumer: string, specifier: string) {
  const ownerSegments = owner.split('/');
  const targetSegments = consumer.split('/');
  const consoleDomain = /^modules\/console\/(account|keys|analytics|billing|support|teams)(?:\/|$)/;
  const targetDomain = consumer.match(consoleDomain)?.[1];
  const ownerDomain = owner.match(consoleDomain)?.[1];
  const crossModule =
    targetSegments[0] === 'modules' &&
    (ownerSegments[0] !== targetSegments[0] ||
      ownerSegments[1] !== targetSegments[1] ||
      ((targetDomain !== undefined || ownerDomain !== undefined) && targetDomain !== ownerDomain));
  if (!crossModule) return null;
  const modulePath = consumer.replace(/\.tsx?$/, '');
  const publicEntry = /^modules\/[^/]+(?:\/(?:index|messages))?$/.test(modulePath);
  const locale = owner.match(localeBundleConsumer)?.[1].toLowerCase();
  const translatedLocale = consumer.match(messageResource)?.[1].toLowerCase();
  if (publicEntry || publicModuleEntries.has(modulePath) || (locale && locale === translatedLocale))
    return null;
  return `Import bypasses public module entry: ${specifier}`;
}

function getAuthApiFailure(owner: string, consumer: string, specifier: string) {
  const apiOwner = authApiEntries.has(owner.replace(/\.tsx?$/, ''));
  if (apiOwner) {
    const ownDependency =
      consumer === '' ||
      authApiEntries.has(consumer.replace(/\.tsx?$/, '')) ||
      authApiSharedEntries.has(consumer.replace(/\.tsx?$/, ''));
    if (/^(?:next|react)(?:\/|$)/.test(specifier) || !ownDependency)
      return `Auth API cannot depend on application runtime: ${specifier}`;
  }
  if (
    consumer.startsWith('modules/auth/service/') &&
    owner.startsWith('modules/auth/') &&
    !owner.startsWith('modules/auth/service/') &&
    !/\.server\.tsx?$/.test(owner) &&
    !owner.includes('/__test__/') &&
    owner !== 'modules/auth/server.ts'
  )
    return `Auth client cannot import service runtime: ${specifier}`;
  return null;
}

function getDirectionFailure(owner: string, consumer: string, specifier: string) {
  if (
    consumer.startsWith('lib/query/') &&
    !owner.startsWith('lib/query/') &&
    !/^lib\/query\/index(?:\.ts)?$/.test(consumer)
  )
    return `Import bypasses public query entry: ${specifier}`;
  if (owner.startsWith('modules/') && consumer.startsWith('app/'))
    return `Module cannot depend on route implementation: ${specifier}`;
  if (
    /^(?:lib|components\/(?:ui|data-table|content))\//.test(owner) &&
    consumer.startsWith('modules/')
  )
    return `Shared foundation cannot depend on business module: ${specifier}`;
  if (/^(?:lib|components\/(?:ui|data-table|content))\//.test(owner) && consumer.startsWith('app/'))
    return `Shared foundation cannot depend on route implementation: ${specifier}`;
  if (
    !/(?:^|\/)(?:__test__|testing)\//.test(owner) &&
    /(?:^|\/)(?:__test__|testing)\//.test(consumer)
  )
    return `Production source cannot depend on test implementation: ${specifier}`;
  if (owner.startsWith('modules/auth/') && consumer.startsWith('modules/console/'))
    return `Auth cannot depend on console: ${specifier}`;
  return null;
}
