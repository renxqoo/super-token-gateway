import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, test } from 'vitest';
import { TestLocaleProvider } from '../../../i18n/testing/locale-provider';
import { CliMcpPage } from '../cli-mcp-page';

function start(locale: 'en' | 'zh' = 'en') {
  render(
    <TestLocaleProvider initialLocale={locale}>
      <CliMcpPage />
    </TestLocaleProvider>,
  );
  return userEvent.setup();
}

test('switching to CLI replaces the Cursor instructions and never suggests putting install or generation commands in a shell profile', async () => {
  const user = start();
  await user.click(screen.getByRole('button', { name: 'OneAster CLI (npm / bun)' }));
  expect(screen.queryByText(/Add OneAster MCP to Cursor/)).not.toBeInTheDocument();
  expect(screen.queryByText(/\.zshrc/)).not.toBeInTheDocument();
  expect(screen.getByText('Install OneAster CLI')).toBeVisible();
  expect(screen.getByRole('button', { name: 'Copy commands' })).toBeVisible();
  expect(screen.getByText(/npm install -g @oneaster\/cli/)).toBeVisible();
});

test('switching to the agent index removes the API key requirement and restores the selected MCP client on return', async () => {
  const user = start();
  await user.click(screen.getByRole('button', { name: 'VS Code' }));
  await user.click(screen.getByRole('button', { name: 'Agent Skill (/llms.txt)' }));
  expect(screen.queryByText('Create an API key with a budget cap')).not.toBeInTheDocument();
  expect(screen.getByText(/No API key is needed/)).toBeVisible();
  expect(screen.getByText(/curl -s https:\/\/oneaster.ai\/llms-full.txt/)).toBeVisible();
  await user.click(screen.getByRole('button', { name: 'Remote MCP Server' }));
  expect(screen.getByRole('button', { name: 'VS Code' })).toHaveAttribute('aria-pressed', 'true');
  expect(screen.getByText('Add OneAster MCP to VS Code')).toBeVisible();
});

test('workflow cards show both illustrations instead of reporting a completed download before running a tool', () => {
  start();
  expect(screen.getByRole('img', { name: /perfume bottle/i })).toBeVisible();
  expect(screen.getByRole('img', { name: /atrium/i })).toBeVisible();
  expect(screen.queryByText(/MP4 downloaded|✓ Saved/)).not.toBeInTheDocument();
});

test('the Chinese MCP guide localizes the setup controls while keeping commands in their original form', () => {
  start('zh');
  expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent(/[\u4e00-\u9fff]/);
  expect(screen.getByText('npx @oneaster/mcp-server')).toBeVisible();
  expect(screen.queryByRole('button', { name: 'Copy JSON' })).not.toBeInTheDocument();
});
