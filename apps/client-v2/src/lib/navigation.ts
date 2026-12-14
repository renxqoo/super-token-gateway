import { createNavigation } from 'next-intl/navigation';
import { DEFAULT_LOCALE } from '../i18n/locale-registry';

export const { Link, usePathname, useRouter, getPathname, redirect } = createNavigation({
  defaultLocale: DEFAULT_LOCALE,
  localePrefix: 'as-needed',
  localeCookie: false,
});
