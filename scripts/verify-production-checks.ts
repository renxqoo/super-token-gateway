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

export async function verifyRestrictedInferenceDiagnostics(
  fixtureDb: SQL,
  infer: () => Promise<Response> | Response,
  lookup: (generationId: string) => Promise<Response> | Response,
): Promise<void> {
  const logLocked = Promise.withResolvers<void>();
  const unlockLog = Promise.withResolvers<void>();
  const logBlocker = fixtureDb.begin(async (tx) => {
    await tx`LOCK TABLE public.inference_request_logs IN ACCESS EXCLUSIVE MODE`;
    logLocked.resolve();
    await unlockLog.promise;
  });
  let inferenceId: string;
  let responseId: string;
  let diagnosticVersion: number;
  try {
    await Promise.race([logLocked.promise, logBlocker]);
    const inference = await infer();
    inferenceId = inference.headers.get("x-request-id") ?? "";
    if (inference.status !== 200 || !inferenceId)
      throw new Error(`Data-role inference failed: ${inference.status} ${await inference.text()}`);
    const body = (await inference.json()) as { id?: string };
    verify(
      typeof body.id === "string" && body.id !== inferenceId,
      "Upstream response ID was missing",
    );
    responseId = body.id;
    const [diagnostic] = await fixtureDb`
      SELECT a.details, a.write_version FROM public.inference_attempt_diagnostics a
      JOIN public.billing_charges c ON c.selected_attempt_id = a.attempt_id AND c.request_id = a.request_id
      WHERE c.request_id = ${inferenceId}::uuid
    `;
    verify(
      diagnostic?.details?.upstream_status === 200 &&
        diagnostic.details.finish_reasons?.[0]?.reason === "stop",
      "Data-role settlement did not persist the upstream outcome with its charge",
    );
    diagnosticVersion = diagnostic.write_version;
  } finally {
    unlockLog.resolve();
    await logBlocker;
  }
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
