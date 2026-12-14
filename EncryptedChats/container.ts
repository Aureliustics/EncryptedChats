/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

const signature = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
const encoder = new TextEncoder();
const crcTable = Uint32Array.from({ length: 256 }, (_, index) => {
    let value = index;
    for (let bit = 0; bit < 8; bit++) value = (value >>> 1) ^ (value & 1 ? 0xedb88320 : 0);
    return value >>> 0;
});
export const MAX_CONTAINER_OVERHEAD = 140000;
export function isEncryptedImage(name: string) { return /\.ecimg(?:\.png)?$/i.test(name); }
function crc(bytes: Uint8Array) {
    let value = 0xffffffff;
    for (const byte of bytes) value = (value >>> 8) ^ crcTable[(value ^ byte) & 255];
    return (value ^ 0xffffffff) >>> 0;
}
function chunk(name: string, data: Uint8Array) {
    const out = new Uint8Array(data.length + 12);
    const view = new DataView(out.buffer);
    view.setUint32(0, data.length); out.set(encoder.encode(name), 4); out.set(data, 8);
    view.setUint32(out.length - 4, crc(out.subarray(4, out.length - 4)));
    return out;
}
export async function wrapImage(cipher: Uint8Array, dimensions?: { width: number; height: number; }) {
    const { width, height } = previewDimensions(dimensions);
    const raw = new Uint8Array(height * (width + 1));
    let offset = 0;
    for (let y = 0; y < height; y++) {
        offset++;
        for (let x = 0; x < width; x++) raw[offset++] = cipher[18 + ((y % 16) * 16 + x % 16) % Math.max(1, cipher.length - 18)];
    }
    const deflate = new Uint8Array(await new Response(new Blob([raw]).stream().pipeThrough(new CompressionStream("deflate"))).arrayBuffer());
    const palette = new Uint8Array(256 * 3);
    for (let i = 0; i < 256; i++) palette.set([i, i, i], i * 3);
    const ihdr = new Uint8Array(13);
    const view = new DataView(ihdr.buffer);
    view.setUint32(0, width); view.setUint32(4, height); ihdr[8] = 8; ihdr[9] = 3;
    const chunks = [signature, chunk("IHDR", ihdr), chunk("PLTE", palette), chunk("IDAT", deflate), chunk("ecHd", cipher), chunk("IEND", new Uint8Array())];
    const out = new Uint8Array(chunks.reduce((size, part) => size + part.length, 0));
    offset = 0;
    for (const part of chunks) { out.set(part, offset); offset += part.length; }
    return out;
}
export function unwrapImage(bytes: Uint8Array<ArrayBuffer>) {
    if (!signature.every((value, i) => bytes[i] === value)) return bytes;
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    let cipher: Uint8Array<ArrayBuffer> | undefined;
    for (let offset = 8; offset + 12 <= bytes.length;) {
        const size = view.getUint32(offset);
        if (size > bytes.length - offset - 12) throw new Error("Damaged encrypted PNG. Download the original attachment.");
        const name = new TextDecoder().decode(bytes.subarray(offset + 4, offset + 8));
        if (name === "ecHd") {
            if (cipher || crc(bytes.subarray(offset + 4, offset + 8 + size)) !== view.getUint32(offset + 8 + size)) throw new Error("Damaged encrypted PNG.");
            cipher = bytes.slice(offset + 8, offset + 8 + size);
        }
        offset += size + 12;
        if (name === "IEND") break;
    }
    if (!cipher) throw new Error("Encrypted data missing. Use the original PNG attachment, not a resized preview.");
    return cipher;
}

export function autoLoadImage(clickOnly: boolean, friends: boolean, whitelist: string, sender: string, own: boolean, friend: boolean) {
    return !clickOnly && (own || (friends && friend) || whitelist.split(/[\s,]+/).includes(sender));
}

export function previewDimensions(size?: { width: number; height: number; }) {
    const ratio = size ? Math.min(8, Math.max(1 / 8, size.width / size.height)) : 4 / 3;
    return ratio >= 1.25 ? { width: 400, height: Math.max(50, Math.round(400 / ratio)) }
        : { width: Math.max(50, Math.round(320 * ratio)), height: 320 };
}
