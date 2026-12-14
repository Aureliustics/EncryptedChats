/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import type { IpcMainInvokeEvent } from "electron";

import { MAX_CONTAINER_OVERHEAD } from "./container";
import { mediaFromPage, previewUrl } from "./media";

type Result = { ok: true; data: string; mime: "image/gif" | "video/mp4"; } | { ok: false; error: string; };
const cache = new Map<string, { result: Result; size: number; }>();
let cacheBytes = 0;
const images = new Map<string, string>();
let imageBytes = 0;
let active = 0;

async function download(value: string, limit: number, signal: AbortSignal): Promise<{ bytes: Buffer; type: string; }> {
    const checked = previewUrl(value);
    if (!checked) throw new Error("Unsupported GIF host or URL.");
    let url: URL = checked;
    for (let redirects = 0; redirects <= 3; redirects++) {
        const response = await fetch(url, { redirect: "manual", signal, credentials: "omit", headers: { Accept: "image/gif,video/mp4,text/html" } });
        if (response.status >= 300 && response.status < 400) {
            await response.body?.cancel();
            const location = response.headers.get("location");
            const next = location && previewUrl(new URL(location, url).href);
            if (!next) throw new Error("Unsupported GIF redirect.");
            url = next; continue;
        }
        if (!response.ok || !response.body) throw new Error("GIF host did not return a preview.");
        const type = response.headers.get("content-type") ?? "";
        const cap = type.includes("text/html") ? Math.min(limit, 1024 * 1024) : limit;
        if (Number(response.headers.get("content-length")) > cap) { await response.body.cancel(); throw new Error("Preview is too large."); }
        const reader = response.body.getReader();
        const chunks: Uint8Array[] = [];
        let size = 0;
        try {
            while (true) {
                const { value: chunk, done } = await reader.read();
                if (done) break;
                size += chunk.length;
                if (size > cap) { await reader.cancel(); throw new Error("Preview is too large."); }
                chunks.push(chunk);
            }
        } finally { reader.releaseLock(); }
        return { bytes: Buffer.concat(chunks), type };
    }
    throw new Error("Too many GIF redirects.");
}

function rememberImage(key: string, data: string) {
    while (images.size && (imageBytes + data.length > 32 * 1024 * 1024 || images.size >= 8)) {
        const oldest = images.keys().next().value;
        if (!oldest) break;
        imageBytes -= images.get(oldest)?.length ?? 0; images.delete(oldest);
    }
    images.set(key, data); imageBytes += data.length;
}

function attachmentUrl(input: unknown): URL | null {
    if (typeof input !== "string" || input.length > 4096) return null;
    try {
        const url = new URL(input);
        return url.protocol === "https:" && !url.port && !url.username && !url.password
            && ["cdn.discordapp.com", "media.discordapp.net"].includes(url.hostname)
            && /^\/(?:ephemeral-)?attachments\//.test(url.pathname) ? url : null;
    } catch { return null; }
}

export async function loadEncryptedImage(_: IpcMainInvokeEvent, input: unknown): Promise<{ ok: true; data: string; } | { ok: false; error: string; }> {
    const url = attachmentUrl(input);
    if (!url) return { ok: false, error: "Unsupported encrypted attachment URL." };
    const cached = images.get(url.href);
    if (cached) {
        images.delete(url.href); images.set(url.href, cached);
        return { ok: true, data: cached };
    }
    if (active >= 4) return { ok: false, error: "Other attachments are loading. Retry shortly." };
    active++;
    try {
        const response = await fetch(url, { redirect: "error", credentials: "omit", signal: AbortSignal.timeout(15000) });
        const cap = 8 * 1024 * 1024 + 34 + MAX_CONTAINER_OVERHEAD;
        if (!response.ok || !response.body) return { ok: false, error: "Attachment unavailable. Reopen the channel to refresh expired links." };
        if (Number(response.headers.get("content-length")) > cap) { await response.body.cancel(); return { ok: false, error: "Encrypted image is too large." }; }
        const reader = response.body.getReader();
        const chunks: Uint8Array[] = [];
        let size = 0;
        try {
            while (true) {
                const { value, done } = await reader.read();
                if (done) break;
                size += value.length;
                if (size > cap) { await reader.cancel(); return { ok: false, error: "Encrypted image is too large." }; }
                chunks.push(value);
            }
        } finally { reader.releaseLock(); }
        const data = Buffer.concat(chunks).toString("base64");
        rememberImage(url.href, data);
        return { ok: true, data };
    } catch { return { ok: false, error: "Could not download encrypted image." }; }
    finally { active--; }
}

export async function loadGif(_: IpcMainInvokeEvent, input: unknown): Promise<Result> {
    if (typeof input !== "string" || !previewUrl(input)) return { ok: false, error: "This GIF host is not supported for local previews." };
    const hit = cache.get(input);
    if (hit) return hit.result;
    if (active >= 4) return { ok: false, error: "Other previews are loading. Click Retry shortly." };
    active++;
    try {
        const signal = AbortSignal.timeout(10000);
        let payload = await download(input, 12 * 1024 * 1024, signal);
        if (payload.type.includes("text/html")) {
            const media = mediaFromPage(payload.bytes.toString("utf8"));
            if (!media) return { ok: false, error: "This page did not provide a supported GIF or video preview." };
            payload = await download(media, 12 * 1024 * 1024, signal);
        }
        const head = payload.bytes.subarray(0, 6).toString("ascii");
        const mime = head === "GIF87a" || head === "GIF89a" ? "image/gif" : payload.bytes.subarray(4, 8).toString("ascii") === "ftyp" ? "video/mp4" : null;
        if (!mime) return { ok: false, error: "The downloaded content is not a GIF or MP4 animation." };
        const result: Result = { ok: true, mime, data: payload.bytes.toString("base64") };
        const size = result.data.length;
        while (cache.size && (cacheBytes + size > 24 * 1024 * 1024 || cache.size >= 8)) {
            const oldest = cache.keys().next().value;
            if (!oldest) break;
            cacheBytes -= cache.get(oldest)?.size ?? 0; cache.delete(oldest);
        }
        cache.set(input, { result, size }); cacheBytes += size;
        return result;
    } catch {
        return { ok: false, error: "Preview unavailable, too large, or timed out. The original link still works." };
    } finally { active--; }
}
