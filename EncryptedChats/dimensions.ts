/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

export function imageDimensions(bytes: Uint8Array): { width: number; height: number; } | undefined {
    if (bytes.length < 24) return;
    const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const text = new TextDecoder().decode(bytes.subarray(0, 16));
    let width = 0; let height = 0;
    if (bytes[0] === 137 && text.slice(1, 4) === "PNG") { width = v.getUint32(16); height = v.getUint32(20); }
    else if (text.startsWith("GIF8")) { width = v.getUint16(6, true); height = v.getUint16(8, true); }
    else if (text.startsWith("RIFF") && text.slice(8, 12) === "WEBP") {
        if (text.slice(12, 16) === "VP8X" && bytes.length >= 30) {
            width = 1 + bytes[24] + (bytes[25] << 8) + (bytes[26] << 16);
            height = 1 + bytes[27] + (bytes[28] << 8) + (bytes[29] << 16);
        } else if (text.slice(12, 16) === "VP8L" && bytes.length >= 25 && bytes[20] === 47) {
            width = 1 + (v.getUint32(21, true) & 0x3fff); height = 1 + ((v.getUint32(21, true) >>> 14) & 0x3fff);
        } else if (text.slice(12, 16) === "VP8 " && bytes.length >= 30 && bytes[23] === 157 && bytes[24] === 1 && bytes[25] === 42) {
            width = v.getUint16(26, true) & 0x3fff; height = v.getUint16(28, true) & 0x3fff;
        }
    } else if (bytes[0] === 255 && bytes[1] === 216) {
        for (let i = 2; i + 4 < bytes.length;) {
            if (bytes[i++] !== 255) break;
            while (bytes[i] === 255) i++;
            const marker = bytes[i++];
            if (marker === 218 || marker === 217) break;
            if (marker === 1 || (marker >= 208 && marker <= 215)) continue;
            if (i + 2 > bytes.length) break;
            const size = v.getUint16(i);
            if (size < 2 || i + size > bytes.length) break;
            if ([192, 193, 194, 195, 197, 198, 199, 201, 202, 203, 205, 206, 207].includes(marker) && size >= 7) {
                height = v.getUint16(i + 3); width = v.getUint16(i + 5); break;
            }
            i += size;
        }
    }
    if (width > 0 && height > 0 && width <= 100000 && height <= 100000) return { width, height };
}
