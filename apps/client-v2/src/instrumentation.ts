export async function register() {
  if (process.env.NEXT_RUNTIME === 'nodejs') {
    const { validateDeployment } = await import('./lib/config/validate-deployment.server');
    validateDeployment();
    const { schedulePublicCacheWarmup } = await import('./app/_cache/warmup-public-cache.server');
    schedulePublicCacheWarmup();
  }
}
