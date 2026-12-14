import { testMessages } from './messages';
import en from './resources/playground/en.json';
import zh from './resources/playground/zh.json';
import traditional from './resources/playground/zh-Hant.json';
import ja from './resources/playground/ja.json';
import ko from './resources/playground/ko.json';
import de from './resources/playground/de.json';
import fr from './resources/playground/fr.json';
import es from './resources/playground/es.json';
import pt from './resources/playground/pt.json';
import ru from './resources/playground/ru.json';
import id from './resources/playground/id.json';
import ar from './resources/playground/ar.json';

const messages: Record<string, typeof en> = {
  en,
  zh,
  'zh-Hant': traditional,
  ja,
  ko,
  de,
  fr,
  es,
  pt,
  ru,
  id,
  ar,
};

export function playgroundMessages(locale: string) {
  if (!Object.hasOwn(messages, locale)) throw new Error('Unknown Playground test locale');
  const { studioPage, chatStudio, audioStudio, workspace } =
    testMessages[locale === 'zh-Hant' ? 'zh-TW' : locale];
  return { playground: messages[locale], studioPage, chatStudio, audioStudio, workspace };
}
