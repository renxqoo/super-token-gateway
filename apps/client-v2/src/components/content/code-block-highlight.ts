export type CodeTokenKind =
  | 'plain'
  | 'comment'
  | 'string'
  | 'keyword'
  | 'number'
  | 'type'
  | 'function'
  | 'property'
  | 'operator';

export interface CodeToken {
  kind: CodeTokenKind;
  value: string;
}

const PLAIN_LANGUAGES = new Set(['text', 'plaintext', 'txt']);
const HASH_COMMENT_LANGUAGES = new Set([
  'python',
  'py',
  'bash',
  'sh',
  'shell',
  'zsh',
  'ruby',
  'rb',
  'yaml',
  'yml',
  'toml',
  'dockerfile',
  'graphql',
  'php',
]);
const SQL_LANGUAGES = new Set(['sql', 'postgres', 'postgresql', 'mysql', 'sqlite']);
const MARKUP_LANGUAGES = new Set(['html', 'xml', 'svg', 'jsx', 'tsx']);

const EXACT_KEYWORDS = new Set([
  'abstract',
  'and',
  'as',
  'async',
  'await',
  'break',
  'case',
  'catch',
  'chan',
  'class',
  'const',
  'continue',
  'def',
  'default',
  'defer',
  'delete',
  'do',
  'elif',
  'else',
  'enum',
  'export',
  'extends',
  'false',
  'False',
  'finally',
  'fn',
  'for',
  'from',
  'func',
  'function',
  'go',
  'if',
  'impl',
  'implements',
  'import',
  'in',
  'instanceof',
  'interface',
  'is',
  'keyof',
  'lambda',
  'let',
  'match',
  'mod',
  'mut',
  'namespace',
  'new',
  'nil',
  'None',
  'not',
  'null',
  'of',
  'or',
  'override',
  'package',
  'pass',
  'private',
  'protected',
  'pub',
  'public',
  'readonly',
  'return',
  'select',
  'self',
  'static',
  'struct',
  'super',
  'switch',
  'this',
  'throw',
  'trait',
  'true',
  'True',
  'try',
  'type',
  'typeof',
  'undefined',
  'use',
  'var',
  'void',
  'where',
  'while',
  'with',
  'yield',
]);

const SQL_KEYWORDS = new Set([
  'ALTER',
  'AND',
  'AS',
  'ASC',
  'BY',
  'CREATE',
  'DELETE',
  'DESC',
  'DISTINCT',
  'DROP',
  'FROM',
  'GROUP',
  'HAVING',
  'IN',
  'INDEX',
  'INNER',
  'INSERT',
  'INTO',
  'IS',
  'JOIN',
  'LEFT',
  'LIMIT',
  'NOT',
  'NULL',
  'OFFSET',
  'ON',
  'OR',
  'ORDER',
  'PRIMARY',
  'RETURNING',
  'RIGHT',
  'SELECT',
  'SET',
  'TABLE',
  'UPDATE',
  'VALUES',
  'WHERE',
]);

function pushToken(tokens: CodeToken[], kind: CodeTokenKind, value: string) {
  if (value.length === 0) return;
  const last = tokens.at(-1);
  if (last?.kind === kind) {
    last.value += value;
    return;
  }
  tokens.push({ kind, value });
}

function diffLineKind(line: string): CodeTokenKind {
  if (line.startsWith('+++') || line.startsWith('---') || line.startsWith('diff '))
    return 'comment';
  if (line.startsWith('@@')) return 'function';
  if (line.startsWith('+')) return 'string';
  if (line.startsWith('-')) return 'keyword';
  return 'plain';
}

function tokenizeDiff(code: string): CodeToken[] {
  const tokens: CodeToken[] = [];
  const lines = code.split('\n');
  for (const [index, line] of lines.entries()) {
    const suffix = index < lines.length - 1 ? '\n' : '';
    pushToken(tokens, diffLineKind(line), `${line}${suffix}`);
  }
  return tokens;
}

