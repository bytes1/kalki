import { generateKeyPairSync, sign } from "node:crypto";
import { blake2b } from "@noble/hashes/blake2.js";
import { bech32, hex } from "@scure/base";
import { encode } from "cborg";

export function walletFixture(kind: "payment" | "stake" = "payment", network = 0) {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const key = new Uint8Array(publicKey.export({ type: "spki", format: "der" }).subarray(-32));
  const hash = blake2b(key, { dkLen: 28 });
  const bytes = new Uint8Array([(kind === "stake" ? 0xe0 : 0x60) | network, ...hash]);
  const address = bech32.encode((kind === "stake" ? "stake" : "addr") + (network ? "" : "_test"), bech32.toWords(bytes), 160);
  function proof(message: string, overrides: {
    address?: Uint8Array; alg?: number; kid?: Uint8Array; keyId?: Uint8Array;
    hashFlag?: boolean; key?: Uint8Array; crv?: number; tag?: boolean; duplicateHeaders?: boolean;
  } = {}) {
    const headers = new Map<number | string, unknown>([[1, overrides.alg ?? -8], ["address", overrides.address ?? bytes]]);
    if (overrides.kid) headers.set(4, overrides.kid);
    const protectedBytes = overrides.duplicateHeaders
      ? new Uint8Array([0xa3, 1, 0x27, 1, 0x27, ...encode("address"), ...encode(bytes)])
      : encode(headers);
    const payload = new TextEncoder().encode(message);
    const structure = encode(["Signature1", protectedBytes, new Uint8Array(), payload]);
    const sig = new Uint8Array(sign(null, structure, privateKey));
    const sign1 = encode([protectedBytes, new Map([["hashed", overrides.hashFlag ?? false]]), payload, sig]);
    const coseKey = new Map<number, unknown>([[1, 1], [3, -8], [-1, overrides.crv ?? 6], [-2, overrides.key ?? key]]);
    if (overrides.keyId) coseKey.set(2, overrides.keyId);
    return { signature: hex.encode(overrides.tag ? new Uint8Array([0xd2, ...sign1]) : sign1), key: hex.encode(encode(coseKey)) };
  }
  const witness = (bodyHash: string) => hex.encode(encode(new Map([[0,
    [[key, new Uint8Array(sign(null, hex.decode(bodyHash), privateKey))]],
  ]])));
  return { address, bytes, key, hash: hex.encode(hash), proof, witness };
}

export const testAuthConfig = {
  domain: "localhost:3000",
  origin: "http://localhost:3000",
  secure: false,
  scope: "preprod" as const,
  challengeTtl: 300,
  sessionTtl: 604800,
};
