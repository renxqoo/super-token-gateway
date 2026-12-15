import { parse, TYPE, type MessageFormatElement } from '@formatjs/icu-messageformat-parser';
import { isRecord } from '../lib/validation';

interface MessageRule {
  parameters: Record<string, readonly string[]>;
  richTags: readonly string[];
}

export interface NamespaceRule {
  keys: readonly string[];
  parameters: Record<string, Record<string, readonly string[]>>;
  richTags: Record<string, readonly string[]>;
}

const forbiddenKeys = new Set(['__proto__', 'prototype', 'constructor']);
const validatedNamespaces = new WeakMap<object, WeakMap<NamespaceRule, boolean>>();

export function hasMessageNamespace(
  value: unknown,
  namespace: string,
  rule: NamespaceRule | undefined,
): boolean {
  if (!rule || !isRecord(value) || !Object.hasOwn(value, namespace)) return false;
  const target = value[namespace];
  if (isRecord(target)) {
    const cached = validatedNamespaces.get(target)?.get(rule);
    if (cached !== undefined) return cached;
  }
  let valid = false;
  try {
    validateNamespaces({ [namespace]: target }, [namespace], { [namespace]: rule });
    valid = true;
  } catch {
    valid = false;
  }
  if (isRecord(target)) {
    let rules = validatedNamespaces.get(target);
    if (!rules) {
      rules = new WeakMap();
      validatedNamespaces.set(target, rules);
    }
    rules.set(rule, valid);
  }
  return valid;
}

export function validateNamespaces(
  value: unknown,
  requiredNamespaces: readonly string[],
  namespaces: Record<string, NamespaceRule>,
) {
  if (!isRecord(value)) throw new Error('Invalid message namespaces');
  flattenMessages(value, 16_000);
  for (const namespace of requiredNamespaces) {
    const rules = namespaces[namespace];
    if (!rules || !Object.hasOwn(value, namespace)) throw new Error('Invalid message namespaces');
    const messages = flattenMessages(value[namespace], 16_000);
    for (const key of rules.keys) {
      const message = messages.get(key);
      if (message === undefined) throw new Error('Invalid message keys');
      validateMessage(message, {
        parameters: rules.parameters[key] ?? {},
        richTags: rules.richTags[key] ?? [],
      });
    }
  }
}

export function flattenMessages(value: unknown, maximumKeys: number, allowEmpty = false) {
  const result = new Map<string, string>();
  function visit(candidate: unknown, prefix: string, depth: number) {
    if (typeof candidate === 'string') {
      if (!candidate.trim() || candidate.length > 16_000) throw new Error('Invalid message text');
      result.set(prefix, candidate);
      if (result.size > maximumKeys) throw new Error('Message keys exceed their budget');
      return;
    }
    if (!isRecord(candidate) || depth > 16) throw new Error('Invalid message structure');
    if (Object.keys(candidate).length === 0) {
      if (allowEmpty) return;
      throw new Error('Invalid message structure');
    }
    for (const [key, child] of Object.entries(candidate)) {
      if (!/^[a-zA-Z0-9_-]+$/.test(key) || forbiddenKeys.has(key))
        throw new Error('Invalid message property');
      visit(child, prefix ? `${prefix}.${key}` : key, depth + 1);
    }
  }
  visit(value, '', 0);
  return result;
}

function validateMessage(message: string, rule: MessageRule) {
  const used = new Set<string>();
  const tags = new Set<string>();
  let nodes = 0;
  function visit(elements: MessageFormatElement[], depth: number) {
    if (depth > 16) throw new Error('Message nesting exceeds its budget');
    for (const element of elements) {
      if (++nodes > 8000) throw new Error('Message nodes exceed their budget');
      if (element.type === TYPE.literal || element.type === TYPE.pound) continue;
      if (element.type === TYPE.tag) {
        if (!rule.richTags.includes(element.value)) throw new Error('Unsupported message tag');
        tags.add(element.value);
        visit(element.children, depth + 1);
        continue;
      }
      const kind =
        element.type === TYPE.plural && element.pluralType === 'ordinal'
          ? 'selectordinal'
          : TYPE[element.type];
      if (
        !Object.hasOwn(rule.parameters, element.value) ||
        !rule.parameters[element.value].includes(kind)
      )
        throw new Error('Unsupported message parameter');
      used.add(element.value);
      if (element.type === TYPE.plural || element.type === TYPE.select)
        for (const option of Object.values(element.options)) visit(option.value, depth + 1);
    }
  }
  visit(parse(message, { requiresOtherClause: true }), 0);
  if (!sameKeys([...used], Object.keys(rule.parameters)) || !sameKeys([...tags], rule.richTags))
    throw new Error('Message arguments do not match the contract');
}

function sameKeys(actual: readonly string[], expected: readonly string[]) {
  return actual.length === expected.length && actual.every((key) => expected.includes(key));
}
