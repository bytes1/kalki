// @vitest-environment node
import { randomUUID } from "node:crypto";
import sharp from "sharp";
import { describe, expect, it, vi } from "vitest";
import { maxImageBytes } from "@/lib/publications/contracts";
import { boundedBytes } from "@/lib/media/bytes";
import { mediaConfig, pinataProvider } from "@/lib/media/provider";
import { imageDigest, validateImage } from "@/lib/media/validation";

const source = () => sharp({ create: { width: 12, height: 8, channels: 3, background: "#4272ac" } });
const validCid = "bafkreicvhjv5mipe2mk4uiq77tg5ykl7qevnj43ubonhtfj5jcseflxvsm";

describe("bounded media uploads and retrieval", () => {
  it("fully decodes JPEG, PNG and WebP then emits re-encoded WebP without source metadata", async () => {
    for (const format of ["jpeg", "png", "webp"] as const) {
      const input = await source().toFormat(format).withXmp('<fixture location="private"/>').toBuffer();
      const image = await validateImage(input, "image/" + format);
      expect(image).toMatchObject({ width: 12, height: 8, contentType: "image/webp", contentSha256: imageDigest(image.bytes) });
      const output = await sharp(image.bytes).metadata();
      expect(output.format).toBe("webp");
      expect(output.xmp).toBeUndefined();
      expect(output.exif).toBeUndefined();
    }
  });

  it("rejects spoofed MIME, active input, corrupt images and unsafe dimensions", async () => {
    const png = await source().png().toBuffer();
    await expect(validateImage(png, "image/jpeg")).rejects.toMatchObject({ status: 415 });
    await expect(validateImage(Buffer.from("<svg><script /></svg>"), "image/svg+xml")).rejects.toMatchObject({ status: 415 });
    await expect(validateImage(png.subarray(0, 30), "image/png")).rejects.toMatchObject({ status: 400 });
    const wide = await sharp({ create: { width: 4097, height: 2, channels: 3, background: "red" } }).png().toBuffer();
    await expect(validateImage(wide, "image/png")).rejects.toMatchObject({ status: 400 });
    const large = await sharp({ create: { width: 4000, height: 4000, channels: 3, background: "red" } }).png().toBuffer();
    await expect(validateImage(large, "image/png")).rejects.toMatchObject({ status: 400 });
    await expect(validateImage(Buffer.alloc(maxImageBytes + 1), "image/png")).rejects.toMatchObject({ status: 413 });
  });

  it("enforces size while streaming even when content-length is absent", async () => {
    const stream = new ReadableStream<Uint8Array>({
      start(controller) { controller.enqueue(new Uint8Array(12)); controller.close(); },
    });
    await expect(boundedBytes(stream, null, 8)).rejects.toMatchObject({ status: 413 });
    await expect(boundedBytes(null, "10", 8)).rejects.toMatchObject({ status: 413 });
  });

  it("keeps the provider optional and rejects untrusted gateways and redirects", () => {
    expect(mediaConfig({})).toBeNull();
    const env = { MEDIA_PROVIDER: "pinata", PINATA_JWT: "fixture" };
    for (const url of ["https://127.0.0.1", "https://gateway.pinata.cloud.evil.example", "https://user@gateway.pinata.cloud",
      "https://gateway.pinata.cloud/ipfs", "https://gateway.pinata.cloud:444", "https://gateway.pinata.cloud/?token=fixture",
    ]) expect(mediaConfig({ ...env, IPFS_GATEWAY_URL: url }), url).toBeNull();
    expect(mediaConfig({ ...env, IPFS_GATEWAY_URL: "https://demo.mypinata.cloud" })?.gateway).toBe("https://demo.mypinata.cloud");
  });

  it("uses fixed Pinata endpoints and refuses content when retrieval or digest verification fails", async () => {
    const bytes = new Uint8Array(await source().webp().toBuffer());
    const fetcher = vi.fn<typeof fetch>();
    const provider = pinataProvider({ gateway: "https://demo.mypinata.cloud", token: "fixture" }, fetcher);
    fetcher.mockResolvedValueOnce(Response.json({ data: { id: "fixture-file", cid: validCid } }));
    await expect(provider.uploadPublic(bytes, randomUUID())).resolves.toEqual({ cid: validCid, providerFileId: "fixture-file" });
    expect(fetcher.mock.calls[0][0]).toBe("https://uploads.pinata.cloud/v3/files");
    const options = fetcher.mock.calls[0][1]!;
    expect((options.body as FormData).get("network")).toBe("public");
    expect(options.redirect).toBe("error");
    const record = { cid: validCid, sizeBytes: bytes.length, contentSha256: imageDigest(bytes) };
    fetcher.mockResolvedValueOnce(new Response(bytes, { headers: { "Content-Type": "image/webp" } }));
    await expect(provider.retrieve(record)).resolves.toEqual(Buffer.from(bytes));
    expect(fetcher.mock.calls[1]).toEqual(["https://demo.mypinata.cloud/ipfs/" + validCid, expect.objectContaining({ redirect: "error" })]);
    expect(fetcher.mock.calls[1][1]?.headers).toBeUndefined();
    fetcher.mockResolvedValueOnce(new Response(new Uint8Array(bytes.length), { headers: { "Content-Type": "image/webp" } }));
    await expect(provider.retrieve(record)).rejects.toMatchObject({ status: 502 });
    await expect(provider.retrieve({ ...record, cid: "https://evil.test/file" })).rejects.toMatchObject({ status: 502 });
    fetcher.mockResolvedValueOnce(new Response(null, { status: 503 }));
    await expect(provider.uploadPublic(bytes, randomUUID())).rejects.toMatchObject({ status: 502 });
  });
});
