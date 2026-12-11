import type { NextRequest } from "next/server";
import { readAuthEnvironment } from "@/lib/env/server";
import { verificationRequest } from "@/lib/auth/contracts";
import { authError, authJson, cookieNames, readJson, requireOrigin, setAuthCookie } from "@/lib/auth/http";
import { authService } from "@/lib/auth/service";

export const runtime = "nodejs";

export async function POST(request: NextRequest) {
  try {
    const config = readAuthEnvironment();
    requireOrigin(request, config);
    const input = await readJson(request, verificationRequest, 12_288);
    const names = cookieNames(config);
    const { token, session } = await authService(config).verify(
      input, request.cookies.get(names.binding)?.value, request.cookies.get(names.session)?.value,
    );
    const response = authJson({ session });
    setAuthCookie(response, names.session, token, config.sessionTtl, config.secure);
    return response;
  } catch (error) {
    return authError(error);
  }
}
