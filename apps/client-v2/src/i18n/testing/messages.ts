import { readPublishedTestMessages } from './published-messages';
import { consoleMessages } from './console-messages';
import en from '../locale-bundles/en';
import zh from '../locale-bundles/zh';
import zh_tw from '../locale-bundles/zh-tw';
import ja from '../locale-bundles/ja';
import ko from '../locale-bundles/ko';
import de from '../locale-bundles/de';
import fr from '../locale-bundles/fr';
import es from '../locale-bundles/es';
import pt from '../locale-bundles/pt';
import ru from '../locale-bundles/ru';
import ar from '../locale-bundles/ar';
import id from '../locale-bundles/id';
import supportEn from './resources/support/en.json';
import supportZh from './resources/support/zh.json';
import supportAr from './resources/support/ar.json';
import supportDe from './resources/support/de.json';
import supportFr from './resources/support/fr.json';

import teamsEn from './resources/teams/en.json';
import teamsZh from './resources/teams/zh.json';
import teamsDe from './resources/teams/de.json';
import teamsFr from './resources/teams/fr.json';
import teamsAr from './resources/teams/ar.json';

import teamsZhHant from './resources/teams/zh-Hant.json';
import teamsRu from './resources/teams/ru.json';
import teamsPt from './resources/teams/pt.json';
import teamsKo from './resources/teams/ko.json';
import teamsJa from './resources/teams/ja.json';
import teamsId from './resources/teams/id.json';
import teamsEs from './resources/teams/es.json';
const teamMessages: Record<string, typeof teamsEn> = {
  'zh-TW': teamsZhHant,
  ru: teamsRu,
  pt: teamsPt,
  ko: teamsKo,
  ja: teamsJa,
  id: teamsId,
  es: teamsEs,
  en: teamsEn,
  zh: teamsZh,
  de: teamsDe,
  fr: teamsFr,
  ar: teamsAr,
};

const supportMessages: Record<string, typeof supportEn> = {
  en: supportEn,
  zh: supportZh,
  ar: supportAr,
  de: supportDe,
  fr: supportFr,
};

const baseMessages: Record<string, typeof en> = {
  en,
  zh,
  'zh-TW': zh_tw,
  ja,
  ko,
  de,
  fr,
  es,
  pt,
  ru,
  ar,
  id,
};

export const testMessages = Object.fromEntries(
  Object.entries(baseMessages).map(([locale, messages]) => [
    locale,
    {
      ...readPublishedTestMessages(locale === 'zh-TW' ? 'zh-Hant' : locale),
      ...messages,
      ...consoleMessages[locale],
      support: supportMessages[locale] ?? supportEn,
      teams: teamMessages[locale] ?? teamsEn,
    },
  ]),
);
