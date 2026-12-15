import { fireEvent, render, screen, within } from '@testing-library/react';
import { expect, test } from 'vitest';
import { HomeTestProvider } from './home-test-provider';
import { HomeUiProvider } from '../home-ui-provider';
import { publishedHomeFixture } from '../testing';
import { HomeApi } from '../home-api';
import { ConsoleEntryContext } from '../../site';

test('the independent examples link returns guests to key management after login', () => {
  render(
    <HomeTestProvider>
      <ConsoleEntryContext value>
        <HomeUiProvider>
          <HomeApi
            home={{
              apiExamples: {
                ...publishedHomeFixture().apiExamples,
                title: 'Request examples',
                primaryLink: {
                  kind: 'action',
                  action: 'console',
                  section: 'keys',
                  label: 'Create a key',
                },
              },
            }}
            examples={[
              {
                medium: 'text',
                name: 'Published model',
                state: 'ready',
                examples: [{ key: 'curl', language: 'bash', code: 'sample', requirements: [] }],
              },
            ]}
          />
        </HomeUiProvider>
      </ConsoleEntryContext>
    </HomeTestProvider>,
  );
  expect(screen.getByRole('link', { name: 'Create a key' })).toHaveAttribute(
    'href',
    '/login?next=%2Fconsole%2Fkeys',
  );
});

test('cURL and SDK examples are usable without selecting a step and keep setup tied to the language', () => {
  render(
    <HomeTestProvider>
      <HomeUiProvider>
        <HomeApi
          home={{
            apiExamples: { ...publishedHomeFixture().apiExamples, title: 'Request examples' },
          }}
          examples={[
            {
              medium: 'text',
              name: 'Published model',
              state: 'ready',
              examples: [
                {
                  key: 'python',
                  language: 'python',
                  code: 'published Python request',
                  requirements: ['Install the SDK'],
                },
                {
                  key: 'curl',
                  language: 'bash',
                  code: 'published curl request',
                  requirements: ['Bash and jq'],
                },
              ],
            },
          ]}
        />
      </HomeUiProvider>
    </HomeTestProvider>,
  );
  const panel = within(screen.getByRole('region', { name: 'Request examples' }));
  expect(panel.getByRole('button', { name: 'cURL' })).toHaveAttribute('aria-pressed', 'true');
  expect(panel.getByText('published curl request')).toBeVisible();
  fireEvent.click(panel.getByRole('button', { name: 'Python' }));
  expect(panel.getByText('published Python request')).toBeVisible();
  fireEvent.click(panel.getByText('Setup requirements'));
  expect(panel.getByText('Install the SDK')).toBeVisible();
  expect(panel.queryByText('Bash and jq')).not.toBeInTheDocument();
  expect(screen.getAllByRole('button', { name: 'Copy code' })).toHaveLength(1);
});

test('unconfigured and empty modalities have no button and only published code is shown', () => {
  render(
    <HomeTestProvider>
      <HomeUiProvider>
        <HomeApi
          home={{
            apiExamples: { ...publishedHomeFixture().apiExamples, title: 'Request examples' },
          }}
          examples={[
            {
              medium: 'text',
              name: 'Text',
              state: 'ready',
              examples: [{ key: 'curl', language: 'bash', code: 'text example', requirements: [] }],
            },
            { medium: 'video', name: null, state: 'empty', examples: [] },
            { medium: 'audio', name: 'Withdrawn example', state: 'empty', examples: [] },
          ]}
        />
      </HomeUiProvider>
    </HomeTestProvider>,
  );
  const panel = within(screen.getByRole('region', { name: 'Request examples' }));
  expect(panel.getByText('text example')).toBeVisible();
  expect(panel.queryByRole('button', { name: 'Video' })).not.toBeInTheDocument();
  expect(panel.queryByRole('button', { name: 'Audio' })).not.toBeInTheDocument();
  expect(panel.getByRole('button', { name: 'Text' })).toHaveAttribute('aria-pressed', 'true');
  expect(panel.getByRole('button', { name: 'Copy code' })).toBeVisible();
});

test('an empty API selection leaves no title, controls or placeholder', () => {
  const { container } = render(
    <HomeTestProvider>
      <HomeUiProvider>
        <HomeApi home={publishedHomeFixture()} examples={[]} />
      </HomeUiProvider>
    </HomeTestProvider>,
  );
  expect(container).toBeEmptyDOMElement();
});
