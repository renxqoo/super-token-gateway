import { builtinProviderRevisionId, getBuiltinProviderReadonly } from "@gateway/plugin-engine";

export function builtinAdapterVersionId(name: string): string {
  const adapter = getBuiltinProviderReadonly(name);
  if (!adapter) throw new Error(`Unknown built-in test adapter: ${name}`);
  return builtinProviderRevisionId(adapter.digest);
}
