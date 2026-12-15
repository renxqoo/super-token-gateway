import {
  ApiError,
  InternalError,
  NetworkError,
  PolicyError,
  ValidationError,
} from "@renxqoo/toolkit/core/errors";

export function validationError(
  subtype: string,
  message: string,
  hint?: string,
  param?: string,
): ValidationError {
  return new ValidationError({
    subtype,
    message,
    ...(hint ? { hint } : {}),
    ...(param ? { details: { param } } : {}),
  });
}

export function policyError(subtype: string, message: string, hint?: string): PolicyError {
  return new PolicyError({
    subtype,
    message,
    ...(hint ? { hint } : {}),
  });
}

export function networkError(
  subtype: string,
  message: string,
  hint?: string,
  retryable = true,
): NetworkError {
  return new NetworkError({
    subtype,
    message,
    retryable,
    ...(hint ? { hint } : {}),
  });
}

export function apiError(subtype: string, message: string, code?: number, hint?: string): ApiError {
  return new ApiError({
    subtype,
    message,
    ...(code !== undefined ? { code } : {}),
    ...(hint ? { hint } : {}),
  });
}

export function internalError(
  subtype: string,
  message: string,
  cause?: unknown,
  hint?: string,
): InternalError {
  return new InternalError({
    subtype,
    message,
    ...(cause !== undefined ? { cause } : {}),
    ...(hint ? { hint } : {}),
  });
}
