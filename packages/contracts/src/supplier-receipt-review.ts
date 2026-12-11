export type SupplierReceiptReview = {
  evidence_ref: string;
  provider_request_id: string;
  currency: string;
  supplier_cost_atoms: string | null;
  status: "REVIEW" | "ARCHIVED";
  review_revision: number;
  review_reason: string | null;
  received_at: string;
  conflicting_receipt: {
    currency: string;
    provider_request_id: string;
    supplier_cost_atoms: string | null;
    received_at: string;
  } | null;
  review_history: {
    action: "RETRY" | "ASSOCIATE" | "ARCHIVE" | "VERIFY_TERMINAL";
    actor: string;
    reason: string;
    reviewed_at: string;
    request_id?: string;
    attempt_id?: string;
    evidence?: "original" | "conflict";
    evidence_ref?: string;
    verdict?: "FINAL" | "NOT_EXECUTED";
    supplier_cost_atoms?: string;
    conflicting_receipt?: NonNullable<SupplierReceiptReview["conflicting_receipt"]>;
  }[];
};

export type SupplierReceiptDecision = {
  evidence_ref: string;
  expected_revision: number;
  reason: string;
} & (
  | { action: "RETRY" | "ARCHIVE" }
  | {
      action: "ASSOCIATE";
      request_id: string;
      attempt_id: string;
      evidence: "original" | "conflict";
    }
);

export const supplierReceiptReviewPageSize = 20;
