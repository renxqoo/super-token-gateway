import { ModelError } from "@gateway/ai/values";

export class GatewayError extends ModelError {
  constructor(status: number, code: string, message: string, options?: ErrorOptions) {
    super(status, code, message, options);
    this.name = "GatewayError";
  }
}

export function assertKnownQueryParameters(
  query: Readonly<Record<string, string>>,
  allowed: readonly string[],
): void {
  if (Object.keys(query).some((key) => !allowed.includes(key))) {
    throw new GatewayError(400, "validation_error", "Unknown query parameter");
  }
}
