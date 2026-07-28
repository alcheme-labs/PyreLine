import type { ErrorEnvelope } from "@xinhuo/contracts";
import type { Context } from "hono";

export function errorBody(error: ErrorEnvelope): { error: ErrorEnvelope } {
  return { error };
}

export function validationError(
  message: string,
  code = "VALIDATION_ERROR",
): ErrorEnvelope {
  return {
    code,
    category: "validation",
    retryable: false,
    message,
    evidence: [],
  };
}

export function isErrorEnvelope(err: unknown): err is ErrorEnvelope {
  return (
    typeof err === "object" &&
    err !== null &&
    "code" in err &&
    "category" in err &&
    "message" in err
  );
}

export function statusFor(err: ErrorEnvelope): number {
  switch (err.category) {
    case "validation":
      return 400;
    case "permission":
      return 403;
    case "conflict":
      return 409;
    case "budget":
      return 429;
    default:
      return 500;
  }
}

export async function handleRoute(
  c: Context,
  fn: () => Promise<Response> | Response,
): Promise<Response> {
  try {
    return await fn();
  } catch (err) {
    if (isErrorEnvelope(err)) {
      return c.json(errorBody(err), statusFor(err) as 400);
    }
    const message = err instanceof Error ? err.message : String(err);
    return c.json(
      errorBody({
        code: "INTERNAL_ERROR",
        category: "transient",
        retryable: true,
        message,
        evidence: [],
      }),
      500,
    );
  }
}
