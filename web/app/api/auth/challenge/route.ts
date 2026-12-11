import type { NextRequest } from "next/server";
import { readAuthEnvironment } from "@/lib/env/server";
import { challengeRequest } from "@/lib/auth/contracts";
import { isOpaqueToken, opaqueToken } from "@/lib/auth/challenge";
import { authError, authJson, cookieNames, readJson, requireOrigin, setAuthCookie } from "@/lib/auth/http";
import { authService } from "@/lib/auth/service";

export const runtime = "nodejs";

export async function POST(request: NextRequest) {
  try {
    const config = readAuthEnvironment();
    requireOrigin(request, config);
    const { address } = await readJson(request, challengeRequest, 1024);
    const names = cookieNames(config);
    const cookie = request.cookies.get(names.binding)?.value;
    const binding = isOpaqueToken(cookie) ? cookie : opaqueToken();
    const challenge = await authService(config).createChallenge(address, binding);
    const response = authJson({ challenge }, 201);
    setAuthCookie(response, names.binding, binding, 1800, config.secure);
    return response;
  } catch (error) {
    return authError(error);
  }
}
