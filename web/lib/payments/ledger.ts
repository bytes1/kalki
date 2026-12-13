import { decode, decodeFirst, encode, Tagged, type DecodeOptions } from "cborg";
import { blake2b } from "@noble/hashes/blake2.js";
import { ed25519 } from "@noble/curves/ed25519.js";
import { hex } from "@scure/base";
import { assetUnit, lovelace, outputRef, paymentAddress, refKey, units } from "./contracts";

const cborOptions = {
  useMaps: true, strict: true, rejectDuplicateMapKeys: true, allowIndefinite: false,
  allowUndefined: false, allowNaN: false, allowInfinity: false, tags: { 258: (decodeSet) => decodeSet() },
} satisfies DecodeOptions;
export type Ref = { txHash: string; index: number };
export type Value = Record<string, bigint>;
export type Output = { address: string; value: Value };
export type Coin = Ref & Output;

function fail(): never { throw new Error("Unsupported or inconsistent Cardano transaction."); }
function fromHex(value: string, max = 65_536) {
  if (value.length > max || !/^(?:[a-f0-9]{2})+$/i.test(value)) fail();
  return hex.decode(value.toLowerCase());
}
function asBytes(value: unknown, length?: number) {
  if (!(value instanceof Uint8Array) || (length !== undefined && value.length !== length)) fail();
  return value;
}
function quantity(value: unknown): bigint {
  if (typeof value !== "bigint" && (typeof value !== "number" || !Number.isSafeInteger(value))) fail();
  return BigInt(units.parse(String(value)));
}
function readRef(value: unknown): Ref {
  if (!Array.isArray(value) || value.length !== 2) fail();
  return outputRef.parse({ txHash: hex.encode(asBytes(value[0], 32)), index: value[1] });
}
function outputValue(value: unknown): Value {
  if (!Array.isArray(value)) return { lovelace: quantity(value) };
  const [coin, policyMap] = value;
  if (value.length !== 2 || !(policyMap instanceof Map) || !policyMap.size) fail();
  const amounts: Value = { lovelace: quantity(coin) };
  for (const [policy, tokens] of policyMap) {
    const prefix = hex.encode(asBytes(policy, 28));
    if (!(tokens instanceof Map) || !tokens.size) fail();
    for (const [name, count] of tokens) {
      const key = assetUnit.parse(prefix + hex.encode(asBytes(name)));
      if (amounts[key]) fail();
      amounts[key] = quantity(count);
    }
  }
  return amounts;
}
function readOutput(value: unknown): Output {
  let address: unknown, raw: unknown;
  if (Array.isArray(value) && value.length === 2) [address, raw] = value;
  else if (value instanceof Map && value.size === 2) { address = value.get(0); raw = value.get(1); }
  else fail();
  const parsed = paymentAddress(hex.encode(asBytes(address)));
  if (!parsed) fail();
  return { address: parsed.address, value: outputValue(raw) };
}
export function readWalletCoin(encoded: string): Coin {
  const value: unknown = decode(fromHex(encoded, 32_768), { ...cborOptions, allowIndefinite: true });
  if (!Array.isArray(value) || value.length !== 2) fail();
  return { ...readRef(value[0]), ...readOutput(value[1]) };
}
export function readPaymentTx(encoded: string) {
  const bytes = fromHex(encoded);
  if (bytes[0] !== 0x84) fail();
  const [body, rest] = decodeFirst(bytes.subarray(1), cborOptions);
  const bodyBytes = bytes.subarray(1, bytes.length - rest.length);
  const [witnesses, tail] = decodeFirst(rest, cborOptions);
  if (!(body instanceof Map) || !(witnesses instanceof Map) || witnesses.size !== 0 ||
    tail.length !== 2 || tail[0] !== 0xf5 || tail[1] !== 0xf6 ||
    [...body.keys()].some((key) => ![0, 1, 2, 3, 15].includes(key)) ||
    (body.has(15) && body.get(15) !== 0)) fail();
  const inputs = body.get(0), outputs = body.get(1), slot = body.get(3);
  if (!Array.isArray(inputs) || !inputs.length || inputs.length > 32 ||
    !Array.isArray(outputs) || !outputs.length || outputs.length > 8 ||
    !Number.isSafeInteger(slot) || slot <= 0) fail();
  const refs = inputs.map(readRef);
  if (new Set(refs.map(refKey)).size !== refs.length) fail();
  return { hash: hex.encode(blake2b(bodyBytes, { dkLen: 32 })), bodyBytes, inputs: refs, outputs: outputs.map(readOutput),
    fee: quantity(body.get(2)), expiresSlot: slot as number };
}
export function valuesEqual(left: Value, right: Value) {
  return Object.keys(left).length === Object.keys(right).length &&
    Object.entries(left).every(([unit, amount]) => right[unit] === amount);
}

export type PaymentShape = { sender: string; recipient: string; asset: string; amount: string; outputLovelace: string };
export function inspectPayment(unsigned: string, expected: PaymentShape) {
  const tx = readPaymentTx(unsigned);
  const sender = paymentAddress(expected.sender), recipient = paymentAddress(expected.recipient);
  const amount = BigInt(expected.amount), coin = BigInt(expected.outputLovelace);
  const received: Value = expected.asset === lovelace ? { lovelace: amount } : { lovelace: coin, [expected.asset]: amount };
  const paid = tx.outputs.filter(({ address }) => address === expected.recipient);
  if (!sender || !recipient || sender.credentialHash === recipient.credentialHash || paid.length !== 1 ||
    !valuesEqual(paid[0].value, received) || (expected.asset === lovelace && coin !== amount) ||
    tx.outputs.some(({ address }) => address !== expected.recipient && address !== expected.sender) ||
    tx.fee > 2_000_000n) fail();
  return { ...tx, outputIndex: tx.outputs.indexOf(paid[0]) };
}

export function assertConservation(inputs: Coin[], output: Output[], fee: bigint) {
  const result = new Map<string, bigint>();
  for (const [group, sign] of [[inputs, 1n], [output, -1n]] as const) {
    for (const { value } of group) {
      for (const [unit, quantity] of Object.entries(value)) result.set(unit, (result.get(unit) ?? 0n) + quantity * sign);
    }
  }
  result.set(lovelace, (result.get(lovelace) ?? 0n) - fee);
  if ([...result.values()].some((amount) => amount !== 0n)) fail();
}

export function attachPaymentWitness(unsigned: string, witness: string, sender: string) {
  const tx = readPaymentTx(unsigned);
  const bytes = fromHex(witness, 4096);
  const decoded: unknown = decode(bytes, { ...cborOptions, allowIndefinite: true });
  if (!(decoded instanceof Map) || decoded.size !== 1) fail();
  const signatures = decoded.get(0);
  if (!Array.isArray(signatures) || signatures.length !== 1 || !Array.isArray(signatures[0]) || signatures[0].length !== 2) fail();
  const [publicKey, signature] = signatures[0];
  const key = asBytes(publicKey, 32);
  if (hex.encode(blake2b(key, { dkLen: 28 })) !== paymentAddress(sender)?.credentialHash ||
    !ed25519.verify(asBytes(signature, 64), hex.decode(tx.hash), key, { zip215: false })) fail();
  // Use the same Conway set tag as the MeshJS body and preserve the signed body bytes.
  const witnessSet = encode(new Map([[0, new Tagged(258, signatures)]]));
  return hex.encode(new Uint8Array([0x84, ...tx.bodyBytes, ...witnessSet, 0xf5, 0xf6]));
}
