import { CID } from "multiformats/cid";
import { z } from "zod";
import { publicId, safeText } from "@/lib/social-signing/validation";

export const publicationLimit = 2000;
export const warningLimit = 100;
export const altLimit = 500;
export const attachmentLimit = 4;
export const maxThreadDepth = 10;
export const maxImageBytes = 4 * 1024 * 1024;
export const imageTypes = ["image/jpeg", "image/png", "image/webp"] as const;
export type ImageType = typeof imageTypes[number];

export const publicationScopes = ["publication.create", "publication.edit", "publication.delete", "reply.create"] as const;
export type PublicationAction = typeof publicationScopes[number];
export const publicationLists = ["posts", "replies", "media", "reposts"] as const;
export type PublicationList = typeof publicationLists[number];

export function codePoints(value: string) { return Array.from(value).length; }

function boundedText(max: number, label: string, required = false) {
  return z.string().max(max * 2).refine((value) => safeText(value) && codePoints(value) <= max &&
    (!required || Boolean(value.trim())), label);
}

export const cidSchema = z.string().max(100).refine((value) => {
  try {
    const cid = CID.parse(value);
    return [0x55, 0x70].includes(cid.code) && cid.multihash.code === 0x12 &&
      cid.multihash.size === 32 && cid.toString() === value;
  } catch {
    return false;
  }
}, "Invalid IPFS content identifier.");

const attachment = z.strictObject({
  mediaId: publicId, cid: cidSchema, position: z.number().int().min(0).max(attachmentLimit - 1),
  altText: boundedText(altLimit, "Describe each image in 1–500 characters.", true),
});
const bodyFields = {
  content: boundedText(publicationLimit, "Use up to 2,000 characters."),
  contentWarning: boundedText(warningLimit, "Use up to 100 characters for the warning.", true).nullable(),
  attachments: z.array(attachment).max(attachmentLimit).refine((items) =>
    items.every((item, i) => item.position === i) && new Set(items.map(({ mediaId }) => mediaId)).size === items.length,
  "Attachments must be unique and in order."),
};
function hasContent(value: { content: string; attachments: unknown[] }) {
  return Boolean(value.content.trim()) || value.attachments.length > 0;
}
const contentRequired = "Enter some text or add a validated image.";
export const publicationBody = z.strictObject(bodyFields).refine(hasContent, { message: contentRequired, path: ["content"] });
const publicationId = publicId;
const expectedVersion = z.number().int().min(1).max(2_147_483_646);
export const createPublication = z.strictObject({ ...bodyFields, publicationId }).refine(hasContent, contentRequired);
export const createReply = z.strictObject({ ...bodyFields, publicationId, parentPublicationId: publicId }).refine(hasContent, contentRequired);
export const editPublication = z.strictObject({ ...bodyFields, publicationId, expectedVersion }).refine(hasContent, contentRequired);
export const deletePublication = z.strictObject({ publicationId, expectedVersion });
export const quotePublication = z.strictObject({ ...bodyFields, publicationId, quotedPublicationId: publicId })
  .refine(hasContent, contentRequired);

export type AttachmentReference = z.infer<typeof attachment>;
export type PublicationBody = z.infer<typeof publicationBody>;
export type PublicMedia = AttachmentReference & { width: number; height: number };
export type ReadyMedia = Pick<PublicMedia, "mediaId" | "cid" | "width" | "height">;
export type PublicPublication = {
  confirmedAdaTips?: string;
  id: string;
  author: { id: string; handle: string; displayName: string };
  parentId: string | null;
  rootId: string | null;
  depth: number;
  version: number;
  createdAt: string;
  updatedAt: string;
  deleted: boolean;
  text: string | null;
  contentWarning: string | null;
  media: PublicMedia[];
  replies: number;
  engagement?: import("@/lib/social-graph/contracts").Engagement;
  quote?: { id: string; author: { id: string; handle: string; displayName: string }; text: string | null; contentWarning: string | null } | null;
  activity?: { id: string; at: string; repostedBy?: { id: string; handle: string; displayName: string } };
  anchor?: {
    eventId: string;
    status: import("@/lib/anchors/contracts").PublicationAnchorBadge;
    batchId: string | null;
    transactionHash: string | null;
  };
};
export type PublicationPage = { items: PublicPublication[]; nextCursor: string | null };
