"use client";

import Link from "next/link";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { ProfilePanel } from "@/components/profile/profile-panel";
import { OnchainProfilePanel } from "@/components/profile/onchain-profile-panel";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { useKalkiWallet } from "@/components/wallet/wallet-provider";
import { usePublicationAccount } from "@/components/social/publication-account";
import type { WalletSession } from "@/lib/auth/contracts";
import { browserDeviceId, forgetDeviceKey, readDeviceKey, signSocialEvent } from "@/lib/social-signing/browser";
import { authorizeBrowserDevice, requestSocial, SocialRequestFailure } from "@/lib/social-signing/client";
import {
  profileFields, profileUpdateScope, registrationInput, socialVersion,
  type AuthorizedDevice, type ProfileFields, type PublicProfile, type SignedEvent,
} from "@/lib/social-signing/contracts";
import { canonicalJson } from "@/lib/social-signing/canonical";

type BrowserDevice = { id: string; local: Set<string> };
const dateFormat = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });

function fieldValues(form: HTMLFormElement): ProfileFields {
  const values = new FormData(form);
  return {
    displayName: String(values.get("displayName") ?? "").trim(),
    bio: String(values.get("bio") ?? ""),
    website: String(values.get("website") ?? "").trim(),
  };
}

async function loadProfile() {
  return (await requestSocial<{ profile: PublicProfile | null }>("me/profile")).profile;
}

async function inspectBrowserDevice(actor: string, devices: AuthorizedDevice[]): Promise<BrowserDevice> {
  const id = await browserDeviceId(actor);
  const related = devices.filter((device) => device.deviceId === id);
  const local = await Promise.all(related.map(async (device) => await readDeviceKey(device.id) ? device.id : null));
  return { id, local: new Set(local.filter((key) => key !== null)) };
}

function getMessage(error: unknown) {
  return error instanceof Error ? error.message : "Kalki could not complete this request.";
}

function ProfileFieldsForm({ profile, submit, busy, disabled = false }: {
  profile?: PublicProfile;
  submit: (form: HTMLFormElement) => void;
  busy: boolean;
  disabled?: boolean;
}) {
  return (
    <form className="profile-form" onSubmit={(event) => {
      event.preventDefault();
      submit(event.currentTarget);
    }}>
      {!profile && <label>Username<Input name="handle" required minLength={3} maxLength={24} autoComplete="off" aria-describedby="username-note" /></label>}
      {!profile && <p id="username-note" className="detail-note">Choose 3–24 letters, digits or interior underscores. Your username sets your permanent public URL.</p>}
      <label>Display name<Input name="displayName" defaultValue={profile?.displayName} required maxLength={60} /></label>
      <label>Bio<Textarea name="bio" defaultValue={profile?.bio} maxLength={280} rows={3} /></label>
      <label>Website<Input name="website" type="url" defaultValue={profile?.website} maxLength={300} placeholder="https://example.com" /></label>
      <Button type="submit" disabled={busy || disabled}>{profile ? "Sign and save profile" : "Create profile"}</Button>
    </form>
  );
}

