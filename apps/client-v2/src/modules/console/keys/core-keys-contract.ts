import type { AuthResult } from '../../auth';

export type CoreKeyStatus = 'active' | 'disabled' | 'expired' | 'revoked' | 'exhausted';

export interface CoreKey {
  id: string;
  name: string;
  maskedKey: string | null;
  enabled: boolean;
  createdAt: string | null;
  expiresAt: string | null;
  revokedAt: string | null;
  budgetMicro: string | null;
  spentMicro: string;
  reservedMicro: string | null;
  models: string[];
  status: CoreKeyStatus;
}

export interface KeysQuery {
  page?: number;
  size?: number;
  search?: string;
  status?: CoreKeyStatus | 'all';
  model?: string;
}

export interface KeysPageData {
  items: CoreKey[];
  total: string;
  page: number;
  size: number;
}

export interface CreateKeyInput {
  name: string;
  budgetMicro?: string | null;
  models?: string[] | null;
  expiresAt?: string | null;
}

export interface UpdateKeyInput {
  name?: string;
  budgetMicro?: string | null;
  models?: string[];
  expiresAt?: string | null;
}

export interface CreatedCoreKey {
  id: string;
  secret: string;
  maskedKey: string | null;
  expiresAt: string | null;
}

export type KeyModelModality = 'text' | 'image' | 'video' | 'audio' | 'embedding';

export interface KeyModelOption {
  id: string;
  available: boolean;
  vendor?: string;
  displayName?: string;
  modality?: KeyModelModality;
}

export interface KeysActions {
  create: (input: CreateKeyInput) => Promise<AuthResult<CreatedCoreKey>>;
  update: (id: string, input: UpdateKeyInput) => Promise<AuthResult<CoreKey>>;
  revoke: (id: string) => Promise<AuthResult<null>>;
  setEnabled: (id: string, enabled: boolean) => Promise<AuthResult<CoreKey>>;
}
