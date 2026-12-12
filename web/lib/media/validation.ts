import "server-only";
import { createHash } from "node:crypto";
import sharp from "sharp";
import { imageTypes, maxImageBytes, type ImageType } from "@/lib/publications/contracts";
import { SocialFailure } from "@/lib/social-signing/errors";

const maxPixels = 12_000_000;
const maxSide = 4096;
const png = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

function detectImage(bytes: Buffer): ImageType | null {
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "image/jpeg";
  if (bytes.subarray(0, 8).equals(png)) return "image/png";
  if (bytes.toString("ascii", 0, 4) === "RIFF" && bytes.toString("ascii", 8, 12) === "WEBP") return "image/webp";
  return null;
}

export function imageDigest(bytes: Uint8Array) {
  return createHash("sha256").update(bytes).digest("hex");
}

export async function validateImage(bytes: Buffer, declared: string | null) {
  if (bytes.byteLength > maxImageBytes) throw new SocialFailure(413, "MEDIA_TOO_LARGE", "Choose an image up to 4 MiB.");
  if (!imageTypes.some((mime) => mime === declared) || detectImage(bytes) !== declared) {
    throw new SocialFailure(415, "UNSUPPORTED_IMAGE", "Choose a JPEG, PNG, or WebP file whose contents match its format.");
  }
  try {
    const decoder = sharp(bytes, { failOn: "warning", limitInputPixels: maxPixels });
    const input = await decoder.metadata();
    const { width, height } = input;
    if (!width || !height || width > maxSide || height > maxSide || width * height > maxPixels || (input.pages ?? 1) !== 1) {
      throw new Error("Invalid dimensions or animation");
    }
    const { data, info } = await decoder.autoOrient().webp({ quality: 86 }).toBuffer({ resolveWithObject: true });
    if (data.length > maxImageBytes) throw new SocialFailure(413, "MEDIA_TOO_LARGE", "The processed image exceeds 4 MiB.");
    return {
      bytes: data, contentType: "image/webp", width: info.width, height: info.height,
      sizeBytes: data.length, contentSha256: imageDigest(data),
    };
  } catch (error) {
    if (error instanceof SocialFailure) throw error;
    throw new SocialFailure(400, "INVALID_IMAGE", "Use a decodable still image up to 4,096 pixels per side and 12 megapixels.");
  }
}