function ManageProfile({ profile, session, onSave }: {
  profile: PublicProfile;
  session: WalletSession;
  onSave: (profile: PublicProfile) => void;
}) {
  const wallet = useKalkiWallet();
  const [state, setState] = useState<BrowserDevice | null>(null);
  const [remote, setRemote] = useState<AuthorizedDevice[]>([]);
  const [storageError, setStorageError] = useState("");
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const pending = useRef<{ fields: string; event: SignedEvent } | null>(null);
  const current = remote.find((device) => device.deviceId === state?.id);
  const usable = current?.active && current.scopes.includes(profileUpdateScope) && state?.local.has(current.id);
  const connected = wallet.mismatch ? null : wallet.connection;

  async function refreshDevices() {
    // Remote devices stay manageable when local storage is unavailable.
    const { devices } = await requestSocial<{ devices: AuthorizedDevice[] }>("delegations");
    setRemote(devices);
    try {
      setState(await inspectBrowserDevice(profile.id, devices));
      setStorageError("");
    } catch (problem) {
      setState(null);
      setStorageError(getMessage(problem));
    }
  }

  useEffect(() => {
    let current = true;
    void requestSocial<{ devices: AuthorizedDevice[] }>("delegations").then(async ({ devices }) => {
      if (!current) return;
      setRemote(devices);
      try {
        const local = await inspectBrowserDevice(profile.id, devices);
        if (current) setState(local);
      } catch (problem) {
        if (current) setStorageError(getMessage(problem));
      }
    }).catch((problem) => { if (current) setError(getMessage(problem)); });
    return () => { current = false; };
  }, [profile.id]);

  async function run(operation: () => Promise<void>) {
    setBusy(true);
    setError("");
    setMessage("");
    try {
      await operation();
    } catch (problem) {
      setError(getMessage(problem));
    } finally {
      setBusy(false);
    }
  }

  function authorize(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!connected || !state || busy) return;
    const label = String(new FormData(event.currentTarget).get("label") ?? "").trim();
    if (!label) {
      setError("Enter a device name.");
      return;
    }
    void run(async () => {
      try {
        await authorizeBrowserDevice(connected.api, session, {
          actor: profile.id, deviceId: state.id, label, replaces: current?.id ?? null,
          scopes: current ? [profileUpdateScope, ...current.scopes.filter((scope) => scope !== profileUpdateScope)] : undefined,
        });
        setMessage(current ? "Device key rotated." : "This browser is authorized.");
      } finally {
        // Reconcile a successful authorization even when its response was lost.
        await refreshDevices().catch(() => {});
      }
    });
  }

  function save(form: HTMLFormElement) {
    const parsed = profileFields.safeParse(fieldValues(form));
    if (!parsed.success) {
      setError(parsed.error.issues[0].message);
      return;
    }
    if (busy) return;
    void run(async () => {
      const fields = canonicalJson(parsed.data);
      if (pending.current?.fields !== fields) {
        pending.current = null;
        const { devices } = await requestSocial<{ devices: AuthorizedDevice[] }>("delegations");
        const fresh = await inspectBrowserDevice(profile.id, devices);
        const device = devices.find((item) => item.deviceId === fresh.id && item.scopes.includes(profileUpdateScope) && fresh.local.has(item.id));
        const key = device && await readDeviceKey(device.id);
        if (!device?.active || !key) {
          await refreshDevices();
          throw new Error("Authorize this browser before updating your public profile.");
        }
        const signed = await signSocialEvent(key, {
          version: socialVersion, domain: "kalki.social.v1", environment: session.networkScope, actor: profile.id,
          delegationId: device.id, seq: String(BigInt(device.lastSequence) + BigInt(1)), type: profileUpdateScope,
          payload: parsed.data, clientCreatedAt: new Date().toISOString(),
        });
        pending.current = { fields, event: signed };
      }
      try {
        await requestSocial("events", pending.current.event);
      } catch (problem) {
        if (problem instanceof SocialRequestFailure && problem.status >= 400 && problem.status < 500) {
          pending.current = null;
          await refreshDevices().catch(() => {});
        }
        throw problem;
      }
      setMessage("Public profile updated.");
      const updated = await loadProfile();
      if (updated) onSave(updated);
      pending.current = null;
    });
  }

  function revoke(device: AuthorizedDevice) {
    if (busy) return;
    void run(async () => {
      await requestSocial("delegations/" + device.id + "/revoke", {});
      await forgetDeviceKey(device.id).catch(() => {});
      setRemote((previous) => previous.filter(({ id }) => id !== device.id));
      setMessage("Device authorization revoked.");
      await refreshDevices();
    });
  }

  return (
    <>
      <div className="detail-stack profile-settings">
        <section className="detail-panel" aria-labelledby="edit-profile">
          <div className="profile-section-heading"><h2 id="edit-profile">Edit public profile</h2><Button variant="outline" size="sm" asChild><Link href={"/u/" + profile.handle}>View public profile</Link></Button></div>
          {!usable && <p className="detail-note">Authorize this browser to sign changes to your public profile.</p>}
          <ProfileFieldsForm key={profile.updatedAt} profile={profile} submit={save} busy={busy} disabled={!usable} />
        </section>
        <section className="detail-panel" aria-labelledby="device-settings">
          <h2 id="device-settings">Authorized devices</h2>
          <p>Device keys last seven days. Signing out ends your web session. Use Revoke to end a device authorization.</p>
          {storageError && <p className="wallet-notice" role="status">{storageError}</p>}
          {!connected && (
            <Button variant="outline" onClick={(event) => wallet.showWallet(event.currentTarget)} disabled={busy}>
              {wallet.mismatch ? "Review connected wallet" : "Connect wallet for authorization"}
            </Button>
          )}
          {state && (
            <form className="profile-form" onSubmit={authorize}>
              <label>Device name<Input key={current?.id} name="label" required maxLength={60} defaultValue={current?.label ?? "This browser"} /></label>
              <Button type="submit" variant="outline" disabled={!connected || busy}>
                {current ? "Rotate this browser key" : "Authorize this browser"}
              </Button>
            </form>
          )}
          {remote.length > 0 && <ul className="profile-devices">
            {remote.map((device) => (
                <li key={device.id}>
                  <div><strong>{device.label}</strong>{state?.id === device.deviceId && device.label !== "This browser" && <span className="detail-note"> · This browser</span>}
                    <p className="detail-note">{device.active ? "Expires" : "Expired"} <time dateTime={device.expiresAt}>{dateFormat.format(new Date(device.expiresAt))}</time></p>
                    <p className="detail-note">{device.scopes.join(", ")}</p>
                  </div>
                  <Button size="sm" variant="outline" disabled={busy} aria-label={"Revoke " + device.label} onClick={() => revoke(device)}>Revoke</Button>
                </li>
            ))}
          </ul>}
          <Button size="sm" variant="ghost" disabled={busy} onClick={() => void run(refreshDevices)}>Refresh devices</Button>
        </section>
        <OnchainProfilePanel profile={profile} />
        {error && <p role="alert" className="wallet-notice">{error}</p>}
        {message && <p role="status" className="wallet-notice">{message}</p>}
      </div>
    </>
  );
}

