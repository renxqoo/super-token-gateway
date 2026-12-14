import { isConversationalOperation } from "./values/vocabulary.ts";
import { ModelError } from "./values/errors.ts";
import type { Operation, Protocol } from "./values/vocabulary.ts";
import { isKnownRequestParameter } from "./protocol/request-policy.ts";

export class ProviderParameterError extends ModelError {
  constructor(
    error: ModelError,
    readonly diagnostic: string,
  ) {
    super(error.status, error.code, error.message, { cause: error });
  }
}

export function annotateProviderParameterError(
  error: unknown,
  source: Operation,
  target: Protocol | null,
  revision: string,
  stage: "request_prepare" | "outbound_validation",
  rejectedField?: string,
  extraKnownFields?: readonly string[],
): unknown {
  if (
    !target ||
    !isConversationalOperation(source) ||
    !(error instanceof ModelError) ||
    error instanceof ProviderParameterError
  )
    return error;
  const field =
    rejectedField ??
    /^(?:Conflicting request parameter |Invalid request parameter |Route model policy cannot accept |Provider request cannot preserve aliased parameter )([A-Za-z0-9_.-]{1,128})$/.exec(
      error.message,
    )?.[1] ??
    (error.message.endsWith("explicit thinking disable") ? "thinking" : undefined);
  if (
    error.code !== "conversion_loss" &&
    error.code !== "unsupported_capability" &&
    !(error.code === "invalid_request" && field)
  )
    return error;
  const root = field?.split(".")[0];
  const safeField =
    root && isKnownRequestParameter(root, extraKnownFields) ? `; field=${root}` : "";
  return new ProviderParameterError(
    error,
    `Parameter compatibility; source=${source}; target=${target}; revision=${revision}; stage=${stage}${safeField}`,
  );
}
