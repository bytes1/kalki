import type { NextRequest } from "next/server";
import { readJson } from "@/lib/auth/http";
import { requestInput } from "@/lib/payments/contracts";
import { createRequest } from "@/lib/payments/destinations";
import { withPayments } from "@/lib/payments/http";

export function POST(request: NextRequest) {
  return withPayments(request, "request", async (db, owner) => createRequest(db, owner, await readJson(request, requestInput, 2048)));
}
