export function googleTagId(environment: NodeJS.ProcessEnv) {
  if (environment.NODE_ENV !== 'production') return null;
  const id =
    environment.ONEASTER_GTM_ID ??
    (environment.ONEASTER_APP_ORIGIN === 'https://oneaster.ai' ? 'GTM-PKK8ZT9N' : '');
  return /^GTM-[A-Z0-9]+$/.test(id) ? id : null;
}
