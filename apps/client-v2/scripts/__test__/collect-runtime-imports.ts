import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { readSourceDependencies, resolveSourceImport } from '../read-source-dependencies';

export function collectRuntimeImports(file: string, collected = new Set<string>()) {
  if (collected.has(file)) return collected;
  collected.add(file);
  const { dependencies } = readSourceDependencies(file, readFileSync(file, 'utf8'));
  for (const { specifier, runtime } of dependencies) {
    if (!runtime) continue;
    if (!specifier.startsWith('.') && !specifier.startsWith('@/')) {
      collected.add(specifier);
      continue;
    }
    const dependency = resolveSourceImport(resolve('src'), file, specifier);
    if (dependency) collectRuntimeImports(dependency, collected);
  }
  return collected;
}
