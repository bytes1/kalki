import { bech32, hex } from "@scure/base";

export type CredentialType = "payment" | "stake";

export type CardanoAddress = {
  address: string;
  bytes: Uint8Array;
  networkId: 0 | 1;
  kind: CredentialType;
  credentialHash: string | null;
};

const addressLimit = 160;

export function parseCardanoAddress(value: string): CardanoAddress | null {
  if (value.length > addressLimit) return null;

  try {
    const input = /^(?:[0-9a-f]{2})+$/i.test(value)
      ? { bytes: hex.decode(value.toLowerCase()), prefix: undefined }
      : bech32.decodeToBytes(value as `${string}1${string}`, addressLimit);
    const bytes = input.bytes;
    const header = bytes[0];
    if (header === undefined) return null;
    const type = header >> 4;
    const networkId = header & 15;
    if (networkId !== 0 && networkId !== 1) return null;

    const base = type <= 3 && bytes.length === 57;
    const enterprise = (type === 6 || type === 7) && bytes.length === 29;
    const reward = (type === 14 || type === 15) && bytes.length === 29;
    if (!base && !enterprise && !reward) return null;

    const kind = reward ? "stake" : "payment";
    const prefix = (reward ? "stake" : "addr") + (networkId === 0 ? "_test" : "");
    if (input.prefix !== undefined && input.prefix !== prefix) return null;
    const keyCredential = type === 0 || type === 2 || type === 6 || type === 14;
    return {
      address: bech32.encode(prefix, bech32.toWords(bytes), addressLimit),
      bytes, networkId, kind,
      credentialHash: keyCredential ? hex.encode(bytes.subarray(1, 29)) : null,
    };
  } catch {
    return null;
  }
}
