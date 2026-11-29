// A draft packed into a URL, so a trail can be sent to someone with no server behind it.
// The hash carries deflated JSON in base64url: a forty-line draft is a link of a kilobyte or so.

import { type Doc, newDoc, newRev } from "./store";

/** The wire shape: one tuple per sentence, [text, banked, note]. Blank lines are left out. */
type Packed = { v: 1; id: string; t: string; u?: 1; r: [string, 0 | 1, string][] };

const CODEC = "deflate-raw";

function toBase64url(bytes: Uint8Array): string {
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function fromBase64url(s: string): Uint8Array {
  const b64 = s.replace(/-/g, "+").replace(/_/g, "/");
  return Uint8Array.from(atob(b64 + "=".repeat((4 - (b64.length % 4)) % 4)), (c) => c.charCodeAt(0));
}

async function pump(bytes: Uint8Array, stream: CompressionStream | DecompressionStream): Promise<Uint8Array> {
  const out = new Blob([bytes as BlobPart]).stream().pipeThrough(stream);
  return new Uint8Array(await new Response(out).arrayBuffer());
}

const canDeflate = () => typeof CompressionStream !== "undefined" && typeof DecompressionStream !== "undefined";

/** The payload for `#/s/<payload>`: a leading `z` for deflated JSON, `j` for plain, so either end can tell. */
export async function encodeDoc(d: Doc): Promise<string> {
  const packed: Packed = {
    v: 1,
    id: d.id,
    t: d.title,
    ...(d.asTyped ? { u: 1 } : {}),
    r: d.revs.filter((r) => r.text.trim()).map((r) => [r.text.trim(), r.banked ? 1 : 0, r.note.trim()]),
  };
  const json = new TextEncoder().encode(JSON.stringify(packed));
  if (canDeflate()) return "z" + toBase64url(await pump(json, new CompressionStream(CODEC)));
  return "j" + toBase64url(json);
}

/** A doc rebuilt from a payload, with fresh revision ids; null if the link is not one of ours. */
export async function decodeDoc(payload: string): Promise<Doc | null> {
  try {
    const kind = payload[0];
    const bytes = fromBase64url(payload.slice(1));
    const json = kind === "z" ? await pump(bytes, new DecompressionStream(CODEC)) : bytes;
    const packed = JSON.parse(new TextDecoder().decode(json)) as Packed;
    if (packed.v !== 1 || !Array.isArray(packed.r) || !packed.r.length) return null;
    const d = newDoc(typeof packed.t === "string" && packed.t ? packed.t : "Untitled");
    if (typeof packed.id === "string" && /^[a-z0-9]+$/i.test(packed.id)) d.id = packed.id;
    if (packed.u) d.asTyped = true;
    d.revs = packed.r.map(([text, banked, note]) => ({ ...newRev(String(text)), banked: banked === 1, note: String(note ?? "") }));
    return d;
  } catch {
    return null;
  }
}

/** The full link for a payload, against wherever the app is served from. */
export const shareUrl = (payload: string) => `${location.origin}${location.pathname}#/s/${payload}`;
