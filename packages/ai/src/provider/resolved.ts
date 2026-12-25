import type { DeclarativeProviderConfig } from "./config.ts";
import type { ProviderHealthScope, ProviderRetryKind } from "../values/vocabulary.ts";

export type { ProviderHealthScope, ProviderRetryKind };

type ProviderIdentity = {
  name: string;
  version: string;
};

export type DeclarativeProvider = ProviderIdentity & {
  source: "builtin" | "db_pinned";
  plugin_id: string | null;
  kind: "DECLARATIVE";
  config: DeclarativeProviderConfig;
};

export type ResolvedProvider = DeclarativeProvider;
