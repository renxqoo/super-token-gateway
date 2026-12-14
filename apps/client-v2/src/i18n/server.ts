import 'server-only';

export { getLanguagePublication } from './service/language-publication.server';
export { getPageInterface } from './service/page-interface.server';
export { RouteMessages } from './route-messages.server';
export { getLocaleMessages } from './get-locale-messages';
export {
  getInterfaceLanguages,
  getInterfaceMessages,
} from './service/interface-publication.server';
export type { LanguageDefinition, LanguagePublication } from './language-contract';

export { readInterface as getInterfacePublication } from './service/read-interface.server';
