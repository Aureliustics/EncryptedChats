/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

export interface SavedKeys { privateKey: string; publicKey: string; peerKey: string; peerId?: string; }
export interface Vault { version: 1; salt: number[]; iv: number[]; ciphertext: number[]; }
const encoder = new TextEncoder();
async function passwordKey(password: string, salt: Uint8Array<ArrayBuffer>) {
    const material = await crypto.subtle.importKey("raw", encoder.encode(password), "PBKDF2", false, ["deriveKey"]);
    return crypto.subtle.deriveKey({ name: "PBKDF2", hash: "SHA-256", salt, iterations: 600000 }, material,
        { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
}
export async function sealKeys(keys: SavedKeys, password: string, context: string): Promise<Vault> {
    if (password.length < 12) throw new Error("Use a vault password of at least 12 characters.");
    const salt = crypto.getRandomValues(new Uint8Array(16));
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const key = await passwordKey(password, salt);
    const ciphertext = await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: encoder.encode(context) }, key, encoder.encode(JSON.stringify(keys)));
    return { version: 1, salt: [...salt], iv: [...iv], ciphertext: [...new Uint8Array(ciphertext)] };
}
export async function openKeys(vault: Vault, password: string, context: string): Promise<SavedKeys> {
    if (vault.version !== 1 || vault.salt.length !== 16 || vault.iv.length !== 12 || vault.ciphertext.length > 12000) throw new Error("Invalid saved key vault.");
    const key = await passwordKey(password, new Uint8Array(vault.salt));
    const plaintext = await crypto.subtle.decrypt({ name: "AES-GCM", iv: new Uint8Array(vault.iv), additionalData: encoder.encode(context) }, key, new Uint8Array(vault.ciphertext));
    const result: unknown = JSON.parse(new TextDecoder().decode(plaintext));
    if (!result || typeof result !== "object" || !("privateKey" in result) || !("publicKey" in result) || !("peerKey" in result)
        || typeof result.privateKey !== "string" || typeof result.publicKey !== "string" || typeof result.peerKey !== "string") throw new Error("Invalid saved keys.");
    if ("peerId" in result && typeof result.peerId !== "string") throw new Error("Invalid saved peer ID.");
    return { privateKey: result.privateKey, publicKey: result.publicKey, peerKey: result.peerKey, ...("peerId" in result ? { peerId: result.peerId as string } : {}) };
}
