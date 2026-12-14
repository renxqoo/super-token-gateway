import { expect, test } from 'vitest';
import { requestLanguage } from '../request-language.server';

test('page path controls upstream language even when browser preference differs', () => {
  expect(
    requestLanguage(
      new Headers({
        'x-oneaster-request-path': '/sv-SE/models',
        'accept-language': 'en-US,en;q=0.9',
      }),
    ),
  ).toBe('sv-SE');
});

test('API request uses its explicit page language header', () => {
  expect(requestLanguage(new Headers({ 'accept-language': 'zh' }))).toBe('zh');
});

test('the assigned CMS route locale reaches upstream even for a language with a private-use extension', () => {
  expect(
    requestLanguage(
      new Headers({
        'x-oneaster-request-path': '/en-x-1/models',
        'x-next-intl-locale': 'en-x-1',
        'accept-language': 'en',
      }),
    ),
  ).toBe('en-x-1');
});
