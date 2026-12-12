import "server-only";
import { z } from "zod";
import { cidSchema, maxImageBytes } from "@/lib/publications/contracts";
import { SocialFailure } from "@/lib/social-signing/errors";
import { boundedBytes } from "./bytes";
import { imageDigest } from "./validation";

export type StoredMedia = { providerFileId: string; cid: string };
export type MediaContent = { cid: string; sizeBytes: number; contentSha256: string };
export interface MediaStorageProvider {
  uploadPublic(bytes: Uint8Array<ArrayBuffer>, mediaId: string): Promise<StoredMedia>;
  retrieve(media: MediaContent): Promise<Buffer>;
}

export function mediaConfig(
  env: Record<string, string | undefined> = process.env,
) {
  if (env.MEDIA_PROVIDER !== "pinata" || !env.PINATA_JWT?.trim() || !env.IPFS_GATEWAY_URL) return null;
  try {
    const gateway = new URL(env.IPFS_GATEWAY_URL);
    if (gateway.protocol !== "https:" || gateway.username || gateway.password || gateway.port ||
      gateway.pathname !== "/" || gateway.search || gateway.hash ||
      !(gateway.hostname === "gateway.pinata.cloud" || /^[a-z0-9-]+\.mypinata\.cloud$/.test(gateway.hostname))) return null;
    return { gateway: gateway.origin, token: env.PINATA_JWT.trim() };
  } catch {
    return null;
  }
}

function providerUnavailable() {
  return new SocialFailure(502, "MEDIA_PROVIDER_FAILURE", "The IPFS provider could not verify this image. Try again later.");
}

const uploadResponse = z.object({
  data: z.object({ id: z.string().regex(/^[a-zA-Z0-9_-]{1,100}$/), cid: z.string().max(150) }),
});

export function pinataProvider(config: NonNullable<ReturnType<typeof mediaConfig>>, request = fetch): MediaStorageProvider {
  return {
    async uploadPublic(bytes, mediaId) {
      const form = new FormData();
      const name = "kalki-" + mediaId + ".webp";
      form.set("name", name);
      form.set("network", "public");
      form.set("cid_version", "v1");
      form.set("file", new Blob([bytes], { type: "image/webp" }), name);
      try {
        const response = await request("https://uploads.pinata.cloud/v3/files", {
          method: "POST", headers: { Authorization: "Bearer " + config.token }, body: form,
          redirect: "error", cache: "no-store", signal: AbortSignal.timeout(18_000),
        });
        if (!response.ok) throw new Error();
        const body = await boundedBytes(response.body, response.headers.get("content-length"), 16_384);
        const { data } = uploadResponse.parse(JSON.parse(body.toString("utf8")));
        return { providerFileId: data.id, cid: data.cid };
      } catch {
        throw providerUnavailable();
      }
    },
    async retrieve(media) {
      try {
        const cid = cidSchema.parse(media.cid);
        const response = await request(config.gateway + "/ipfs/" + cid, {
          redirect: "error", cache: "no-store", signal: AbortSignal.timeout(10_000),
        });
        const type = response.headers.get("content-type")?.split(";")[0].trim().toLowerCase();
        if (!response.ok || (type !== "image/webp" && type !== "application/octet-stream")) throw new Error();
        const bytes = await boundedBytes(response.body, response.headers.get("content-length"), Math.min(maxImageBytes, media.sizeBytes));
        if (bytes.length !== media.sizeBytes || imageDigest(bytes) !== media.contentSha256) throw new Error();
        return bytes;
      } catch {
        throw providerUnavailable();
      }
    },
  };
}