function SignedInProfile({ session }: { session: WalletSession }) {
  const { changed } = usePublicationAccount();
  const [profile, setProfile] = useState<PublicProfile | null | undefined>(undefined);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let current = true;
    void loadProfile().then((result) => { if (current) setProfile(result); })
      .catch((problem) => { if (current) setError(getMessage(problem)); });
    return () => { current = false; };
  }, []);

  async function register(form: HTMLFormElement) {
    const values = new FormData(form);
    const parsed = registrationInput.safeParse({ ...fieldValues(form), handle: String(values.get("handle") ?? "") });
    if (!parsed.success) {
      setError(parsed.error.issues[0].message);
      return;
    }
    setBusy(true);
    setError("");
    try {
      const { profile } = await requestSocial<{ profile: PublicProfile }>("me/profile", parsed.data);
      setProfile(profile);
      changed();
    } catch (problem) {
      setError(getMessage(problem));
      await loadProfile().then((existing) => { if (existing) setProfile(existing); }).catch(() => {});
    } finally {
      setBusy(false);
    }
  }

  if (profile) return <ManageProfile profile={profile} session={session} onSave={setProfile} />;
  return (
    <div className="detail-stack profile-settings">
      {profile === undefined
        ? (error ? <Button variant="outline" onClick={() => void loadProfile().then(setProfile).catch((problem) => setError(getMessage(problem)))}>Retry loading profile</Button> : <p role="status">Loading profile…</p>)
        : <section className="detail-panel"><h2>Create your public profile</h2><ProfileFieldsForm busy={busy} submit={(form) => void register(form)} /></section>}
      {error && <p role="alert" className="wallet-notice">{error}</p>}
    </div>
  );
}

export function ProfileSettings() {
  const { session } = useKalkiWallet();
  return session
    ? <SignedInProfile key={session.verifiedAddress + ":" + session.expiresAt} session={session} />
    : <ProfilePanel />;
}
