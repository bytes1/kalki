import type { NextRequest } from "next/server";
import { withPayments } from "@/lib/payments/http";

export function GET(request: NextRequest) {
  return withPayments(request, null, (_db, owner, service) => service.history(owner));
}
