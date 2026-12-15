export function findRuntimeCycles(graph: ReadonlyMap<string, readonly string[]>) {
  const visited = new Set<string>();
  const stack: string[] = [];
  const active = new Map<string, number>();
  const cycles = new Map<string, string[]>();

  function visit(file: string) {
    const index = active.get(file);
    if (index !== undefined) {
      const cycle = stack.slice(index);
      const [first] = cycle.toSorted();
      const pivot = cycle.indexOf(first);
      const normalized = [...cycle.slice(pivot), ...cycle.slice(0, pivot)];
      cycles.set(normalized.join('\n'), [...normalized, normalized[0]]);
      return;
    }
    if (visited.has(file)) return;
    visited.add(file);
    active.set(file, stack.length);
    stack.push(file);
    for (const dependency of graph.get(file) ?? []) visit(dependency);
    stack.pop();
    active.delete(file);
  }

  for (const file of graph.keys()) visit(file);
  return [...cycles.values()];
}
