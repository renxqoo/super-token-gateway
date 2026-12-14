import 'server-only';
import { parseContentOrigin } from './content-origin';

export function readContentOrigin() {
  const builtOrigin = process.env.ONEASTER_BUILT_CONTENT_ORIGIN;
  return parseContentOrigin(
    builtOrigin === undefined ? process.env.ONEASTER_CONTENT_ORIGIN : builtOrigin || undefined,
  );
}
