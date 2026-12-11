import { hex } from "@scure/base";
import { canonicalJson } from "./canonical";
import { eventEnvelope, possessionMessage, type DelegationClaims, type SignedEvent, type SocialEvent } from "./contracts";

const browserUnsupported = "Social signing requires a secure browser with Ed25519 and IndexedDB. Open Kalki over HTTPS or localhost in a supported browser.";

function openStore(): Promise<IDBDatabase> {
  if (!globalThis.isSecureContext || !globalThis.crypto?.subtle || !globalThis.indexedDB ||
    typeof String.prototype.isWellFormed !== "function") {
    return Promise.reject(new Error(browserUnsupported));
  }
  return new Promise((resolve, reject) => {
    const request = indexedDB.open("kalki-social-signing", 1);
    request.onupgradeneeded = () => {
      request.result.createObjectStore("keys");
      request.result.createObjectStore("devices");
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(new Error(browserUnsupported));
  });
}

async function stored<T>(store: "keys" | "devices", mode: IDBTransactionMode, operation: (table: IDBObjectStore) => IDBRequest<T>) {
  const db = await openStore();
  try {
    return await new Promise<T>((resolve, reject) => {
      const tx = db.transaction(store, mode);
      const request = operation(tx.objectStore(store));
      tx.oncomplete = () => resolve(request.result);
      tx.onabort = () => reject(new Error("This browser could not access the Kalki device key store."));
    });
  } finally {
    db.close();
  }
}

export async function browserDeviceId(actor: string) {
  const db = await openStore();
  try {
    // A read-write transaction serializes initialization across tabs.
    return await new Promise<string>((resolve, reject) => {
      const tx = db.transaction("devices", "readwrite");
      const store = tx.objectStore("devices");
      const request = store.get(actor);
      let id: string;
      request.onsuccess = () => {
        id = request.result ?? crypto.randomUUID();
        if (!request.result) store.add(id, actor);
      };
      tx.oncomplete = () => resolve(id);
      tx.onabort = () => reject(new Error("This browser could not initialize the Kalki device store."));
    });
  } finally {
    db.close();
  }
}

function isPrivateSigningKey(key: unknown): key is CryptoKey {
  return key instanceof CryptoKey && key.type === "private" && !key.extractable &&
    key.algorithm.name === "Ed25519" && key.usages.length === 1 && key.usages.includes("sign");
}

export async function generateDeviceKey() {
  const db = await openStore();
  db.close();
  try {
    const pair = await crypto.subtle.generateKey("Ed25519", false, ["sign", "verify"]);
    if (!isPrivateSigningKey(pair.privateKey)) throw new Error();
    return { publicKey: hex.encode(new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey))), privateKey: pair.privateKey };
  } catch {
    throw new Error(browserUnsupported);
  }
}

export async function readDeviceKey(id: string) {
  const key: unknown = await stored("keys", "readonly", (table) => table.get(id));
  return isPrivateSigningKey(key) ? key : null;
}

export async function storeDeviceKey(id: string, key: CryptoKey) {
  if (!isPrivateSigningKey(key)) throw new Error("Kalki requires a non-extractable Ed25519 signing key.");
  await stored("keys", "readwrite", (table) => table.add(key, id));
  const persisted = await readDeviceKey(id);
  if (!persisted) throw new Error("This browser could not keep the signing key in IndexedDB.");
  return persisted;
}

export function forgetDeviceKey(id: string) {
  return stored("keys", "readwrite", (table) => table.delete(id));
}

async function sign(key: CryptoKey, bytes: Uint8Array<ArrayBuffer>) {
  if (!isPrivateSigningKey(key)) throw new Error("A local Kalki signing key is required.");
  return hex.encode(new Uint8Array(await crypto.subtle.sign("Ed25519", key, bytes)));
}

export function proveDevicePossession(key: CryptoKey, claims: DelegationClaims) {
  return sign(key, possessionMessage(claims));
}

export async function signSocialEvent(key: CryptoKey, input: SocialEvent): Promise<SignedEvent> {
  const canonical = canonicalJson(eventEnvelope.parse(input));
  return { canonical, signature: await sign(key, new TextEncoder().encode(canonical)) };
}
