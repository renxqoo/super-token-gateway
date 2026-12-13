export type SupplierFundingHint = {
  revision: string;
  rejected_atoms: string;
  expires_at_epoch_ms: number;
};
export type SupplierFundingObservation = {
  revision: string;
  rejected_atoms: string;
  available_atoms?: string;
  customer_clamped?: true;
};

export type RechargeSupplierInput = {
  account_id: string;
  currency: string;
  external_ref: string;
  amount_atoms: string;
  reason?: string;
};

export type AdjustSupplierBalanceInput = {
  account_id: string;
  currency: string;
  external_ref: string;
  delta_atoms: string;
  allow_negative?: boolean;
  reason: string;
  actor?: string;
};

export type AdjustSupplierBalanceResult = {
  operation_id: string;
  replayed: boolean;
  delta_atoms: string;
  total_balance_atoms: string;
  reserved_atoms: string;
  account_state: "ACTIVE" | "DISABLED" | "RECONCILE_REQUIRED";
  config_epoch?: number;
};
