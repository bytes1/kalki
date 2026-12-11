import { createPublicKey, verify } from "node:crypto";
import { blake2b } from "@noble/hashes/blake2.js";
import { hex } from "@scure/base";
import { decode, encode } from "cborg";
import type { CardanoAddress } from "./address";

export type WalletProof = { signature: string; key: string };

const options = {
  useMaps: true,
  strict: true,
  allowIndefinite: false,
  allowUndefined: false,
  allowNaN: false,
  allowInfinity: false,
  rejectInvalidUtf8: true,
  rejectDuplicateMapKeys: true,
};
const ed25519Spki = Buffer.from("302a300506032b6570032100", "hex");

function readHeaders(value: unknown, allowed: (number | string)[]): Map<unknown, unknown> | null {
  return value instanceof Map && Array.from(value.keys()).every((key) => allowed.includes(key))
    ? value
    : null;
}

function bytesEqual(left: unknown, right: Uint8Array): boolean {
  return left instanceof Uint8Array && Buffer.from(left).equals(Buffer.from(right));
}

export function verifyWalletSignature(proof: WalletProof, message: string, signer: CardanoAddress): boolean {
  if (!signer.credentialHash ||
    !/^(?:[0-9a-f]{2}){1,4096}$/i.test(proof.signature) ||
    !/^(?:[0-9a-f]{2}){1,1024}$/i.test(proof.key)) return false;

  try {
    const signatureBytes = hex.decode(proof.signature.toLowerCase());
    // Tag 18 may wrap COSE_Sign1 once. No nested or unknown tags are accepted.
    const sign1: unknown = decode(signatureBytes[0] === 0xd2 ? signatureBytes.subarray(1) : signatureBytes, options);
    if (!Array.isArray(sign1) || sign1.length !== 4) return false;
    const [protectedBytes, unprotected, payload, signature] = sign1;
    if (!(protectedBytes instanceof Uint8Array) || !(signature instanceof Uint8Array) || signature.length !== 64) return false;

    const protectedHeaders = readHeaders(decode(protectedBytes, options), [1, 4, "address"]);
    const unprotectedHeaders = readHeaders(unprotected, ["hashed"]);
    if (protectedHeaders?.get(1) !== -8 ||
      !bytesEqual(protectedHeaders.get("address"), signer.bytes) ||
      unprotectedHeaders?.get("hashed") !== false) return false;

    const messageBytes = new TextEncoder().encode(message);
    if (!bytesEqual(payload, messageBytes)) return false;

    const key = readHeaders(decode(hex.decode(proof.key.toLowerCase()), options), [1, 2, 3, -1, -2]);
    if (key?.get(1) !== 1 || key.get(3) !== -8 || key.get(-1) !== 6) return false;
    const publicKey = key.get(-2);
    if (!(publicKey instanceof Uint8Array) || publicKey.length !== 32) return false;

    if (protectedHeaders.has(4) || key.has(2)) {
      const keyId = protectedHeaders.get(4);
      if (!(keyId instanceof Uint8Array) || !keyId.length || !bytesEqual(key.get(2), keyId)) return false;
    }

    if (hex.encode(blake2b(publicKey, { dkLen: 28 })) !== signer.credentialHash) return false;
    const input = encode(["Signature1", protectedBytes, new Uint8Array(), messageBytes]);
    const verifier = createPublicKey({ key: Buffer.concat([ed25519Spki, publicKey]), format: "der", type: "spki" });
    return verify(null, input, verifier, signature);
  } catch {
    return false;
  }
}
