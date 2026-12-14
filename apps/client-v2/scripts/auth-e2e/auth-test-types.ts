export type AuthTestFailure = 'success' | 'unauthenticated' | 'unavailable' | 'business-failure';

export interface AuthTestAccount {
  username: string;
  email?: string;
  password: string;
  passwordProof?: string;
  id: string;
  role?: number;
  teamWorkspaces?: 'empty' | 'member' | 'multiple';
  token: string;
  sid: string;
  refreshToken: string;
  previousRefreshToken: string | null;
  refreshedAt: number;
  revoked: boolean;
  self: AuthTestFailure;
  logout: AuthTestFailure;
  malformedLogin: boolean;
  loginExpiresInMs: number;
  loginCount: number;
  refreshCount: number;
  selfCount: number;
  logoutCount: number;
}

export interface AuthTestState {
  gatewayBaseURL?: string;
  loginProxyToken: string;
  accounts: Map<string, AuthTestAccount>;
  registrationCodes: Map<string, string>;
  publicQuotesDelayed: boolean;
  authStatusByAgent: Map<string, AuthStatusProbe>;
}

export interface AuthStatusProbe {
  unavailable: boolean;
  reads: number;
}
