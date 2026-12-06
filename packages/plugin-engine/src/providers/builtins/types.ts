import type { DeclarativeProviderConfig } from "@gateway/ai";

export type BuiltinProviderDefinition = {
  name: string;
  version: string;
  description: string;
  provider_config: DeclarativeProviderConfig;
};
