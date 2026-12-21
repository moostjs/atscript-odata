import type { ValueHelpDocument } from "../edm/value-help-document";

/**
 * The digest of a `$metadata` document: what the generator records and the hosts compare a live
 * document with. 64 bits of two 32-bit lanes (FNV-1a and a multiplicative mix), not a security
 * hash: it tells whether a document is the saved one, nothing more.
 *
 * The text is normalized first, so a copy saved from a browser or checked out with other line
 * ends gives the digest of the document the service sends: a byte order mark is dropped, line
 * ends become `\n`, whitespace between two tags is removed, and the text is trimmed. Any other
 * difference (entities, attribute order, quotes) gives another digest.
 */
export function metadataDigest(text: string): string {
  const normalized = text.replace(/^﻿/, "").replace(/\r\n?/g, "\n").replace(/>\s+</g, "><").trim();
  let a = 0x811c9dc5;
  let b = normalized.length;
  for (let i = 0; i < normalized.length; i++) {
    const code = normalized.charCodeAt(i);
    a = Math.imul(a ^ code, 0x01000193);
    b = Math.imul(b ^ code, 0x5bd1e995);
    b ^= b >>> 13;
  }
  return `${hex(a)}${hex(b)}`;
}

const hex = (n: number) => (n >>> 0).toString(16).padStart(8, "0");

/** The digest of a read value-help document, `null` for one that could not be read. */
export function digestOf(document: ValueHelpDocument | undefined): string | null {
  return typeof document === "string" ? metadataDigest(document) : null;
}
