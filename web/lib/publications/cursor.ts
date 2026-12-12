import { z } from "zod";
import { publicId } from "@/lib/social-signing/validation";
import { SocialFailure } from "@/lib/social-signing/errors";

const cursor = z.strictObject({
  at: z.iso.datetime({ precision: 3 }).refine((value) => new Date(value).toISOString() === value),
  id: publicId,
});
export type PublicationCursor = z.infer<typeof cursor>;

export function encodeCursor(value: PublicationCursor) {
  return Buffer.from(JSON.stringify(value), "utf8").toString("base64url");
}

export function decodeCursor(value: string | null) {
  if (value === null) return null;
  try {
    if (!/^[A-Za-z0-9_-]{1,160}$/.test(value)) throw new Error();
    const parsed = cursor.parse(JSON.parse(Buffer.from(value, "base64url").toString("utf8")));
    if (encodeCursor(parsed) !== value) throw new Error();
    return parsed;
  } catch {
    throw new SocialFailure(400, "INVALID_CURSOR", "This publication cursor is invalid.");
  }
}
