import type { AuthResult, AuthUser } from '../../auth';

export type ConsoleOwner = Pick<AuthUser, 'id' | 'issuer'>;

export type ConsoleEndpoint = `/api/v1/${string}`;

export interface ConsoleRequestInput {
  path: ConsoleEndpoint;
  method?: 'GET' | 'POST' | 'PUT' | 'DELETE' | 'PATCH';
  query?: Record<string, string>;
  body?: Record<string, unknown>;
  idempotencyKey?: string;
  signal?: AbortSignal;
}

export type ConsoleRequest = (input: ConsoleRequestInput) => Promise<AuthResult<unknown>>;
