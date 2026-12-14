import { AudioLines, Film, Image as ImageIcon, List, MessageSquare, RefreshCw } from 'lucide-react';

export const CLI_MCP_TOOLS = [
  {
    name: 'generate_image',
    cli: 'CLI oneaster image',
    desc: 'image',
    flags: '--model openai/gpt-image-2-2k --out ./hero.png',
    icon: ImageIcon,
    iconStyle: 'bg-[#e0f2fe] text-[#0e7490] dark:bg-surface-low dark:text-foreground',
  },
  {
    name: 'generate_video',
    cli: 'CLI oneaster video',
    desc: 'video',
    flags: '--duration 5s --res 1080p --out ./clip.mp4',
    icon: Film,
    iconStyle: 'bg-[#fef3c7] text-[#b45309] dark:bg-surface-low dark:text-foreground',
  },
  {
    name: 'generate_speech',
    cli: 'CLI oneaster audio',
    desc: 'speech',
    flags: '--voice narrator_hd --format mp3',
    icon: AudioLines,
    iconStyle: 'bg-[#d1fae5] text-[#047857] dark:bg-surface-low dark:text-foreground',
  },
  {
    name: 'chat_completion',
    cli: 'CLI oneaster ask',
    desc: 'chat',
    flags: 'echo "diff" | oneaster ask --model deepseek-v3',
    icon: MessageSquare,
    iconStyle: 'bg-surface-low text-foreground',
  },
  {
    name: 'list_models',
    cli: 'CLI oneaster models',
    desc: 'models',
    flags: 'oneaster models --category video --json',
    icon: List,
    iconStyle: 'bg-[#e0f2fe] text-[#0e7490] dark:bg-surface-low dark:text-foreground',
  },
  {
    name: 'poll_task_status',
    cli: 'CLI oneaster task',
    desc: 'poll',
    flags: 'oneaster task status task_sd25_98a4 --wait',
    icon: RefreshCw,
    iconStyle: 'bg-[#fef3c7] text-[#b45309] dark:bg-surface-low dark:text-foreground',
  },
] as const;

export const CLI_INSTALL_CLIENTS = [
  {
    id: 'cursor',
    label: 'Cursor',
    file: '.cursor/mcp.json',
    code: `{
  "mcpServers": {
    "oneaster": {
      "command": "npx",
      "args": ["-y", "@oneaster/mcp-server"],
      "env": {
        "ONEASTER_API_KEY": "\${ONEASTER_API_KEY}",
        "ONEASTER_BASE_URL": "https://api.oneaster.ai/v1"
      }
    }
  }
}`,
  },
  {
    id: 'claude-desktop',
    label: 'Claude Desktop',
    file: 'claude_desktop_config.json',
    code: `{
  "mcpServers": {
    "oneaster": {
      "command": "npx",
      "args": ["-y", "@oneaster/mcp-server", "--max-credits", "5.00"],
      "env": {
        "ONEASTER_API_KEY": "oa_live_your_key_here"
      }
    }
  }
}`,
  },
  {
    id: 'vscode',
    label: 'VS Code',
    file: '.vscode/mcp.json',
    code: `{
  "servers": {
    "oneaster": {
      "command": "npx",
      "args": ["-y", "@oneaster/mcp-server"],
      "env": {
        "ONEASTER_API_KEY": "\${env:ONEASTER_API_KEY}"
      }
    }
  }
}`,
  },
  {
    id: 'windsurf',
    label: 'Windsurf',
    file: '~/.codeium/windsurf/mcp_config.json',
    code: `{
  "mcpServers": {
    "oneaster": {
      "command": "npx",
      "args": ["-y", "@oneaster/mcp-server", "--max-credits", "10"],
      "env": {
        "ONEASTER_API_KEY": "\${ONEASTER_API_KEY}"
      }
    }
  }
}`,
  },
] as const;

export const CLI_GUARDRAILS = [
  { num: '01', accent: 'text-[#f59e0b]', title: 'limits', body: 'limitsBody' },
  { num: '02', accent: 'text-[#38bdf8]', title: 'async', body: 'asyncBody' },
  { num: '03', accent: 'text-[#10b981]', title: 'scope', body: 'scopeBody' },
  { num: '04', accent: 'text-[#f59e0b]', title: 'save', body: 'saveBody' },
] as const;

export const CLI_INSTALL = `npm install -g @oneaster/cli
export ONEASTER_API_KEY="oa_live_your_key_here"
oneaster models --category image`;
export const INDEX_COMMAND = 'curl -s https://oneaster.ai/llms.txt';
export const FULL_INDEX_COMMAND = 'curl -s https://oneaster.ai/llms-full.txt';