function lineEnd(code: string, index: number): number {
  const nl = code.indexOf('\n', index);
  return nl === -1 ? code.length : nl;
}

function matchComment(code: string, index: number, lang: string): number {
  if (code.startsWith('/*', index)) {
    const end = code.indexOf('*/', index + 2);
    return end === -1 ? code.length : end + 2;
  }
  if (code.startsWith('//', index)) return lineEnd(code, index);
  if (code[index] === '#' && HASH_COMMENT_LANGUAGES.has(lang)) return lineEnd(code, index);
  if (code.startsWith('--', index) && SQL_LANGUAGES.has(lang)) return lineEnd(code, index);
  if (code.startsWith('<!--', index) && MARKUP_LANGUAGES.has(lang)) {
    const end = code.indexOf('-->', index + 4);
    return end === -1 ? code.length : end + 3;
  }
  return index;
}

function matchString(code: string, index: number): number {
  const quote = code[index];
  if (quote !== '"' && quote !== "'" && quote !== '`') return index;
  let cursor = index + 1;
  while (cursor < code.length) {
    const char = code[cursor];
    if (char === '\\') {
      cursor += 2;
      continue;
    }
    if (char === quote) return cursor + 1;
    if (char === '\n' && quote !== '`') return cursor;
    cursor += 1;
  }
  return code.length;
}

function classifyWord(word: string, rest: string, lang: string): CodeTokenKind {
  if (word.startsWith('@')) return 'property';
  if (EXACT_KEYWORDS.has(word)) return 'keyword';
  if (SQL_KEYWORDS.has(word) || (SQL_LANGUAGES.has(lang) && SQL_KEYWORDS.has(word.toUpperCase())))
    return 'keyword';
  if (/^\s*\(/.test(rest)) return 'function';
  if (/^\s*:/.test(rest)) return 'property';
  if (/^[A-Z][a-zA-Z0-9_]*$/.test(word) && /[a-z]/.test(word)) return 'type';
  return 'plain';
}

function nextToken(code: string, index: number, lang: string): CodeToken {
  const commentEnd = matchComment(code, index, lang);
  if (commentEnd > index) return { kind: 'comment', value: code.slice(index, commentEnd) };
  const stringEnd = matchString(code, index);
  if (stringEnd > index) {
    const value = code.slice(index, stringEnd);
    const kind = /^\s*:/.test(code.slice(stringEnd)) ? 'property' : 'string';
    return { kind, value };
  }
  const rest = code.slice(index);
  if (MARKUP_LANGUAGES.has(lang) && code[index] === '<') {
    const tag = /^<\/?[a-zA-Z][\w:-]*/.exec(rest)?.[0];
    if (tag) return { kind: 'type', value: tag };
  }
  const num = /^(?:0x[0-9a-f_]+|0b[01_]+|\d[\d_]*(?:\.[\d_]+)?(?:e[+-]?\d+)?)/i.exec(rest)?.[0];
  if (num) return { kind: 'number', value: num };
  const word = /^[@$]?[a-zA-Z_][\w$]*/.exec(rest)?.[0];
  if (word) return { kind: classifyWord(word, rest.slice(word.length), lang), value: word };
  return { kind: 'plain', value: code[index] ?? '' };
}

export function tokenizeCode(code: string, language?: string): CodeToken[] {
  if (code.length === 0) return [];
  const lang = (language ?? '').trim().toLowerCase();
  if (PLAIN_LANGUAGES.has(lang)) return [{ kind: 'plain', value: code }];
  if (lang === 'diff') return tokenizeDiff(code);
  const tokens: CodeToken[] = [];
  let index = 0;
  while (index < code.length) {
    const token = nextToken(code, index, lang);
    pushToken(tokens, token.kind, token.value);
    index += Math.max(1, token.value.length);
  }
  return tokens;
}
