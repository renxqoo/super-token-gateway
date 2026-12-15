import type { ProductionConfig } from './config';
import type { DockerRun } from './docker-types';

function assertHealth(status: number, body: unknown, key: string): void {
  if (
    status !== 200 ||
    typeof body !== 'object' ||
    body === null ||
    !(key in body) ||
    Reflect.get(body, key) !== true
  )
    throw new Error(`Client ${key} check must return HTTP 200 and ${key}=true`);
}

function assertOptionalReadiness(status: number, body: unknown): void {
  if (status === 503) {
    if (typeof body !== 'object' || body === null || Reflect.get(body, 'ready') !== false)
      throw new Error('Client readiness body must report ready=false while degraded');
    return;
  }
  assertHealth(status, body, 'ready');
}

function parseHealth(value: string): unknown {
  try {
    return JSON.parse(value);
  } catch {
    throw new Error('Client health response must contain valid JSON');
  }
}

export async function probeDockerHealth(config: ProductionConfig, run: DockerRun): Promise<void> {
  for (const path of ['/health/live', '/health/ready']) {
    const readiness = path.endsWith('ready');
    const response = await fetch(`http://127.0.0.1:${config.port}${path}`, {
      redirect: 'error',
      signal: AbortSignal.timeout(4000),
    });
    const key = readiness ? 'ready' : 'live';
    const localBody = parseHealth(await response.text());
    if (readiness) assertOptionalReadiness(response.status, localBody);
    else assertHealth(response.status, localBody, key);
    const output = await run([
      'curl',
      '--silent',
      '--show-error',
      '--noproxy',
      '*',
      '--max-time',
      '5',
      '--write-out',
      '\n%{http_code}',
      ...(readiness ? [] : ['--fail']),
      '--resolve',
      `${config.hostname}:443:127.0.0.1`,
      `${config.origin}${path}`,
    ]);
    const split = output.lastIndexOf('\n');
    const edgeBody = parseHealth(output.slice(0, split));
    if (readiness) assertOptionalReadiness(Number(output.slice(split + 1)), edgeBody);
    else assertHealth(Number(output.slice(split + 1)), edgeBody, key);
  }
}
