import type { AuthErrorCode } from "./contracts";

export class AuthFailure extends Error {
  constructor(
    readonly status: number,
    readonly code: AuthErrorCode,
    message: string,
    readonly retryAfter?: number,
  ) {
    super(message);
  }
}
