import type { NextRequest } from "next/server";
import { readAuthEnvironment } from "@/lib/env/server";
import { logoutRequest } from "@/lib/auth/contracts";
import { isOpaqueToken } from "@/lib/auth/challenge";
import { authError, authJson, cookieNames, readJson, requireOrigin, setAuthCookie } from "@/lib/auth/http";
import { authService } from "@/lib/auth/service";

export const runtime = "nodejs";

export async function POST(request: NextRequest) {
  try {
    const config = readAuthEnvironment();
    requireOrigin(request, config);
    await readJson(request, logoutRequest, 128);
    const names = cookieNames(config);
    const token = request.cookies.get(names.session)?.value;
    if (isOpaqueToken(token)) await authService(config).logout(token);
    const response = authJson({ session: null });
    setAuthCookie(response, names.session, "", 0, config.secure);
    setAuthCookie(response, names.binding, "", 0, config.secure);
    return response;
  } catch (error) {
    return authError(error);
  }
}
