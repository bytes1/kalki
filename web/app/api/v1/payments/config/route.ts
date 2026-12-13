import { authJson } from "@/lib/auth/http";
import { paymentsConfig } from "@/lib/payments/provider";

export function GET() {
  const config = paymentsConfig();
  return authJson({ enabled: Boolean(config && process.env.DATABASE_URL), confirmations: config?.depth ?? null });
}
