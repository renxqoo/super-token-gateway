import en from './en.json';
import zh from './zh.json';
import zhTW from './zh-TW.json';
import ja from './ja.json';
import ko from './ko.json';
import de from './de.json';
import fr from './fr.json';
import es from './es.json';
import pt from './pt.json';
import ru from './ru.json';
import ar from './ar.json';
import id from './id.json';

export { en, zh };

export const messages = {
  en,
  zh,
  'zh-TW': zhTW,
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

export { messages as analyticsMessages } from '../analytics/messages';
export { messages as billingMessages } from '../billing/messages';
