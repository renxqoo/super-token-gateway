import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseSync } from 'oxc-parser';

export interface SourceDependency {
  specifier: string;
  runtime: boolean;
}

export function readSourceDependencies(file: string, source: string) {
  const parsed = parseSync(file, source);
  const dependencies: SourceDependency[] = [
    ...parsed.module.staticImports.map((entry) => ({
      specifier: entry.moduleRequest.value,
      runtime: entry.entries.length === 0 || entry.entries.some((binding) => !binding.isType),
    })),
    ...parsed.module.staticExports.flatMap((entry) =>
      entry.entries.flatMap((binding) =>
        binding.moduleRequest
          ? [{ specifier: binding.moduleRequest.value, runtime: !binding.isType }]
          : [],
      ),
    ),
  ];
  collectDynamicImports(parsed.program, dependencies);
  return { parsed, dependencies };
}

function collectDynamicImports(value: unknown, dependencies: SourceDependency[]) {
  if (!value || typeof value !== 'object') return;
  if (Array.isArray(value)) {
    for (const item of value) collectDynamicImports(item, dependencies);
    return;
  }
  if (!isRecord(value)) return;
  const node = value;
  if (node.type === 'ImportExpression' || node.type === 'TSImportType') {
    const specifier = readLiteralSpecifier(node.source);
    if (specifier !== null)
      dependencies.push({ specifier, runtime: node.type === 'ImportExpression' });
  }
  for (const child of Object.values(node)) collectDynamicImports(child, dependencies);
}

function readLiteralSpecifier(value: unknown): string | null {
  if (!isRecord(value)) return null;
  const node = value;
  if (node.type === 'Literal' && typeof node.value === 'string') return node.value;
  if (
    node.type !== 'TemplateLiteral' ||
    !Array.isArray(node.expressions) ||
    node.expressions.length > 0 ||
    !Array.isArray(node.quasis) ||
    node.quasis.length !== 1
  )
    return null;
  const [quasi] = node.quasis;
  if (!isRecord(quasi) || !isRecord(quasi.value)) return null;
  return typeof quasi.value.cooked === 'string' ? quasi.value.cooked : null;
}

export function resolveSourceImport(root: string, file: string, specifier: string) {
  let target: string;
  if (specifier.startsWith('@/')) target = resolve(root, specifier.slice(2));
  else if (specifier.startsWith('.')) target = resolve(file, '..', specifier);
  else return null;
  return (
    [target, `${target}.ts`, `${target}.tsx`, `${target}/index.ts`, `${target}/index.tsx`].find(
      (candidate) => /\.tsx?$/.test(candidate) && existsSync(candidate),
    ) ?? null
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
