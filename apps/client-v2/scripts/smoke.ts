import { runProcessSmoke } from './run-process-smoke';

for (const mode of ['development', 'production'] as const) await runProcessSmoke(mode);
