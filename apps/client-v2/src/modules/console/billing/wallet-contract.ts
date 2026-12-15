export interface WalletBalance {
  userId: string;
  balanceMicro: string;
}

export interface WalletLedgerEntry {
  id: string;
  requestId: string | null;
  event: 'credit' | 'reserve' | 'settle' | 'release';
  balanceDeltaMicro: string;
  reservedDeltaMicro: string;
  reference: string;
  createdAt: string;
}

export interface WalletLedgerInput {
  page: number;
  size: number;
}

export interface WalletLedgerPage extends WalletLedgerInput {
  items: WalletLedgerEntry[];
  total: string;
}
