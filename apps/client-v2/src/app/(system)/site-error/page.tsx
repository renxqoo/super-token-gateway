import { headers } from 'next/headers';
import { SystemErrorPage } from '../../../components/content/system-error-page';
import { getSystemErrorLocale } from '../../../i18n/system-error-messages';
import { readSystemErrorRetryPath } from '../../../i18n/system-error-recovery';

export default async function SystemError() {
  const requestHeaders = await headers();
  return (
    <SystemErrorPage
      status={requestHeaders.get('x-oneaster-error-status') === '503' ? 503 : 404}
      locale={getSystemErrorLocale(requestHeaders.get('x-oneaster-error-locale'))}
      retryHref={
        readSystemErrorRetryPath(requestHeaders.get('x-oneaster-error-retry')) ?? undefined
      }
    />
  );
}
