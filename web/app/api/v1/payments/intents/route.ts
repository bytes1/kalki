import type { NextRequest } from "next/server";
import { readJson } from "@/lib/auth/http";
import { intentInput } from "@/lib/payments/contracts";
import { withPayments } from "@/lib/payments/http";

export function POST(request: NextRequest) {
  return withPayments(request, "create", async (_db, identity, service, origin) => service.create(identity, origin, await readJson(request, intentInput, 2048)));
}
