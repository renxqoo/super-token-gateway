import { expect, test } from 'vitest';
import { applicationAlerts } from '../../../e2e/real/application-alerts';

test('successful navigation announcements do not hide genuine application alerts', () => {
  const announcer = document.createElement('next-route-announcer');
  const announcement = document.createElement('div');
  announcement.setAttribute('role', 'alert');
  announcement.textContent = 'Dashboard';
  announcer.attachShadow({ mode: 'open' }).append(announcement);
  const error = document.createElement('p');
  error.setAttribute('role', 'alert');
  error.textContent = 'The account could not be loaded';
  const component = document.createElement('example-component');
  const componentError = error.cloneNode(true);
  if (!(componentError instanceof Element)) throw new Error('Expected an alert element');
  component.attachShadow({ mode: 'open' }).append(componentError);

  expect(applicationAlerts([announcement])).toEqual([]);
  expect(applicationAlerts([announcement, error, componentError])).toEqual([
    'The account could not be loaded',
    'The account could not be loaded',
  ]);
});
