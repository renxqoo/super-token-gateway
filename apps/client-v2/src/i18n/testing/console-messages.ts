import payments0 from './resources/payments/en.json';
import keyCreation0 from './resources/keyCreation/en.json';
import payments1 from './resources/payments/zh.json';
import keyCreation1 from './resources/keyCreation/zh.json';
import payments2 from './resources/payments/zh-TW.json';
import keyCreation2 from './resources/keyCreation/zh-TW.json';
import payments3 from './resources/payments/ja.json';
import keyCreation3 from './resources/keyCreation/ja.json';
import payments4 from './resources/payments/ko.json';
import keyCreation4 from './resources/keyCreation/ko.json';
import payments5 from './resources/payments/de.json';
import keyCreation5 from './resources/keyCreation/de.json';
import payments6 from './resources/payments/fr.json';
import keyCreation6 from './resources/keyCreation/fr.json';
import payments7 from './resources/payments/es.json';
import keyCreation7 from './resources/keyCreation/es.json';
import payments8 from './resources/payments/pt.json';
import keyCreation8 from './resources/keyCreation/pt.json';
import payments9 from './resources/payments/ru.json';
import keyCreation9 from './resources/keyCreation/ru.json';
import payments10 from './resources/payments/ar.json';
import keyCreation10 from './resources/keyCreation/ar.json';
import payments11 from './resources/payments/id.json';
import keyCreation11 from './resources/keyCreation/id.json';

export const consoleMessages: Record<
  string,
  { payments: typeof payments0; keyCreation: typeof keyCreation0 }
> = {
  en: { payments: payments0, keyCreation: keyCreation0 },
  zh: { payments: payments1, keyCreation: keyCreation1 },
  'zh-TW': { payments: payments2, keyCreation: keyCreation2 },
  ja: { payments: payments3, keyCreation: keyCreation3 },
  ko: { payments: payments4, keyCreation: keyCreation4 },
  de: { payments: payments5, keyCreation: keyCreation5 },
  fr: { payments: payments6, keyCreation: keyCreation6 },
  es: { payments: payments7, keyCreation: keyCreation7 },
  pt: { payments: payments8, keyCreation: keyCreation8 },
  ru: { payments: payments9, keyCreation: keyCreation9 },
  ar: { payments: payments10, keyCreation: keyCreation10 },
  id: { payments: payments11, keyCreation: keyCreation11 },
};
