import { SocialFailure } from "@/lib/social-signing/errors";

export async function boundedBytes(body: ReadableStream<Uint8Array> | null, length: string | null, max: number) {
  const tooLarge = () => new SocialFailure(413, "MEDIA_TOO_LARGE", "Image files must fit within the 4 MiB upload limit.");
  if (length !== null && Number(length) > max) throw tooLarge();
  if (!body) throw new SocialFailure(400, "INVALID_IMAGE", "An image body is required.");
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > max) {
        void reader.cancel().catch(() => {});
        throw tooLarge();
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks, size);
}
