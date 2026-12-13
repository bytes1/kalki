import "server-only";
import { hex } from "@scure/base";
import { mConStr0 } from "@meshsdk/common";
import { HexBlob, PlutusData } from "@meshsdk/core-cst";
import {
  CIP68_VERSION,
  policyIdFormat,
  publicOnchainMetadataSchema,
  type PublicOnchainMetadata,
} from "./contracts";

export type ParsedCip68ProfileDatum = {
  version: typeof CIP68_VERSION;
  extra: {
    policyId: string;
    profileId: string;
    ownerPaymentCredential: string;
    metadataVersion: number;
  };
  metadata: PublicOnchainMetadata;
};

const ALLOWED_KEYS = new Set([
  "avatar_cid", "description", "image", "metadata_version", "name", "profile_id", "url", "username",
]);

function utf8Hex(value: string): string {
  return Buffer.from(value, "utf8").toString("hex");
}

function decodeUtf8(bytes: Uint8Array): string | null {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
}

export function buildCip68ProfileDatum(input: {
  policyId: string;
  ownerPaymentCredential: string;
  metadata: PublicOnchainMetadata;
}) {
  const { metadata } = input;
  const entries: [string, string | number][] = [];
  if (metadata.avatarCid) entries.push([utf8Hex("avatar_cid"), utf8Hex(metadata.avatarCid)]);
  if (metadata.description) entries.push([utf8Hex("description"), utf8Hex(metadata.description)]);
  if (metadata.image) entries.push([utf8Hex("image"), utf8Hex(metadata.image)]);
  entries.push([utf8Hex("metadata_version"), metadata.metadataVersion]);
  entries.push([utf8Hex("name"), utf8Hex(metadata.name)]);
  entries.push([utf8Hex("profile_id"), utf8Hex(metadata.profileId)]);
  entries.push([utf8Hex("url"), utf8Hex(metadata.url)]);
  entries.push([utf8Hex("username"), utf8Hex(metadata.username)]);

  const map = new Map<string, string | number>(entries);
  const extra = mConStr0([
    policyIdFormat.parse(input.policyId),
    utf8Hex(metadata.profileId),
    policyIdFormat.parse(input.ownerPaymentCredential),
    metadata.metadataVersion,
  ]);
  return mConStr0([map, CIP68_VERSION, extra]);
}

/**
 * Strictly parses a CIP-68 inline datum CBOR hex string into a validated
 * `ParsedCip68ProfileDatum`. Rejects malformed CBOR, wrong CIP-68 version,
 * duplicate/unknown metadata keys, or mismatched immutable extra fields.
 */
export function parseCip68ProfileDatumCbor(cborHex: string): ParsedCip68ProfileDatum | null {
  if (!cborHex || cborHex.length > 16_384 || !/^(?:[a-f0-9]{2})+$/i.test(cborHex)) return null;
  try {
    const outer = PlutusData.fromCbor(HexBlob(cborHex.toLowerCase())).asConstrPlutusData();
    if (!outer || outer.getAlternative() !== 0n) return null;
    const fields = outer.getData();
    if (fields.getLength() !== 3) return null;

    const metaMap = fields.get(0).asMap();
    const cip68Version = fields.get(1).asInteger();
    const extraConstr = fields.get(2).asConstrPlutusData();
    if (!metaMap || cip68Version !== BigInt(CIP68_VERSION) || !extraConstr || extraConstr.getAlternative() !== 0n) {
      return null;
    }

    const extraFields = extraConstr.getData();
    if (extraFields.getLength() !== 4) return null;
    const rawPolicy = extraFields.get(0).asBoundedBytes();
    const rawProfileId = extraFields.get(1).asBoundedBytes();
    const rawOwnerPkh = extraFields.get(2).asBoundedBytes();
    const rawMetaVer = extraFields.get(3).asInteger();
    if (!rawPolicy || rawPolicy.length !== 28 || !rawProfileId || !rawOwnerPkh || rawOwnerPkh.length !== 28 || rawMetaVer === undefined) {
      return null;
    }
    const extraMetaVersion = Number(rawMetaVer);
    if (!Number.isSafeInteger(extraMetaVersion) || extraMetaVersion < 1) return null;
    const extraProfileId = decodeUtf8(rawProfileId);
    if (!extraProfileId) return null;

    const extra = {
      policyId: hex.encode(rawPolicy),
      profileId: extraProfileId,
      ownerPaymentCredential: hex.encode(rawOwnerPkh),
      metadataVersion: extraMetaVersion,
    };

    const keys = metaMap.getKeys();
    const seen = new Set<string>();
    const raw: Record<string, string | number> = {};
    for (let i = 0; i < keys.getLength(); i++) {
      const keyData = keys.get(i);
      const keyBytes = keyData.asBoundedBytes();
      if (!keyBytes) return null;
      const key = decodeUtf8(keyBytes);
      if (!key || !ALLOWED_KEYS.has(key) || seen.has(key)) return null;
      seen.add(key);

      const valData = metaMap.get(keyData);
      if (!valData) return null;
      if (key === "metadata_version") {
        const num = valData.asInteger();
        if (num === undefined) return null;
        const parsedNum = Number(num);
        if (!Number.isSafeInteger(parsedNum) || parsedNum < 1) return null;
        raw[key] = parsedNum;
      } else {
        const valBytes = valData.asBoundedBytes();
        if (!valBytes) return null;
        const text = decodeUtf8(valBytes);
        if (text === null) return null;
        raw[key] = text;
      }
    }

    if (raw.profile_id !== extra.profileId || raw.metadata_version !== extra.metadataVersion) return null;
    if (raw.avatar_cid && raw.image && raw.image !== `ipfs://${raw.avatar_cid}`) return null;

    const parsedMeta = publicOnchainMetadataSchema.safeParse({
      name: raw.name,
      profileId: raw.profile_id,
      username: raw.username,
      url: raw.url,
      metadataVersion: raw.metadata_version,
      ...(raw.description !== undefined ? { description: raw.description } : {}),
      ...(raw.avatar_cid !== undefined ? { avatarCid: raw.avatar_cid } : {}),
      ...(raw.image !== undefined ? { image: raw.image } : {}),
    });
    if (!parsedMeta.success) return null;

    return { version: CIP68_VERSION, extra, metadata: parsedMeta.data };
  } catch {
    return null;
  }
}
