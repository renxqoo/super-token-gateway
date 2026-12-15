import type { InterfaceMessages } from './message-contract';

const namespaces = {
  root: ['site', 'auth', 'siteFooter', 'consent'],
  public: ['modelUX', 'catalog', 'cmsModel'],
  home: [],
  auth: ['creation', 'authPage'],
  blog: ['catalog', 'cmsModel', 'blogPage', 'modelUX'],
  cliMcp: ['cliMcp'],
  codingAgents: ['codingAgents'],
  console: ['consolePage', 'console', 'analytics', 'billing', 'teams'],
  consoleKeys: ['keyCreation', 'cmsModel', 'docs'],
  consoleBilling: ['payments', 'creation'],
  consoleOrders: ['payments'],
  consoleSupport: ['support'],
  playground: [
    'modelUX',
    'modelSections',
    'studioPage',
    'audioStudio',
    'chatStudio',
    'workspace',
    'demo',
    'docs',
    'modelDetail',
    'studio',
    'mediaStudio',
    'playground',
    'creation',
  ],
  creation: [
    'modelUX',
    'creativeHub',
    'studioPage',
    'audioStudio',
    'chatStudio',
    'workspace',
    'catalog',
    'cmsModel',
    'demo',
    'docs',
    'modelDetail',
    'studio',
    'mediaStudio',
    'playground',
    'creation',
  ],
  pricing: ['modelUX', 'pricingPage', 'catalog', 'cmsModel', 'modelDetail', 'mediaStudio'],
} satisfies Record<string, readonly string[]>;

export type ClientMessageScope = keyof typeof namespaces;

const consoleLabels: Record<string, readonly string[]> = {
  cmsModel: ['apiDocumentation', 'readDocs', 'copied', 'copyFailed'],
  docs: ['copy'],
  support: ['title', 'manageTickets', 'newTicket'],
  payments: [
    'orders',
    'orderDetails',
    'id',
    'method',
    'quote',
    'credits',
    'state',
    'created',
    'paidAt',
  ],
};

const homeCatalogKeys = [
  'viewDetails',
  'publishedCategories',
  'loadingMore',
  'input',
  'output',
  'publishedTasks',
  'allModels',
  'view',
] as const;

const homeCmsModelKeys = [
  'previewNotice',
  'exitPreview',
  'previewRevocationUnconfirmed',
  'noContent',
  'mediaUnavailable',
  'exampleVerifiedOutput',
  'exampleIllustration',
  'examples',
  'samplePrompt',
  'exampleOutput',
  'listPrice',
  'unitCredit',
  'unitToken',
  'unitImage',
  'unitSecond',
  'apiRequestExamples',
  'apiDocumentation',
  'language',
  'apiCopyCode',
  'copied',
  'copyFailed',
] as const;

export function selectClientMessages(messages: InterfaceMessages, scope: ClientMessageScope) {
  if (scope === 'home') return selectHomeMessages(messages);
  const allowed: readonly string[] = namespaces[scope];
  const selected = Object.fromEntries(
    Object.entries(messages).filter(([namespace]) => allowed.includes(namespace)),
  );
  if (scope === 'root') Object.assign(selected, selectHeaderLabels(messages));
  const { console } = messages;
  if (
    (scope === 'playground' || scope === 'creation') &&
    console &&
    typeof console === 'object' &&
    console.keyPage
  )
    selected.console = { keyPage: console.keyPage };
  const model = messages.cmsModel;
  if (scope === 'consoleBilling' && model && typeof model === 'object' && model.stepValue)
    selected.cmsModel = pickKeys(model, ['stepValue', 'copied']);
  if (scope === 'public') Object.assign(selected, selectCatalogLabels(messages));
  if (scope === 'auth') Object.assign(selected, selectAuthPasskeyLabel(console));
  if (scope === 'console') Object.assign(selected, pickNamespaceKeys(messages, consoleLabels));
  return selected;
}

