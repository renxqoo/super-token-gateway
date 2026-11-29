import { hasSseText, SSEParser } from "@gateway/protocol";
import { until, verify } from "./verify-production-checks.ts";

function origin(value: string | undefined, variable: string): URL {
  verify(value, `${variable} is required`);
  const parsed = new URL(value);
  verify(
    (parsed.protocol === "https:" ||
      (parsed.protocol === "http:" &&
        ["127.0.0.1", "[::1]", "localhost"].includes(parsed.hostname))) &&
      !parsed.username &&
      !parsed.password &&
      !parsed.search &&
      !parsed.hash,
    `${variable} must use HTTPS or loopback HTTP without URL credentials`,
  );
  return parsed;
}

const models = process.argv.slice(2);
const gateway = origin(process.env.GATEWAY_LIVE_ORIGIN, "GATEWAY_LIVE_ORIGIN");
const key = process.env.GATEWAY_LIVE_API_KEY;
verify(
  key && models.length > 0,
  "Set GATEWAY_LIVE_API_KEY and supply test model aliases as arguments",
);
const audit = process.env.GATEWAY_LIVE_AUDIT_ORIGIN
  ? origin(process.env.GATEWAY_LIVE_AUDIT_ORIGIN, "GATEWAY_LIVE_AUDIT_ORIGIN")
  : undefined;
const auditKey = process.env.GATEWAY_LIVE_AUDIT_TOKEN;
verify(Boolean(audit) === Boolean(auditKey), "Supply both auditor origin and auditor token");
const maxTokens = Number(process.env.GATEWAY_LIVE_MAX_TOKENS ?? 192);
verify(
  Number.isInteger(maxTokens) && maxTokens >= 32 && maxTokens <= 512,
  "Token cap must be 32–512",
);

async function probe(model: string, cancel: boolean) {
  const abort = new AbortController();
  const response = await fetch(new URL("/v1/chat/completions", gateway), {
    redirect: "error",
    method: "POST",
    headers: {
      authorization: `Bearer ${key}`,
      "content-type": "application/json",
      "idempotency-key": crypto.randomUUID(),
    },
    body: JSON.stringify({
      model,
      max_completion_tokens: maxTokens,
      messages: [
        {
          role: "user",
          content: "Print the integers 1 through 100, one per line, with no explanation.",
        },
      ],
      stream: true,
      stream_options: { include_usage: true },
    }),
    signal: AbortSignal.any([abort.signal, AbortSignal.timeout(45000)]),
  });
  const requestId = response.headers.get("x-request-id");
  try {
    verify(
      response.ok &&
        response.body &&
        response.headers.get("content-type")?.includes("text/event-stream"),
      `Probe ${model} (${cancel ? "cancel" : "control"}) returned HTTP ${response.status}; Gateway request ID ${requestId}`,
    );
    verify(
      requestId && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(requestId),
      "Gateway did not return a request ID",
    );
    const reader = response.body.getReader();
    const parser = new SSEParser();
    let text = false;
    let terminal = false;
    let done = false;
    let abortedAt: string | null = null;
    let completionId: string | null = null;
    let usage: { input_tokens: number | null; output_tokens: number | null } | null = null;
    try {
      while (!done) {
        const chunk = await reader.read();
        if (chunk.done) break;
        for (const event of parser.feed(chunk.value)) {
          if (!event.data) continue;
          if (event.data === "[DONE]") {
            done = true;
            break;
          }
          const body = JSON.parse(event.data) as {
            error?: unknown;
            id?: string;
            choices?: { finish_reason?: string | null }[];
            usage?: { prompt_tokens?: number; completion_tokens?: number } | null;
          };
          verify(
            !body.error && event.event !== "error",
            `Gateway stream failed for request ${requestId}`,
          );
          if (!completionId && body.id && /^[a-zA-Z0-9._:/-]{1,256}$/.test(body.id))
            completionId = body.id;
          text ||= hasSseText(event, "chat");
          terminal ||= Boolean(body.choices?.some(({ finish_reason }) => Boolean(finish_reason)));
          if (body.usage)
            usage = {
              input_tokens: body.usage.prompt_tokens ?? null,
              output_tokens: body.usage.completion_tokens ?? null,
            };
        }
        if (cancel && text && !terminal && !done) {
          abortedAt = new Date().toISOString();
          abort.abort();
          break;
        }
      }
    } finally {
      reader.releaseLock();
    }
    return {
      model,
      request_id: requestId,
      completion_id: completionId,
      scenario: cancel ? "cancel" : "control",
      text,
      terminal,
      done,
      aborted_at: abortedAt,
      usage,
    };
  } finally {
    abort.abort();
  }
}

async function billing(requestId: string) {
  if (!audit) return null;
  return until(
    async () => {
      const response = await fetch(new URL(`/internal/v1/requests/${requestId}`, audit), {
        redirect: "error",
        headers: { authorization: `Bearer ${auditKey}` },
        signal: AbortSignal.timeout(2000),
      });
      if (response.status === 404) {
        await response.body?.cancel();
        return;
      }
      verify(response.ok, `Auditor returned HTTP ${response.status} for ${requestId}`);
      const result = (await response.json()) as {
        hold: { state: string; supplierHolds?: { provider_request_id?: string }[] } | null;
        charge: {
          outcome: string;
          usage: { input_tokens?: string; output_tokens?: string };
          currency: string;
          customerAtoms: string;
          supplierCostAtoms: string;
          supplierCurrency: string | null;
        } | null;
      };
      if (!result.hold || result.hold.state === "HELD") return;
      return {
        hold_state: result.hold.state,
        supplier_request_ids:
          result.hold.supplierHolds?.flatMap(({ provider_request_id }) =>
            provider_request_id ? [provider_request_id] : [],
          ) ?? [],
        charge_outcome: result.charge?.outcome ?? null,
        usage: result.charge?.usage ?? null,
        customer_atoms: result.charge?.customerAtoms ?? null,
        customer_currency: result.charge?.currency ?? null,
        gateway_supplier_cost_atoms: result.charge?.supplierCostAtoms ?? null,
        supplier_currency: result.charge?.supplierCurrency ?? null,
      };
    },
    `Gateway billing disposition for ${requestId}`,
    15000,
  );
}

for (const model of models) {
  const control = await probe(model, false);
  console.log(JSON.stringify({ ...control, gateway_billing: await billing(control.request_id) }));
  verify(
    control.text && control.terminal && control.done,
    `Control did not finish normally for ${model}`,
  );
  const cancelled = await probe(model, true);
  console.log(
    JSON.stringify({
      ...cancelled,
      gateway_billing: await billing(cancelled.request_id),
      supplier_execution_and_invoice: "awaiting_supplier_evidence",
    }),
  );
  verify(cancelled.aborted_at, `The stream finished before the client could reset it for ${model}`);
}
