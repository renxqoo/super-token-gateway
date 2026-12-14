import { createTranslator } from 'next-intl';

const messages = {
  en: {
    title: 'Website under construction',
    description: 'We’re getting things ready. Please check back soon.',
    backHome: 'Back to home',
    retry: 'Try again',
  },
  zh: {
    title: '网站建设中',
    description: '我们正在完善网站内容，敬请期待。',
    backHome: '返回首页',
    retry: '重新加载',
  },
  'zh-TW': {
    title: '網站建設中',
    description: '我們正在完善網站內容，敬請期待。',
    backHome: '返回首頁',
    retry: '重新載入',
  },
  ar: {
    title: 'الموقع قيد الإنشاء',
    description: 'نعمل على تجهيز محتوى الموقع. ترقّبوا المزيد قريبًا.',
    backHome: 'العودة للرئيسية',
    retry: 'إعادة المحاولة',
  },
  de: {
    title: 'Website im Aufbau',
    description: 'Wir bereiten die Inhalte unserer Website vor. Schau bald wieder vorbei.',
    backHome: 'Zur Startseite',
    retry: 'Erneut versuchen',
  },
  es: {
    title: 'Sitio web en construcción',
    description: 'Estamos preparando el contenido del sitio. Vuelve pronto.',
    backHome: 'Volver al inicio',
    retry: 'Reintentar',
  },
  fr: {
    title: 'Site en construction',
    description: 'Nous préparons le contenu du site. Revenez bientôt.',
    backHome: 'Retour à l’accueil',
    retry: 'Réessayer',
  },
  id: {
    title: 'Situs sedang dibangun',
    description: 'Kami sedang menyiapkan konten situs. Nantikan kehadirannya.',
    backHome: 'Kembali ke beranda',
    retry: 'Coba lagi',
  },
  ja: {
    title: 'サイト準備中',
    description: 'サイトのコンテンツを準備しています。公開までしばらくお待ちください。',
    backHome: 'ホームに戻る',
    retry: '再試行',
  },
  ko: {
    title: '웹사이트 준비 중',
    description: '웹사이트 콘텐츠를 준비하고 있습니다. 조금만 기다려 주세요.',
    backHome: '홈으로 돌아가기',
    retry: '다시 시도',
  },
  pt: {
    title: 'Site em construção',
    description: 'Estamos preparando o conteúdo do site. Volte em breve.',
    backHome: 'Voltar ao início',
    retry: 'Tentar novamente',
  },
  ru: {
    title: 'Сайт в разработке',
    description: 'Мы готовим содержимое сайта. Загляните к нам чуть позже.',
    backHome: 'На главную',
    retry: 'Повторить',
  },
};

export function getSystemErrorLocale(locale: string | null) {
  const candidate = locale?.toLowerCase();
  if (candidate === 'zh-tw' || candidate === 'zh-hant') return 'zh-TW';
  const language = candidate?.split('-')[0];
  return language && isSystemErrorLocale(language) ? language : 'en';
}

function isSystemErrorLocale(locale: string): locale is keyof typeof messages {
  return Object.hasOwn(messages, locale);
}

export function getSystemErrorTranslator(locale: string | null) {
  const language = getSystemErrorLocale(locale);
  return createTranslator({ locale: language, messages: messages[language] });
}
