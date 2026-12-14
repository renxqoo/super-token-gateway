import type { CSSProperties } from 'react';
import { tokenizeCode } from './code-block-highlight';
import type { CodeTokenKind } from './code-block-highlight';
import type { CodeBlockTheme } from './public-rich-text';

export interface CodeBlockPalette {
  label: string;
  mode: 'light' | 'dark';
  bg: string;
  fg: string;
  headerBg: string;
  headerFg: string;
  border: string;
  tokens: Readonly<Record<Exclude<CodeTokenKind, 'plain'>, string>>;
}

export const codeBlockPalettes: Readonly<Record<CodeBlockTheme, CodeBlockPalette>> = {
  'github-light': {
    label: 'GitHub Light',
    mode: 'light',
    bg: '#ffffff',
    fg: '#24292f',
    headerBg: '#f6f8fa',
    headerFg: '#57606a',
    border: '#d0d7de',
    tokens: {
      comment: '#6e7781',
      string: '#0a3069',
      keyword: '#cf222e',
      number: '#0550ae',
      type: '#953800',
      function: '#8250df',
      property: '#0550ae',
      operator: '#cf222e',
    },
  },
  'github-dark': {
    label: 'GitHub Dark',
    mode: 'dark',
    bg: '#0d1117',
    fg: '#e6edf3',
    headerBg: '#161b22',
    headerFg: '#8b949e',
    border: '#30363d',
    tokens: {
      comment: '#8b949e',
      string: '#a5d6ff',
      keyword: '#ff7b72',
      number: '#79c0ff',
      type: '#ffa657',
      function: '#d2a8ff',
      property: '#79c0ff',
      operator: '#ff7b72',
    },
  },
  'one-dark': {
    label: 'One Dark',
    mode: 'dark',
    bg: '#282c34',
    fg: '#abb2bf',
    headerBg: '#21252b',
    headerFg: '#9da5b4',
    border: '#3e4451',
    tokens: {
      comment: '#7f848e',
      string: '#98c379',
      keyword: '#c678dd',
      number: '#d19a66',
      type: '#e5c07b',
      function: '#61afef',
      property: '#e06c75',
      operator: '#56b6c2',
    },
  },
  dracula: {
    label: 'Dracula',
    mode: 'dark',
    bg: '#282a36',
    fg: '#f8f8f2',
    headerBg: '#21222c',
    headerFg: '#bd93f9',
    border: '#44475a',
    tokens: {
      comment: '#6272a4',
      string: '#f1fa8c',
      keyword: '#ff79c6',
      number: '#bd93f9',
      type: '#8be9fd',
      function: '#50fa7b',
      property: '#8be9fd',
      operator: '#ff79c6',
    },
  },
  'tokyo-night': {
    label: 'Tokyo Night',
    mode: 'dark',
    bg: '#1a1b26',
    fg: '#c0caf5',
    headerBg: '#16161e',
    headerFg: '#7aa2f7',
    border: '#292e42',
    tokens: {
      comment: '#565f89',
      string: '#9ece6a',
      keyword: '#bb9af7',
      number: '#ff9e64',
      type: '#2ac3de',
      function: '#7aa2f7',
      property: '#73daca',
      operator: '#89ddff',
    },
  },
  nord: {
    label: 'Nord',
    mode: 'dark',
    bg: '#2e3440',
    fg: '#d8dee9',
    headerBg: '#272c36',
    headerFg: '#88c0d0',
    border: '#434c5e',
    tokens: {
      comment: '#616e88',
      string: '#a3be8c',
      keyword: '#81a1c1',
      number: '#b48ead',
      type: '#8fbcbb',
      function: '#88c0d0',
      property: '#d08770',
      operator: '#81a1c1',
    },
  },
  monokai: {
    label: 'Monokai',
    mode: 'dark',
    bg: '#272822',
    fg: '#f8f8f2',
    headerBg: '#1e1f1c',
    headerFg: '#a6e22e',
    border: '#3e3d32',
    tokens: {
      comment: '#75715e',
      string: '#e6db74',
      keyword: '#f92672',
      number: '#ae81ff',
      type: '#66d9ef',
      function: '#a6e22e',
      property: '#fd971f',
      operator: '#f92672',
    },
  },
  'solarized-light': {
    label: 'Solarized Light',
    mode: 'light',
    bg: '#fdf6e3',
    fg: '#586e75',
    headerBg: '#eee8d5',
    headerFg: '#657b83',
    border: '#d3cbb7',
    tokens: {
      comment: '#93a1a1',
      string: '#2aa198',
      keyword: '#859900',
      number: '#d33682',
      type: '#b58900',
      function: '#268bd2',
      property: '#cb4b16',
      operator: '#859900',
    },
  },
};

const ADAPTIVE_TOKEN_CLASSES: Readonly<Record<Exclude<CodeTokenKind, 'plain'>, string>> = {
  comment: 'text-muted-foreground italic',
  string: 'text-emerald-700 dark:text-emerald-400',
  keyword: 'text-purple-700 dark:text-purple-400',
  number: 'text-amber-700 dark:text-amber-400',
  type: 'text-cyan-700 dark:text-cyan-400',
  function: 'text-blue-700 dark:text-blue-400',
  property: 'text-sky-700 dark:text-sky-400',
  operator: 'text-rose-700 dark:text-rose-400',
};

export function codeBlockThemePalette(theme?: CodeBlockTheme): CodeBlockPalette | null {
  return theme ? codeBlockPalettes[theme] : null;
}

export function HighlightedCode({
  code,
  language,
  theme,
}: {
  code: string;
  language?: string;
  theme?: CodeBlockTheme;
}) {
  const palette = codeBlockThemePalette(theme);
  const tokens = tokenizeCode(code, language);
  return (
    <>
      {tokens.map((token, index) => {
        if (token.kind === 'plain') return token.value;
        if (palette) {
          const style: CSSProperties = {
            color: palette.tokens[token.kind],
            ...(token.kind === 'comment' ? { fontStyle: 'italic' } : {}),
          };
          return (
            <span key={index} style={style}>
              {token.value}
            </span>
          );
        }
        return (
          <span key={index} className={ADAPTIVE_TOKEN_CLASSES[token.kind]}>
            {token.value}
          </span>
        );
      })}
    </>
  );
}
