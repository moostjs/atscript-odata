import { invalidValue } from "./errors";

const BASE64 = /^[A-Za-z0-9+/]*={0,2}$/;

function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(binary);
}

/**
 * Standard, padded base64 from a base64 or base64url string (padding optional) or from bytes.
 */
export function toBase64(value: unknown): string {
  if (value instanceof Uint8Array) return bytesToBase64(value);
  if (value instanceof ArrayBuffer) return bytesToBase64(new Uint8Array(value));
  if (typeof value === "string") {
    const text = value.replace(/\s+/g, "").replace(/-/g, "+").replace(/_/g, "/");
    const bare = text.replace(/=+$/, "");
    if (BASE64.test(text) && bare.length % 4 !== 1) {
      return bare.padEnd(Math.ceil(bare.length / 4) * 4, "=");
    }
  }
  throw invalidValue(value, "Edm.Binary", "expected base64");
}

/** Upper-case hex digits of a base64 value, as the v2 `binary'…'` literal wants them. */
export function base64ToHex(base64: string): string {
  const binary = atob(base64);
  let hex = "";
  for (let i = 0; i < binary.length; i++) {
    hex += binary.charCodeAt(i).toString(16).padStart(2, "0");
  }
  return hex.toUpperCase();
}

/** The URL-safe alphabet OData 4 uses for binary literals. Padding is kept. */
export function base64ToUrl(base64: string): string {
  return base64.replace(/\+/g, "-").replace(/\//g, "_");
}
