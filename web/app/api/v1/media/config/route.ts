import { authJson } from "@/lib/auth/http";
import { mediaConfig } from "@/lib/media/provider";

export function GET() {
  return authJson({ enabled: Boolean(mediaConfig()) });
}
