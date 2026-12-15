import { isRecord } from '../lib/validation';
import {
  flattenMessages,
  validateNamespaces,
  hasMessageNamespace as hasNamespace,
  type NamespaceRule,
} from './message-validation';
import contract from './message-contract.json';
import site from './message-contract/site.json';
import auth from './message-contract/auth.json';
import catalog from './message-contract/catalog.json';
import demo from './message-contract/demo.json';
import docs from './message-contract/docs.json';
import modelUX from './message-contract/modelUX.json';
import homeDisplay from './message-contract/homeDisplay.json';
import modelSections from './message-contract/modelSections.json';
import home from './message-contract/home.json';
import console from './message-contract/console.json';
import analytics from './message-contract/analytics.json';
import billing from './message-contract/billing.json';
import modelDetail from './message-contract/modelDetail.json';
import studio from './message-contract/studio.json';
import mediaStudio from './message-contract/mediaStudio.json';
import cmsModel from './message-contract/cmsModel.json';
import payments from './message-contract/payments.json';
import keyCreation from './message-contract/keyCreation.json';
import support from './message-contract/support.json';
import teams from './message-contract/teams.json';
import playground from './message-contract/playground.json';
import pricingPage from './message-contract/pricingPage.json';
import aboutPage from './message-contract/aboutPage.json';
import authPage from './message-contract/authPage.json';
import blogPage from './message-contract/blogPage.json';
import creativeHub from './message-contract/creativeHub.json';
import cliMcp from './message-contract/cliMcp.json';
import codingAgents from './message-contract/codingAgents.json';
import consent from './message-contract/consent.json';
import headerMenu from './message-contract/headerMenu.json';
import siteFooter from './message-contract/siteFooter.json';
import consolePage from './message-contract/consolePage.json';
import studioPage from './message-contract/studioPage.json';
import chatStudio from './message-contract/chatStudio.json';
import audioStudio from './message-contract/audioStudio.json';
import workspace from './message-contract/workspace.json';
import creation from './message-contract/creation.json';
import type { AbstractIntlMessages } from 'next-intl';
import type english from './locale-bundles/en';

export type LocaleMessages = typeof english;
type PageCopy = Record<string, string>;
export type PublishedPageMessages = Record<
  | 'modelUX'
  | 'homeDisplay'
  | 'modelSections'
  | 'pricingPage'
  | 'aboutPage'
  | 'blogPage'
  | 'creativeHub'
  | 'cliMcp'
  | 'codingAgents'
  | 'headerMenu'
  | 'siteFooter'
  | 'consent'
  | 'studioPage'
  | 'chatStudio'
  | 'audioStudio'
  | 'workspace',
  PageCopy
> & {
  authPage: AbstractIntlMessages;
  consolePage: Record<
    'shell' | 'overview' | 'keys' | 'usage' | 'billing' | 'tools' | 'teams' | 'support',
    PageCopy
  >;
};
export type InterfaceMessages = AbstractIntlMessages;
export type PublishedLocaleMessages = LocaleMessages &
  PublishedPageMessages & {
    studio: AbstractIntlMessages;
    mediaStudio: AbstractIntlMessages;
    support: AbstractIntlMessages;
    teams: AbstractIntlMessages;
  };

const namespaces: Record<string, NamespaceRule> = {
  modelUX,
  homeDisplay,
  modelSections,
  pricingPage,
  aboutPage,
  authPage,
  blogPage,
  creativeHub,
  cliMcp,
  codingAgents,
  headerMenu,
  siteFooter,
  consent,
  consolePage,
  studioPage,
  chatStudio,
  audioStudio,
  workspace,
  creation,
  playground,
  support,
  teams,
  payments,
  keyCreation,
  site,
  auth,
  catalog,
  demo,
  docs,
  home,
  console,
  analytics,
  billing,
  modelDetail,
  studio,
  mediaStudio,
  cmsModel,
};
export function assertLocaleMessages(value: unknown): asserts value is PublishedLocaleMessages {
  validateNamespaces(value, contract.namespaces, namespaces);
}

export function assertInterfaceMessages(value: unknown): asserts value is InterfaceMessages {
  if (!isRecord(value)) throw new Error('Invalid message namespaces');
  flattenMessages(value, 16_000, true);
}

export function hasMessageNamespace(value: unknown, namespace: string): boolean {
  return hasNamespace(value, namespace, namespaces[namespace]);
}
