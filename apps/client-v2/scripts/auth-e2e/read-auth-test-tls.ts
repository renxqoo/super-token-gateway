import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

export function readAuthTestTls() {
  const certificate = resolve('e2e/support/tls/local-test-cert.pem');
  return {
    certificate,
    options: {
      key: readFileSync(resolve('e2e/support/tls/local-test-key.pem')),
      cert: readFileSync(certificate),
    },
  };
}
