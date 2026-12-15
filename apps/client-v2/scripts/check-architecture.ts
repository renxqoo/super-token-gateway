import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { resolve, relative, sep } from 'node:path';
import { builtinModules } from 'node:module';
import { getImportBoundaryFailure } from './get-import-boundary-failure';
import { readSourceDependencies, resolveSourceImport } from './read-source-dependencies';
import { findRuntimeCycles } from './find-runtime-cycles';

const root = resolve('src');
const files = readdirSync(root, { recursive: true }).filter((file) =>
  /\.(?:ts|tsx|css|json)$/.test(String(file)),
);
const failures: string[] = [];
const graph = new Map<string, string[]>();
const clientEntries: string[] = [];
const serverFiles = new Set<string>();
const serverActionFiles = new Set<string>();
const serverDependencies = new Set(['server-only', 'next/headers', ...builtinModules]);
if (existsSync(resolve(root, 'features')))
  failures.push('Business modules must live only in src/modules');
if (existsSync(resolve(root, 'messages')))
  failures.push('Public messages must live only in src/i18n/messages');

for (const entry of files) {
  const file = resolve(root, String(entry));
  const location = relative(root, file).split(sep).join('/');
  const text = readFileSync(file, 'utf8');
  if (/^i18n\/message-contract(?:\.v\d+\.json|-v\d+\/)/.test(location))
    failures.push(`${file}: Interface message resources must not use numbered versions`);
  if (
    file.endsWith('.css') &&
    !/^app\/(globals|theme)\.css$/.test(location) &&
    !/^modules\/(?:[^/]+\/)+animation\/[^/]+\.css$/.test(location)
  )
    failures.push(`${file}: Styles must belong to a component; only owned animations may use CSS`);
  if (text.trimEnd().split('\n').length > 400) failures.push(`${file}: File exceeds 400 lines`);
  if (!/\.tsx?$/.test(file)) continue;
  const { parsed, dependencies } = readSourceDependencies(file, text);
  if (parsed.errors.length > 0) failures.push(`${file}: Invalid source syntax`);
  if (parsed.comments.length > 0) failures.push(`${file}: Code comments are forbidden`);
  const production = !/(?:^|\/)(?:__test__|testing)\//.test(location);
  const serverRuntime = /(?:^|\/)(?:server|[^/]+\.server)\.tsx?$/.test(location);
  if (serverRuntime && production) {
    serverFiles.add(file);
    if (
      !parsed.module.staticImports.some(
        (dependency) =>
          dependency.moduleRequest.value === 'server-only' && dependency.entries.length === 0,
      )
    )
      failures.push(`${file}: Server runtime must declare server-only`);
  }
  if (
    /^modules\/(?:[^/]+\/)+(?:index|server)\.ts$/.test(location) &&
    /\bexport\s*(?:type\s*)?\*/.test(text)
  )
    failures.push(`${file}: Public module entries must use explicit exports`);

  for (const { specifier } of dependencies) {
    const failure = getImportBoundaryFailure(root, file, specifier);
    if (failure) failures.push(`${file}: ${failure}`);
  }
  if (!production) continue;
  if (/^\s*['"]use server['"];/.test(text)) serverActionFiles.add(file);
  if (/^\s*['"]use client['"];/.test(text) || /^modules\/[^/]+\/index\.ts$/.test(location))
    clientEntries.push(file);
  graph.set(
    file,
    dependencies.flatMap(({ specifier, runtime }) => {
      if (!runtime) return [];
      const dependency = resolveSourceImport(root, file, specifier);
      if (dependency) return [dependency];
      return serverDependencies.has(specifier) || specifier.startsWith('node:') ? [specifier] : [];
    }),
  );
}

for (const cycle of findRuntimeCycles(graph))
  failures.push(`Runtime import cycle: ${cycle.map((file) => relative(root, file)).join(' → ')}`);

for (const entry of clientEntries) {
  const visited = new Set<string>();
  function visit(file: string, chain: string[]) {
    if (visited.has(file)) return;
    visited.add(file);
    if (serverActionFiles.has(file)) return;
    if (serverFiles.has(file) || serverDependencies.has(file) || file.startsWith('node:')) {
      failures.push(`Client entry reaches server runtime: ${[...chain, file].join(' → ')}`);
      return;
    }
    for (const dependency of graph.get(file) ?? []) visit(dependency, [...chain, file]);
  }
  visit(entry, []);
}

if (failures.length > 0) throw new Error(failures.join('\n'));
