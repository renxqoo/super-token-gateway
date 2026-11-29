type AlertDelivery = {
  id: string;
  rule_id: string;
  billing_account_id: string;
  payload: Record<string, unknown>;
};

export const webhookAlertAdapter = {
  prepare(item: AlertDelivery): RequestInit {
    return {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "user-agent": "super-token-gateway-console-alerts/1.0",
        "x-stg-alert-delivery-id": item.id,
      },
      body: JSON.stringify({
        delivery_id: item.id,
        rule_id: item.rule_id,
        ...item.payload,
        billing_account_id: item.billing_account_id,
      }),
    };
  },

  classify(status: number) {
    const ok = status >= 200 && status < 300;
    return {
      ok,
      errorMessage: ok ? null : `Webhook returned HTTP ${status}`,
      permanentFailure: status >= 300 && status < 400,
    };
  },
};
