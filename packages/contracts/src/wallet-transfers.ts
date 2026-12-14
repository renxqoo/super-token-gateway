export type TransferBalance = {
  currency: string;
  available_atoms: string;
  transferable_atoms: string;
  blocked: "wallet_frozen" | "insufficient_balance" | null;
};

type TransferParties = {
  source_user_id: string;
  source_account_id: string;
  target_user_id: string;
  target_account_id: string;
  currency: string;
  external_ref: string;
  reason: string;
};

export type TransferOrder = TransferParties & { amount_decimal: string };
export type GatewayTransfer = TransferParties & { amount_atoms: string; actor_id: string };
export type TransferReceipt = GatewayTransfer & {
  id: string;
  created_at: string;
  source_before_atoms: string;
  target_before_atoms: string;
  source_after_atoms: string;
  target_after_atoms: string;
};
export type AdminTransfer = TransferReceipt & {
  actor_email: string;
  source_email: string;
  source_account_name: string;
  target_email: string;
  target_account_name: string;
};
