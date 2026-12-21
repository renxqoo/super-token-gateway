import type { ReconciliationReceipt, ResolveRequestInput } from "@gateway/ledger";
import type { SQL } from "bun";

export function verify(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

export async function until<T>(
  condition: () => Promise<T | undefined>,
  label: string,
  budget = 20_000,
): Promise<T> {
  const deadline = performance.now() + budget;
  let lastError: unknown;
  while (performance.now() < deadline) {
    try {
      const result = await condition();
      if (result !== undefined) return result;
    } catch (error) {
      lastError = error;
    }
    await Bun.sleep(25);
  }
  throw new Error(`${label} exceeded ${budget} ms`, { cause: lastError });
}

export const consoleRequest = (path: string, method: string, body: unknown, token?: string) =>
  new Request(`http://console.test${path}`, {
    method,
    headers: {
      "content-type": "application/json",
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify(body),
  });

export async function verifyRestrictedPoints(
  runtime: {
    fetchAdmin: (req: Request) => Response | Promise<Response>;
    fetchClient: (req: Request) => Response | Promise<Response>;
  },
  adminToken: string,
  user: { access_token: string; default_org_id: string },
  config: { selfServiceBillingUnit: "USD" | "CNY" | "POINTS" },
) {
  const admin = async (path: string, method: string, body: unknown, want: number) => {
    const response = await runtime.fetchAdmin(
      consoleRequest(`/admin/v1${path}`, method, body, adminToken),
    );
    verify(
      response.status === want,
      `Restricted points admin ${path} returned ${response.status}: ${await response.text()}`,
    );
  };
  const send = (path: string, method: string, body: unknown) =>
    runtime.fetchClient(consoleRequest(`/api/v1${path}`, method, body, user.access_token));
  await admin(
    "/finance/point-anchors",
    "POST",
    {
      id: crypto.randomUUID(),
      base_currency: "USD",
      points_numerator: "720",
      points_denominator: "1",
    },
    201,
  );
  const offer = crypto.randomUUID();
  await admin(
    "/finance/point-packages",
    "PUT",
    {
      id: offer,
      name: "Release points",
      payment_currency: "USD",
      amount_mode: "FIXED",
      payment_minor: "100",
      bonus_points_atoms: "0",
      bonus_valid_days: null,
      enabled: true,
    },
    200,
  );
  const signUpUnit = config.selfServiceBillingUnit;
  config.selfServiceBillingUnit = "POINTS";
  let account: Response;
  try {
    account = await send(`/orgs/${user.default_org_id}/billing-accounts`, "POST", {
      currency: "POINTS",
    });
  } finally {
    config.selfServiceBillingUnit = signUpUnit;
  }
  verify(account.status === 201, "Restricted points account creation failed");
  const { id: accountId } = (await account.json()) as { id: string };
  const id = crypto.randomUUID();
  const order = await send(`/billing-accounts/${accountId}/point-orders`, "POST", {
    id,
    package_id: offer,
  });
  verify(order.status === 201, "Restricted points order creation failed");
  const path = `/finance/point-orders/${id}`;
  const payment = {
    payment_ref: "release-points:payment",
    payment_currency: "USD",
    payment_minor: "100",
    paid_at: new Date().toISOString(),
  };
  await admin(
    `${path}/payment`,
    "POST",
    { ...payment, payment_ref: "release-points:exception", payment_minor: "101" },
    409,
  );
  await admin(`${path}/payment`, "POST", payment, 200);
  const refund = crypto.randomUUID();
  await admin(`${path}/refunds`, "POST", { id: refund, refund_minor: "100" }, 200);
  await admin(
    `${path}/refunds/${refund}`,
    "PUT",
    {
      action: "REFUND",
      provider_ref: "release-points:refund",
      payment_currency: "USD",
      refund_minor: "100",
      refunded_at: new Date().toISOString(),
    },
    200,
  );
  await admin(path, "GET", undefined, 200);
  await admin(
    `/finance/billing-accounts/${accountId}/grants`,
    "POST",
    { external_ref: `release-capacity:${id}`, amount_atoms: "9".repeat(38) },
    200,
  );
}

export async function bootstrapConsoleEnrollment(
  fetchAdmin: (req: Request) => Response | Promise<Response>,
  config: { bootstrapAdminEmail?: string; bootstrapAdminToken?: string },
  email: string,
): Promise<{ adminToken: string; registrationToken: string }> {
  const bootstrap = await fetchAdmin(
    consoleRequest("/admin/v1/auth/bootstrap", "POST", {
      email: config.bootstrapAdminEmail,
      bootstrap_token: config.bootstrapAdminToken,
      password: crypto.randomUUID(),
      display_name: "Release operator",
    }),
  );
  verify(bootstrap.status === 201, `Console runtime role bootstrap returned ${bootstrap.status}`);
  const { access_token: adminToken } = (await bootstrap.json()) as { access_token: string };
  const approval = await fetchAdmin(
    consoleRequest("/admin/v1/auth/registration-token", "POST", { email }, adminToken),
  );
  verify(approval.status === 201, `Console runtime enrollment returned ${approval.status}`);
  const { registration_token: registrationToken } = (await approval.json()) as {
    registration_token: string;
  };
  return { adminToken, registrationToken };
}

export async function activateProductionDrillChannel(
  admin: (
    role: string,
    route: string,
    method: string,
    body?: unknown,
  ) => Promise<Record<string, unknown>>,
  config: { api_key: string } & Record<string, unknown>,
) {
  const channel = await admin("catalog", "channels", "PUT", config);
  const verified = await admin("ops", `channels/${channel.id}/probe`, "POST", {
    mode: "models",
    verify_connection: true,
  });
  verify(verified.verified_connection_revision, "Production drill channel verification failed");
  const { api_key: _key, ...stored } = config;
  return admin("catalog", "channels", "PUT", {
    ...stored,
    id: channel.id,
    state: "ACTIVE",
    expected_connection_revision: verified.verified_connection_revision,
  });
}

export function createRestrictedInferenceDiagnosticProbe() {
  const arrived = Promise.withResolvers<void>();
  const proceed = Promise.withResolvers<void>();
  let active = false;
  return {
    async waitAtUpstream() {
      if (!active) return;
      arrived.resolve();
      await proceed.promise;
    },
    verify(
      fixtureDb: SQL,
      infer: () => Promise<Response> | Response,
      lookup: (generationId: string) => Promise<Response> | Response,
    ) {
      active = true;
      return verifyRestrictedInferenceDiagnostics(fixtureDb, infer, lookup, {
        arrived: arrived.promise,
        release: () => {
          active = false;
          proceed.resolve();
        },
      });
    },
  };
}

async function verifyRestrictedInferenceDiagnostics(
  fixtureDb: SQL,
  infer: () => Promise<Response> | Response,
  lookup: (generationId: string) => Promise<Response> | Response,
  upstream: { arrived: Promise<void>; release: () => void },
): Promise<void> {
  const pending = Promise.resolve(infer());
  const unlockLog = Promise.withResolvers<void>();
  let logBlocker: Promise<unknown> | undefined;
  let inferenceId: string;
  let diagnosticVersion: number;
  try {
    await Promise.race([
      upstream.arrived,
      pending.then(async (response) => {
        const detail = response.ok ? "" : ` ${await response.text()}`;
        throw new Error(
          `Data-role inference returned ${response.status} before upstream dispatch${detail}`,
        );
      }),
    ]);
    const [started] = await fixtureDb`
      SELECT request_id::text AS id FROM public.inference_request_logs
      WHERE operation = 'chat' AND status IS NULL
      ORDER BY started_at DESC LIMIT 1
    `;
    verify(started?.id, "Data-role request log was not available at upstream dispatch");
    inferenceId = started.id;
    const logLocked = Promise.withResolvers<void>();
    logBlocker = fixtureDb.begin(async (tx) => {
      await tx`LOCK TABLE public.inference_request_logs IN ACCESS EXCLUSIVE MODE`;
      logLocked.resolve();
      await unlockLog.promise;
    });
    await Promise.race([logLocked.promise, logBlocker]);
    upstream.release();
    const diagnostic = await until(async () => {
      const [row] = await fixtureDb`
        SELECT a.details, a.write_version FROM public.inference_attempt_diagnostics a
        JOIN public.billing_charges c ON c.selected_attempt_id = a.attempt_id AND c.request_id = a.request_id
        WHERE c.request_id = ${inferenceId}::uuid
      `;
      return row;
    }, "Data-role settlement while terminal log is blocked");
    verify(
      diagnostic?.details?.upstream_status === 200 &&
        diagnostic.details.finish_reasons?.[0]?.reason === "stop",
      "Data-role settlement did not persist the upstream outcome with its charge",
    );
    diagnosticVersion = diagnostic.write_version;
  } finally {
    upstream.release();
    unlockLog.resolve();
    await logBlocker;
  }
  const inference = await pending;
  if (inference.status !== 200 || inference.headers.get("x-request-id") !== inferenceId)
    throw new Error(`Data-role inference failed: ${inference.status} ${await inference.text()}`);
  const body = (await inference.json()) as { id?: string };
  verify(
    typeof body.id === "string" && body.id !== inferenceId,
    "Upstream response ID was missing",
  );
  const responseId = body.id;
  await until(async () => {
    const generation = await lookup(responseId);
    if (generation.status === 404) {
      await generation.body?.cancel();
      return undefined;
    }
    verify(generation.status === 200, `Data-role generation lookup failed: ${generation.status}`);
    const { data } = (await generation.json()) as { data: { id: string; response_id: string } };
    verify(
      data.id === inferenceId && data.response_id === responseId,
      "Generation identity differs from the delivered response",
    );
    return true;
  }, "Data-role response-ID lookup");
  const [persisted] = await fixtureDb`
    SELECT a.write_version FROM public.inference_attempt_diagnostics a
    JOIN public.billing_charges c ON c.selected_attempt_id = a.attempt_id AND c.request_id = a.request_id
    WHERE c.request_id = ${inferenceId}::uuid
  `;
  verify(
    persisted?.write_version === diagnosticVersion,
    "Unchanged attempt diagnostics were rewritten at log flush",
  );
}

export async function verifyNoOutputReview(
  workerDb: SQL,
  auditDb: SQL,
  input: {
    action: "SETTLE" | "RELEASE";
    requestId: string;
    providerRequestId: string;
    accountId: string;
    channelId: string;
    billingPriceId: string;
  },
  submit: (
    receipt: Omit<Extract<ReconciliationReceipt, { verdict: "FINAL" }>, "actor">,
  ) => Promise<void>,
  resolve: (
    decision: Omit<ResolveRequestInput, "request_id" | "actor">,
  ) => Promise<Record<string, unknown>>,
) {
  const { action, requestId, providerRequestId } = input;
  const [initial] = await workerDb`
    SELECT state, supplier_holds FROM public.billing_holds WHERE request_id=${requestId}::uuid
  `;
  verify(
    initial?.state === "UNKNOWN" &&
      initial.supplier_holds.length === 1 &&
      initial.supplier_holds[0].provider_request_id === providerRequestId,
    "Data role did not persist the ambiguous attempt and receipt correlation ID",
  );
  const usage = { input_tokens: "2", output_tokens: "3" };
  await submit({
    request_id: requestId,
    attempt_id: initial.supplier_holds[0].attempt_id,
    provider_request_id: providerRequestId,
    account_id: input.accountId,
    channel_id: input.channelId,
    currency: "USD",
    evidence_ref: `drill-final-receipt-${action}`,
    verdict: "FINAL",
    supplier_cost_atoms: "7",
    customer_usage: usage,
  });
  const review = await until(async () => {
    const [row] = await workerDb`
      SELECT h.state, h.delivery_review, r.state AS receipt_state, r.result
      FROM public.billing_holds h
      JOIN public.billing_reconciliation_receipts r USING (request_id)
      WHERE h.request_id=${requestId}::uuid AND r.attempt_id=${initial.supplier_holds[0].attempt_id}::uuid
    `;
    return row?.receipt_state === "PENDING" ? undefined : (row ?? null);
  }, `${action}: Worker to finish the supplier receipt`);
  verify(
    review?.state === "UNKNOWN" &&
      review.delivery_review?.reason === "NO_OUTPUT" &&
      !review.delivery_review.decision &&
      review.receipt_state === "APPLIED" &&
      review.result === "supplier_settled",
    `${action}: final supplier receipt did not leave the undelivered request pending customer review`,
  );

  async function checkAmounts(stage: string, charged: boolean) {
    const [entries] = await auditDb`
      SELECT count(*) FILTER (WHERE account='upstream:expense')::int AS costs,
        sum(atoms) FILTER (WHERE account='upstream:expense')::text AS supplier,
        coalesce(sum(atoms) FILTER (WHERE account='system:revenue'),0)::text AS customer
      FROM public.ledger_entries WHERE request_id=${requestId}::uuid
    `;
    verify(
      entries?.costs === 1 && entries.supplier === "7",
      `${stage}: expected exactly one supplier expense of 7`,
    );
    const charges = await auditDb`
      SELECT outcome, customer_atoms::text, supplier_cost_atoms::text
      FROM public.billing_charges WHERE request_id=${requestId}::uuid
    `;
    if (!charged) {
      verify(
        charges.length === 0 && entries.customer === "0",
        `${stage}: customer billed without settlement approval`,
      );
      return;
    }
    verify(
      charges.length === 1 &&
        charges[0].outcome === "UNKNOWN_RESOLVED" &&
        charges[0].customer_atoms === "13" &&
        charges[0].supplier_cost_atoms === "7" &&
        entries.customer === "13",
      `${stage}: expected one reviewed charge of 13 with supplier cost 7`,
    );
  }

  await checkAmounts("Worker receipt", false);
  const decision =
    action === "SETTLE"
      ? {
          action,
          reason: "Fixture delivery verified by finance",
          billing_price_id: input.billingPriceId,
          supplier_cost_atoms: "7",
          usage,
        }
      : { action, reason: "Fixture delivery not confirmed" };
  for (const replayed of [false, true]) {
    const stage = `${action} replayed=${replayed}`;
    const result = await resolve(decision);
    verify(
      result.replayed === replayed &&
        result.state === (action === "SETTLE" ? "UNKNOWN_RESOLVED" : "RELEASED"),
      `${stage}: unexpected finance decision`,
    );
    const [hold] = await workerDb`SELECT state, delivery_review->>'decision' AS decision
      FROM public.billing_holds WHERE request_id=${requestId}::uuid`;
    verify(
      hold?.state === (action === "SETTLE" ? "SETTLED" : "RELEASED") && hold.decision === action,
      `${stage}: customer hold and delivery decision disagree`,
    );
    await checkAmounts(stage, action === "SETTLE");
  }
}

export async function verifyLeastPrivilegeDenials(
  data: SQL,
  auditDb: SQL,
  limitedWorker: SQL,
  consoleDb: SQL,
) {
  const emptyFastBatch = (db: SQL) => db`
    SELECT public.commit_leased_fast_batch(
      ARRAY[]::uuid[], ARRAY[]::uuid[], ARRAY[]::uuid[], ARRAY[]::uuid[], ARRAY[]::uuid[],
      ARRAY[]::uuid[], ARRAY[]::uuid[], ARRAY[]::numeric[], ARRAY[]::numeric[],
      ARRAY[]::uuid[], ARRAY[]::uuid[], ARRAY[]::uuid[], ARRAY[]::uuid[],
      ARRAY[]::text[], ARRAY[]::text[], ARRAY[]::text[], ARRAY[]::uuid[], ARRAY[]::uuid[],
      ARRAY[]::text[], ARRAY[]::text[], ARRAY[]::numeric[], ARRAY[]::numeric[],
      ARRAY[]::text[], ARRAY[]::text[], ARRAY[]::text[],
      now(), now(), now(), false, ARRAY[]::boolean[]
    )
  `;
  const checks = await Promise.all(
    [
      data`UPDATE public.config_epoch SET version = version`,
      data`CREATE TABLE public.unauthorized (id integer)`,
      auditDb`SELECT verifier FROM public.api_keys`,
      limitedWorker`DELETE FROM public.ledger_entries`,
      limitedWorker`UPDATE public.billing_charges SET customer_atoms = 3`,
      data`UPDATE public.wallets SET credit_limit_atoms = 99`,
      data`SELECT public.prepare_ledger_month(date_trunc('month', now())::date)`,
      data`SELECT 1 FROM public.point_refund_capacity LIMIT 1`,
      limitedWorker`SELECT 1 FROM public.point_refund_capacity LIMIT 1`,
      data`UPDATE public.console_organization_admission SET suspended = false`,
      consoleDb`UPDATE public.console_schema_migrations SET checksum = checksum`,
      consoleDb`DELETE FROM public.console_audit_logs`,
      consoleDb`CREATE TABLE public.unauthorized (id integer)`,
      data`SELECT public.prune_ledger_hot_tables(now(), now(), now(), 1)`,
      auditDb`SELECT public.prune_ledger_hot_tables(now(), now(), now(), 1)`,
      auditDb`SELECT public.open_settled_delivery_review(${crypto.randomUUID()}::uuid, '{"reason":"UNCONFIRMED"}'::jsonb)`,
      data`SELECT public.drop_archived_billing_charges_month('2020-01-01'::date)`,
      limitedWorker`SELECT public.drop_archived_billing_charges_month('2020-01-01'::date)`,
      auditDb`SELECT public.drop_archived_billing_charges_month('2020-01-01'::date)`,
      emptyFastBatch(limitedWorker),
      emptyFastBatch(auditDb),
    ].map(async (query) => {
      try {
        await query;
        return false;
      } catch (error) {
        return (error as { errno?: string }).errno === "42501";
      }
    }),
  );
  verify(checks.every(Boolean), "A least-privilege denial failed");
  return checks.length;
}
