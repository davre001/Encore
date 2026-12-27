import * as api from "@/api/client";
import { createCanceledError, createHttpError, isCanceledAuthError } from "@/lib/authErrors";
import type { AuthSession } from "@/types";

const DEVICE_PASSKEY_PREFIX = "encore.passkey.device.";

function b64urlToBuffer(b64url: string): ArrayBuffer {
  const padded = b64url.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (b64url.length % 4)) % 4);
  const binary = window.atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes.buffer;
}

function bufferToB64url(buf: ArrayBuffer): string {
  const bytes = new Uint8Array(buf);
  let binary = "";
  for (let i = 0; i < bytes.byteLength; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return window.btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

export function supportsPasskeys(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof window.PublicKeyCredential !== "undefined" &&
    Boolean(navigator.credentials?.create) &&
    Boolean(navigator.credentials?.get)
  );
}

export function hasLocalDevicePasskey(userId: string): boolean {
  if (typeof window === "undefined") return false;
  return Boolean(window.localStorage.getItem(`${DEVICE_PASSKEY_PREFIX}${userId}`));
}

export function markLocalDevicePasskey(userId: string): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(`${DEVICE_PASSKEY_PREFIX}${userId}`, String(Date.now()));
  } catch {
    /* ignore storage quota errors */
  }
}

/** Generate and register a device-bound passkey for the currently signed-in user. */
export async function registerDevicePasskey(userId: string): Promise<boolean> {
  if (!supportsPasskeys()) return false;
  const opts = await api.getPasskeyRegisterOptions();
  const publicKey: PublicKeyCredentialCreationOptions = {
    challenge: b64urlToBuffer(opts.challenge),
    rp: opts.rp,
    user: {
      id: b64urlToBuffer(opts.user.id),
      name: opts.user.name,
      displayName: opts.user.displayName,
    },
    pubKeyCredParams: opts.pubKeyCredParams,
    timeout: opts.timeout ?? 60000,
    attestation: (opts.attestation as AttestationConveyancePreference) ?? "none",
    authenticatorSelection: opts.authenticatorSelection,
    excludeCredentials: (opts.excludeCredentials ?? []).map((c: { id: string; type: PublicKeyCredentialType }) => ({
      id: b64urlToBuffer(c.id),
      type: c.type,
    })),
  };

  const credential = (await navigator.credentials.create({
    publicKey,
  })) as PublicKeyCredential | null;
  if (!credential) return false;

  const response = credential.response as AuthenticatorAttestationResponse;
  const publicKeyBytes =
    typeof response.getPublicKey === "function" ? response.getPublicKey() : null;
  const transports =
    typeof response.getTransports === "function" ? response.getTransports() : [];

  await api.verifyPasskeyRegister({
    credentialId: bufferToB64url(credential.rawId),
    publicKey: publicKeyBytes ? bufferToB64url(publicKeyBytes) : "",
    clientDataJSON: bufferToB64url(response.clientDataJSON),
    transports,
  });
  markLocalDevicePasskey(userId);
  return true;
}

/** Sign in using a passkey registered on this device. */
export async function signInWithPasskey(email?: string): Promise<AuthSession> {
  if (!supportsPasskeys()) {
    throw createHttpError(501);
  }
  const opts = await api.getPasskeyLoginOptions(email);
  const publicKey: PublicKeyCredentialRequestOptions = {
    challenge: b64urlToBuffer(opts.challenge),
    rpId: opts.rpId,
    timeout: opts.timeout ?? 60000,
    userVerification: (opts.userVerification as UserVerificationRequirement) ?? "preferred",
    allowCredentials: (opts.allowCredentials ?? []).map((c: { id: string; type: PublicKeyCredentialType }) => ({
      id: b64urlToBuffer(c.id),
      type: c.type,
    })),
  };

  let credential: PublicKeyCredential | null;
  try {
    credential = (await navigator.credentials.get({
      publicKey,
    })) as PublicKeyCredential | null;
  } catch (err) {
    if (isCanceledAuthError(err)) {
      throw createCanceledError();
    }
    throw err;
  }
  if (!credential) {
    throw createCanceledError();
  }

  const response = credential.response as AuthenticatorAssertionResponse;
  return api.verifyPasskeyLogin({
    credentialId: bufferToB64url(credential.rawId),
    clientDataJSON: bufferToB64url(response.clientDataJSON),
  });
}

/** Complete admin step-up verification using a registered passkey. */
export async function verifyAdminPasskeyStepUp() {
  if (!supportsPasskeys()) {
    throw createHttpError(501);
  }
  const opts = await api.getAdminPasskeyOptions();
  const publicKey: PublicKeyCredentialRequestOptions = {
    challenge: b64urlToBuffer(opts.challenge),
    rpId: opts.rpId,
    timeout: opts.timeout ?? 60000,
    userVerification: (opts.userVerification as UserVerificationRequirement) ?? "preferred",
    allowCredentials: (opts.allowCredentials ?? []).map((c: { id: string; type: PublicKeyCredentialType }) => ({
      id: b64urlToBuffer(c.id),
      type: c.type,
    })),
  };

  let credential: PublicKeyCredential | null;
  try {
    credential = (await navigator.credentials.get({
      publicKey,
    })) as PublicKeyCredential | null;
  } catch (err) {
    if (isCanceledAuthError(err)) {
      throw createCanceledError();
    }
    throw err;
  }
  if (!credential) {
    throw createCanceledError();
  }

  const response = credential.response as AuthenticatorAssertionResponse;
  return api.verifyAdminPasskey({
    credentialId: bufferToB64url(credential.rawId),
    clientDataJSON: bufferToB64url(response.clientDataJSON),
  });
}
