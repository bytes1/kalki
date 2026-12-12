import { and, desc, ne } from "drizzle-orm";
import { profiles } from "@/db/schema";
import { publicQuery } from "@/lib/publications/http";
import { optionalViewer } from "@/lib/social-graph/http";
import { followsProfile, publicProfileFields } from "@/lib/social-graph/queries";
import { timelineVisible } from "@/lib/social-graph/policy";

export function GET() {
  return publicQuery(async (db) => {
    const viewer = await optionalViewer(db);
    if (!viewer) return { items: [] };
    const rows = await db.select({ ...publicProfileFields, following: followsProfile(db, viewer.profileId, profiles.id) })
      .from(profiles).where(and(ne(profiles.id, viewer.profileId), timelineVisible(db, viewer.profileId, profiles.id)))
      .orderBy(desc(profiles.createdAt), desc(profiles.id)).limit(3);
    return { items: rows.map(({ following, ...row }) => ({ ...row, following: Boolean(following) })) };
  });
}
