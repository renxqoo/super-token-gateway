export type LotKind = "CASH" | "GRANT";

export type AdjustWalletInput = {
  billing_account_id: string;
  currency: string;
  external_ref: string;
  delta_atoms: string;
  lot_kind?: LotKind;
  force_debt?: boolean;
  target_lot_id?: string;
  reverse_adjustment_ref?: string;
  point_refund_debit?: boolean;
  reason: string;
  actor?: string;
};

export type AdjustWalletResult = {
  operation_id: string;
  wallet_id: string;
  replayed: boolean;
  delta_atoms: string;
  lot_id: string | null;
  funded_atoms: string;
  debt_delta_atoms: string;
  available_atoms: string;
  debt_atoms: string;
  freeze_reason: string | null;
  debt_collected_charges: number;
};

export type WalletLotBalance = {
  id: string;
  billing_account_id: string;
  currency: string;
  kind: LotKind;
  issued_atoms: string;
  available_atoms: string;
  reserved_atoms: string;
  allocated_available_atoms: string;
  allocated_reserved_atoms: string;
  spent_atoms: string;
  expired_atoms: string;
  adjusted_atoms: string;
  transferred_spent_atoms: string;
  refund_adjusted_atoms: string;
  expires_at: Date | null;
  expired: boolean;
};
