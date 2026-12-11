import type { NextRequest } from "next/server";
import { readAuthEnvironment } from "@/lib/env/server";
import { authError, authJson, cookieNames, setAuthCookie } from "@/lib/auth/http";
import { isOpaqueToken } from "@/lib/auth/challenge";
import { authService, publicSession } from "@/lib/auth/service";

export const runtime = "nodejs";

export async function GET(request: NextRequest) {
  try {
    const config = readAuthEnvironment();
    const names = cookieNames(config);
    const token = request.cookies.get(names.session)?.value;
    if (!token) return authJson({ session: null });
    const identity = isOpaqueToken(token) ? await authService(config).lookup(token) : null;
    if (identity) return authJson({ session: publicSession(identity) });
    const response = authJson({ session: null, status: "ended" });
    setAuthCookie(response, names.session, "", 0, config.secure);
    return response;
  } catch (error) {
    return authError(error);
  }
}
