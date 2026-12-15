import { expect, test } from 'vitest';
import {
  isValidAuthUsername,
  isValidAuthPassword,
  isValidRegistrationUsername,
  isValidRegistrationPassword,
} from '../auth-credential-validation';

test.each(['a', 'a'.repeat(20), '😀'.repeat(20), ' user '])(
  'login preserves native username %s',
  (value) => expect(isValidAuthUsername(value)).toBe(true),
);
test.each([null, 7, '', ' ', 'a'.repeat(21), '😀'.repeat(21), 'a\n'])(
  'rejects invalid native username %j',
  (value) => expect(isValidAuthUsername(value)).toBe(false),
);
test.each(['a', ' '.repeat(128), '😀'.repeat(128)])(
  'accepts historical passwords within native character limits %s',
  (value) => expect(isValidAuthPassword(value)).toBe(true),
);
test.each([undefined, 1, '', 'a'.repeat(129), '😀'.repeat(129)])(
  'rejects invalid passwords %j',
  (value) => expect(isValidAuthPassword(value)).toBe(false),
);
test.each(['a', 'User01', '访客一号', '😀'.repeat(20), 'İAB'])(
  'registration preserves native username %s',
  (value) => expect(isValidRegistrationUsername(value)).toBe(true),
);
test.each(['12345678', '😀'.repeat(8), '😀'.repeat(128), 'a'.repeat(128)])(
  'registration accepts 8–128 characters %s',
  (value) => expect(isValidRegistrationPassword(value)).toBe(true),
);
test.each(['', ' ', ' reader ', 'reader\n', 'a'.repeat(21)])(
  'registration rejects invalid or padded username %j',
  (value) => expect(isValidRegistrationUsername(value)).toBe(false),
);
test.each(['short', '1234567', '😀'.repeat(7), '😀'.repeat(129)])(
  'registration rejects password outside native policy %s',
  (value) => expect(isValidRegistrationPassword(value)).toBe(false),
);
