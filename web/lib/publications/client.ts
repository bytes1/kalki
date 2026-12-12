import { browserDeviceId, readDeviceKey, signSocialEvent } from "@/lib/social-signing/browser";
import { requestSocial, SocialRequestFailure } from "@/lib/social-signing/client";
import { signedEventInput, type AuthorizedDevice, type EventReceipt, type SignedEvent, type SocialEvent } from "@/lib/social-signing/contracts";
import type { ReadyMedia } from "./contracts";

export async function localDevice(actor: string) {
  const [{ devices }, id] = await Promise.all([
    requestSocial<{ devices: AuthorizedDevice[] }>("delegations"), browserDeviceId(actor),
  ]);
  const device = devices.find((item) => item.deviceId === id);
  const key = device && await readDeviceKey(device.id);
  return { id, device, key };
}

const memory = new Map<string, SignedEvent>();

export function pendingPublication(slot: string) {
  const inMemory = memory.get(slot);
  if (inMemory) return inMemory;
  try {
    const value = sessionStorage.getItem(slot);
    const parsed = value && signedEventInput.safeParse(JSON.parse(value));
    return parsed && parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

function setPending(slot: string, event: SignedEvent | null) {
  if (event) memory.set(slot, event);
  else memory.delete(slot);
  try {
    if (event) sessionStorage.setItem(slot, JSON.stringify(event));
    else sessionStorage.removeItem(slot);
  } catch {}
}

export class DeviceAuthorizationRequired extends Error {}

export async function submitPublication(
  slot: string,
  actor: string,
  action: SocialEvent["type"],
  prepare: (delegation: AuthorizedDevice) => Promise<SocialEvent>,
) {
  async function submit() {
    let pending = pendingPublication(slot);
    if (!pending) {
      const { device, key } = await localDevice(actor);
      if (!device?.active || !key || !device.scopes.includes(action)) throw new DeviceAuthorizationRequired();
      pending = await signSocialEvent(key, await prepare(device));
      setPending(slot, pending);
    }
    try {
      const { receipt } = await requestSocial<{ receipt: EventReceipt }>("events", pending);
      setPending(slot, null);
      return receipt;
    } catch (error) {
      if (error instanceof SocialRequestFailure && error.status >= 400 && error.status < 500 && error.status !== 429) {
        setPending(slot, null);
      }
      throw error;
    }
  }

  return navigator.locks ? navigator.locks.request("kalki.social.publish:" + actor, submit) : submit();
}

export function uploadImage(file: File, actor: string, progress: (value: number) => void) {
  return new Promise<ReadyMedia>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", "/api/v1/media/upload");
    xhr.responseType = "json";
    xhr.timeout = 45_000;
    xhr.setRequestHeader("Content-Type", file.type);
    xhr.setRequestHeader("X-Kalki-Public-IPFS", "confirmed");
    xhr.setRequestHeader("X-Kalki-Actor", actor);
    xhr.upload.onprogress = (event) => { if (event.lengthComputable) progress(Math.round(event.loaded / event.total * 100)); };
    const failed = () => reject(new Error("The image upload did not finish. Your draft is still available."));
    xhr.onerror = failed;
    xhr.ontimeout = failed;
    xhr.onload = () => {
      if (xhr.status === 201 && xhr.response?.media) resolve(xhr.response.media as ReadyMedia);
      else reject(new Error(xhr.response?.error?.message ?? "Kalki could not upload this image."));
    };
    xhr.send(file);
  });
}
