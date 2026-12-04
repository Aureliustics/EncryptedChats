/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

export const PREFIX = "EC1:";
const utf8 = new TextEncoder();
const algorithm = { name: "ECDH", namedCurve: "P-256" };

function encode(bytes: ArrayBuffer | Uint8Array): string {
    return btoa(String.fromCharCode(...new Uint8Array(bytes)));
}

function decode(value: string): Uint8Array<ArrayBuffer> {
    return Uint8Array.from(atob(value.trim()), c => c.charCodeAt(0));
}

export async function generateKeys() {
    const pair = await crypto.subtle.generateKey(algorithm, true, ["deriveBits"]);
    return {
        privateKey: encode(await crypto.subtle.exportKey("pkcs8", pair.privateKey)),
        publicKey: encode(await crypto.subtle.exportKey("spki", pair.publicKey))
    };
}

export async function fingerprint(publicKey: string) {
    const bytes = await crypto.subtle.digest("SHA-256", decode(publicKey));
    return Array.from(new Uint8Array(bytes), b => b.toString(16).padStart(2, "0")).join("");
}

export async function publicFromPrivate(privateKey: string) {
    const key = await crypto.subtle.importKey("pkcs8", decode(privateKey), algorithm, true, ["deriveBits"]);
    const jwk = await crypto.subtle.exportKey("jwk", key);
    const publicKey = await crypto.subtle.importKey("jwk", { kty: jwk.kty, crv: jwk.crv, x: jwk.x, y: jwk.y, ext: true }, algorithm, true, []);
    return encode(await crypto.subtle.exportKey("spki", publicKey));
}

export async function deriveKey(privateKey: string, peerPublicKey: string, channel: string, sender: string) {
    const own = await crypto.subtle.importKey("pkcs8", decode(privateKey), algorithm, false, ["deriveBits"]);
    const peer = await crypto.subtle.importKey("spki", decode(peerPublicKey), algorithm, false, []);
    const secret = await crypto.subtle.deriveBits({ name: "ECDH", public: peer }, own, 256);
    const material = await crypto.subtle.importKey("raw", secret, "HKDF", false, ["deriveKey"]);
    return crypto.subtle.deriveKey({
        name: "HKDF", hash: "SHA-256", salt: utf8.encode(`EquicordEncryptedChats/v1/${channel}`),
        info: utf8.encode(`sender/${sender}`)
    }, material, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
}

export async function encrypt(key: CryptoKey, text: string, channel: string, sender: string) {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const ciphertext = await crypto.subtle.encrypt({
        name: "AES-GCM", iv, additionalData: utf8.encode(`${PREFIX}${channel}/${sender}`), tagLength: 128
    }, key, utf8.encode(text));
    return `${PREFIX}${encode(iv)}:${encode(ciphertext)}`;
}

export async function decrypt(key: CryptoKey, wire: string, channel: string, sender: string) {
    if (wire.length > 4000) throw new Error("Message too large.");
    const parts = wire.split(":");
    if (parts.length !== 3 || parts[0] !== "EC1") throw new Error("Unknown message format.");
    const iv = decode(parts[1]);
    if (iv.length !== 12) throw new Error("Invalid nonce.");
    const plaintext = await crypto.subtle.decrypt({
        name: "AES-GCM", iv, additionalData: utf8.encode(`${PREFIX}${channel}/${sender}`), tagLength: 128
    }, key, decode(parts[2]));
    return new TextDecoder("utf-8", { fatal: true }).decode(plaintext);
}