function selectHeaderLabels(messages: InterfaceMessages) {
  const categories = nestedObject(messages.catalog, 'publishedCategories');
  const directory = nestedObject(messages.catalog, 'allModels');
  const headerMenu = {
    ...pickKeys(categories, ['text', 'image', 'video', 'audio']),
    ...(typeof directory === 'string' && { directory }),
    ...pickKeys(messages.cmsModel, ['copied']),
    ...(typeof messages.headerMenu === 'object' && messages.headerMenu),
  };
  return Object.keys(headerMenu).length > 0 ? { headerMenu } : {};
}

function selectHomeMessages(messages: InterfaceMessages) {
  const result: InterfaceMessages = {};
  if (messages.modelUX) result.modelUX = messages.modelUX;
  if (messages.docs) result.docs = pickKeys(messages.docs, ['copy']);
  if (messages.homeDisplay) result.homeDisplay = messages.homeDisplay;
  const titles = pickKeys(nestedObject(messages.demo, 'titles'), ['close']);
  if (Object.keys(titles).length > 0) result.demo = { titles };
  const catalog = pickKeys(messages.catalog, homeCatalogKeys);
  const filters = pickKeys(nestedObject(messages.catalog, 'publishedFilters'), ['output']);
  const sort = pickKeys(nestedObject(messages.catalog, 'sort'), ['featured']);
  const directory = pickKeys(nestedObject(messages.catalog, 'directory'), ['perSecond']);
  if (Object.keys(filters).length > 0) catalog.publishedFilters = filters;
  if (Object.keys(sort).length > 0) catalog.sort = sort;
  if (Object.keys(directory).length > 0) catalog.directory = directory;
  if (Object.keys(catalog).length > 0) result.catalog = catalog;
  const cmsModel = pickKeys(messages.cmsModel, homeCmsModelKeys);
  if (Object.keys(cmsModel).length > 0) result.cmsModel = cmsModel;
  const home = pickKeys(messages.home, ['closingsection', 'herotitle']);
  const walkthrough = pickKeys(nestedObject(messages.home, 'walkthrough'), ['openConsole']);
  if (Object.keys(walkthrough).length > 0) home.walkthrough = walkthrough;
  if (Object.keys(home).length > 0) result.home = home;
  const keyPage = pickKeys(nestedObject(messages.console, 'keyPage'), ['create']);
  if (Object.keys(keyPage).length > 0) result.console = { keyPage };
  return result;
}

function pickNamespaceKeys(messages: InterfaceMessages, spec: Record<string, readonly string[]>) {
  const picked: InterfaceMessages = {};
  for (const [namespace, keys] of Object.entries(spec)) {
    const entry = pickKeys(messages[namespace], keys);
    if (Object.keys(entry).length > 0) picked[namespace] = entry;
  }
  return picked;
}

function pickKeys(source: InterfaceMessages[string], keys: readonly string[]): InterfaceMessages {
  if (!source || typeof source !== 'object') return {};
  return Object.fromEntries(Object.entries(source).filter(([key]) => keys.includes(key)));
}

function nestedObject(source: InterfaceMessages[string], key: string) {
  if (!source || typeof source !== 'object') return {};
  return source[key];
}

function selectAuthPasskeyLabel(console: InterfaceMessages[string]) {
  if (!console || typeof console !== 'object') return {};
  const { profile } = console;
  if (!profile || typeof profile !== 'object') return {};
  const { passkey, title } = profile;
  return {
    console: {
      profile: {
        ...(typeof passkey === 'string' ? { passkey } : {}),
        ...(typeof title === 'string' ? { title } : {}),
      },
    },
  };
}

function selectCatalogLabels(messages: InterfaceMessages) {
  const selected: InterfaceMessages = {};
  if (messages.mediaStudio)
    selected.mediaStudio = {
      title: pickKeys(nestedObject(messages.mediaStudio, 'title'), ['music']),
    };
  if (messages.homeDisplay) selected.homeDisplay = pickKeys(messages.homeDisplay, ['tryModel']);

  return selected;
}
