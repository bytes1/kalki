import "server-only";
import { NextRequest, NextResponse } from "next/server";
import type { ZodType } from "zod";
import type { AuthEnvironment } from "./challenge";
import { AuthFailure } from "./errors";

export function cookieNames(config: AuthEnvironment) {
  const prefix = config.secure ? "__Host-" : "";
  return { binding: prefix + "kalki-bind", session: prefix + "kalki-session" };
}

export function setAuthCookie(res: NextResponse, name: string, value: string, maxAge: number, secure: boolean) {
  res.cookies.set(name, value, { httpOnly: true, sameSite: "lax", secure, path: "/", maxAge });
}

export function requireOrigin(request: NextRequest, config: AuthEnvironment) {
  if (request.headers.get("origin") !== config.origin) {
    throw new AuthFailure(403, "ORIGIN_REJECTED", "This request must come from the Kalki application.");
  }
}

export async function readJson<T>(request: NextRequest, schema: ZodType<T>, limit: number): Promise<T> {
  if (request.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase() !== "application/json" || !request.body) {
    throw new AuthFailure(400, "BAD_REQUEST", "Expected a JSON request.");
  }

  const oversized = () => new AuthFailure(413, "BODY_TOO_LARGE", "This sign-in request is too large.");
  if (Number(request.headers.get("content-length")) > limit) throw oversized();
  const reader = request.body.getReader();
  const parts: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > limit) {
        void reader.cancel().catch(() => {});
        throw oversized();
      }
      parts.push(value);
    }
    const payload: unknown = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(parts)));
    const result = schema.safeParse(payload);
    if (result.success) return result.data;
  } catch (error) {
    if (error instanceof AuthFailure) throw error;
  } finally {
    reader.releaseLock();
  }
  throw new AuthFailure(400, "BAD_REQUEST", "This request has invalid fields.");
}

export function authJson(body: object, status = 200) {
  return NextResponse.json(body, { status, headers: { "Cache-Control": "no-store", "Vary": "Cookie" } });
}

export function authError(error: unknown) {
  if (error instanceof AuthFailure) {
    const response = authJson({ error: { code: error.code, message: error.message } }, error.status);
    if (error.retryAfter) response.headers.set("Retry-After", String(error.retryAfter));
    return response;
  }
  return authJson({ error: { code: "AUTH_UNAVAILABLE", message: "Wallet sign-in is temporarily unavailable. Try again later." } }, 503);
}
