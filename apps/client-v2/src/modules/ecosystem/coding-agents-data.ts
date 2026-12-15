export interface CodingModelRow {
  slug: string;
  name: string;
  developer: string;
  modelId: string;
  rateLabel: string;
  standardRate: boolean;
  supportsChat: boolean;
  discountLabel: string | null;
}

export interface AgentPlatform {
  id: string;
  name: string;
  protocol: string;
  fileLabel: string;
  winFileLabel?: string;
  unixSnippet: string;
  winSnippet: string;
}

export const CODING_PLATFORMS: readonly AgentPlatform[] = [
  {
    id: 'claude',
    name: 'Claude Code',
    protocol: 'Anthropic Messages',
    fileLabel: 'Claude Code · ~/.zshrc',
    winFileLabel: 'Claude Code · PowerShell',
    unixSnippet: `export ANTHROPIC_BASE_URL="https://api.oneaster.ai"
export ANTHROPIC_AUTH_TOKEN="$ONEASTER_API_KEY"
claude --model claude-sonnet-4-6`,
    winSnippet: `$env:ANTHROPIC_BASE_URL="https://api.oneaster.ai"
$env:ANTHROPIC_AUTH_TOKEN="$env:ONEASTER_API_KEY"
claude --model claude-sonnet-4-6`,
  },
  {
    id: 'codex',
    name: 'OpenAI Codex',
    protocol: 'OpenAI Responses',
    fileLabel: '~/.codex/config.toml',
    winFileLabel: 'OpenAI Codex · PowerShell',
    unixSnippet: `model_provider = "oneaster"

[model_providers.oneaster]
name = "OneAster"
base_url = "https://api.oneaster.ai/v1"
env_key = "ONEASTER_API_KEY"
wire_api = "responses"`,
    winSnippet: `$env:ONEASTER_API_KEY="oa_live_your_key_here"
codex --config model_provider=oneaster`,
  },
  {
    id: 'cline',
    name: 'Cline & Roo Code',
    protocol: 'VS Code Extension',
    fileLabel: 'Cline Settings · OpenAI Compatible',
    unixSnippet: `{
  "apiProvider": "openai",
  "openAiBaseUrl": "https://api.oneaster.ai/v1",
  "openAiApiKey": "oa_live_your_key_here",
  "openAiModelId": "anthropic/claude-sonnet-4-6"
}`,
    winSnippet: `{
  "apiProvider": "openai",
  "openAiBaseUrl": "https://api.oneaster.ai/v1",
  "openAiApiKey": "oa_live_your_key_here",
  "openAiModelId": "anthropic/claude-sonnet-4-6"
}`,
  },
  {
    id: 'cursor',
    name: 'Cursor',
    protocol: 'Custom Base URL',
    fileLabel: 'Cursor Settings → Models',
    unixSnippet: `OpenAI API Key:      oa_live_your_key_here
Override Base URL:   https://api.oneaster.ai/v1
Custom Model IDs:    claude-sonnet-4-6, deepseek-v3`,
    winSnippet: `OpenAI API Key:      oa_live_your_key_here
Override Base URL:   https://api.oneaster.ai/v1
Custom Model IDs:    claude-sonnet-4-6, deepseek-v3`,
  },
  {
    id: 'openclaw',
    name: 'OpenClaw',
    protocol: 'YAML Provider',
    fileLabel: '.openclaw/config.yaml',
    winFileLabel: 'OpenClaw · PowerShell',
    unixSnippet: `providers:
  oneaster:
    type: openai
    base_url: https://api.oneaster.ai/v1
    api_key: \${ONEASTER_API_KEY}`,
    winSnippet: `$env:ONEASTER_API_KEY="oa_live_your_key_here"
openclaw run --provider oneaster`,
  },
  {
    id: 'aider',
    name: 'Aider',
    protocol: 'Terminal Agent',
    fileLabel: '.aider.conf.yml',
    winFileLabel: 'Aider · PowerShell',
    unixSnippet: `export OPENAI_API_BASE="https://api.oneaster.ai/v1"
export OPENAI_API_KEY="$ONEASTER_API_KEY"
aider --model openai/claude-sonnet-4-6`,
    winSnippet: `$env:OPENAI_API_BASE="https://api.oneaster.ai/v1"
$env:OPENAI_API_KEY="$env:ONEASTER_API_KEY"
aider --model openai/claude-sonnet-4-6`,
  },
];

export const CODING_CONFIG_CARDS = [
  {
    name: 'OpenAI Codex CLI',
    badge: 'OpenAI Responses',
    badgeTone: 'bg-secondary-container text-on-secondary-container',
    title: '~/.codex/config.toml',
    code: `[model_providers.oneaster]
base_url = "https://api.oneaster.ai/v1"
env_key = "ONEASTER_API_KEY"
wire_api = "responses"`,
  },
  {
    name: 'Cline & Roo Code',
    badge: 'VS Code Extension',
    badgeTone: 'bg-savings-surface text-savings-foreground',
    title: 'settings.json',
    code: `{
  "apiProvider": "openai",
  "openAiBaseUrl": "https://api.oneaster.ai/v1",
  "openAiApiKey": "oa_live_your_key_here"
}`,
  },
  {
    name: 'Cursor (Custom API Key)',
    badge: 'Custom Base URL',
    badgeTone: 'bg-warning-surface text-warning',
    title: 'Cursor → Models',
    code: `OpenAI API Key:    oa_live_your_key_here
Override Base URL: https://api.oneaster.ai/v1
Model ID:          claude-sonnet-4-6`,
  },
  {
    name: 'OpenClaw & Aider',
    badge: 'YAML / CLI',
    badgeTone: 'bg-surface-container text-foreground',
    title: '.aider.conf.yml',
    code: `openai-api-base: https://api.oneaster.ai/v1
openai-api-key: \${ONEASTER_API_KEY}
model: openai/claude-sonnet-4-6`,
  },
] as const;
