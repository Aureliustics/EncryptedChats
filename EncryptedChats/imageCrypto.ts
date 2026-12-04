/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

export const MAX_IMAGE_BYTES = 8 * 1024 * 1024;
const encoder = new TextEncoder();
const header = encoder.encode("ECIMG1");

export function imageMime(bytes: Uint8Array): string | null {
    if (bytes.length < 12) return null;
    if ([137, 80, 78, 71, 13, 10, 26, 10].every((value, i) => bytes[i] === value)) return "image/png";
    if (bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255) return "image/jpeg";
    const text = new TextDecoder().decode(bytes.subarray(0, 12));
    if (text.startsWith("GIF87a") || text.startsWith("GIF89a")) return "image/gif";
    if (text.startsWith("RIFF") && text.slice(8, 12) === "WEBP") return "image/webp";
    return null;
}

export async function encryptImage(key: CryptoKey, bytes: Uint8Array<ArrayBuffer>, channel: string, sender: string) {
    if (bytes.length > MAX_IMAGE_BYTES) throw new Error("Encrypted images are limited to 8 MiB.");
    if (!imageMime(bytes)) throw new Error("Choose a PNG, JPEG, GIF or WebP image. SVG is not supported.");
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const cipher = await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: encoder.encode(`ECIMG1/${channel}/${sender}`), tagLength: 128 }, key, bytes);
    const result = new Uint8Array(header.length + iv.length + cipher.byteLength);
    result.set(header); result.set(iv, header.length); result.set(new Uint8Array(cipher), header.length + iv.length);
    return result;
}

export async function decryptImage(key: CryptoKey, bytes: Uint8Array<ArrayBuffer>, channel: string, sender: string) {
    if (bytes.length < 34 || bytes.length > MAX_IMAGE_BYTES + 34 || !header.every((value, i) => bytes[i] === value)) throw new Error("Invalid encrypted image.");
    const plaintext = new Uint8Array(await crypto.subtle.decrypt({ name: "AES-GCM", iv: bytes.slice(6, 18), additionalData: encoder.encode(`ECIMG1/${channel}/${sender}`), tagLength: 128 }, key, bytes.slice(18)));
    const mime = imageMime(plaintext);
    if (!mime) throw new Error("Decrypted attachment is not a supported image.");
    return { bytes: plaintext, mime };
}
