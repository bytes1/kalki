import type { NextRequest } from "next/server";
import { readJson } from "@/lib/auth/http";
import { prepareBatchInput } from "@/lib/anchors/contracts";
import { withAnchorOperator } from "@/lib/anchors/http";

export function POST(request: NextRequest) {
  return withAnchorOperator(request, "prepare", false, async (service, operator) =>
    service.prepareBatch(operator, await readJson(request, prepareBatchInput, 1024)),
  );
}
