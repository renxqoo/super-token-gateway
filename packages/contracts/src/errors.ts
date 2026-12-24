import { ModelError } from "@gateway/ai/values";

export class GatewayError extends ModelError {
  constructor(status: number, code: string, message: string, options?: ErrorOptions) {
    super(status, code, message, options);
    this.name = "GatewayError";
  }
}
