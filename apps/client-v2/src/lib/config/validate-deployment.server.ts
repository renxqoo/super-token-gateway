import 'server-only';
import { assertSiteOrigin, readSiteOrigin } from './site-origin';
import { assertContentOrigin } from '../content/content-origin';
import { readContentOrigin } from '../content/server';

export function validateDeployment() {
  try {
    assertSiteOrigin(readSiteOrigin(), Reflect.get(process.env, 'ONEASTER_SITE_ORIGIN'));
  } catch {
    console.error('ONEASTER_SITE_ORIGIN must match the build configuration');
    process.exit(1);
  }
  try {
    assertContentOrigin(readContentOrigin(), Reflect.get(process.env, 'ONEASTER_CONTENT_ORIGIN'));
  } catch {
    console.error('ONEASTER_CONTENT_ORIGIN must match the build configuration');
    process.exit(1);
  }
}
