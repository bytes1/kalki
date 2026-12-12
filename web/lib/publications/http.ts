import "server-only";
import { getDatabase } from "@/db";
import { authJson } from "@/lib/auth/http";
import { SocialFailure } from "@/lib/social-signing/errors";
import { socialError } from "@/lib/social-signing/http";

export function publicationDatabase() {
  if (!process.env.DATABASE_URL) throw new SocialFailure(503, "PUBLICATIONS_UNAVAILABLE", "Publications are temporarily unavailable.");
  return getDatabase();
}

export async function publicQuery(query: (db: ReturnType<typeof getDatabase>) => Promise<object>) {
  try {
    return authJson(await query(publicationDatabase()));
  } catch (error) {
    return socialError(error);
  }
}

export function missingPublication() {
  return new SocialFailure(404, "PUBLICATION_NOT_FOUND", "This publication could not be found.");
}
