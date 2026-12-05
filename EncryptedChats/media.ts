/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

export function previewUrl(value: string): URL | null {
    try {
        if (value.length > 4096) return null;
        const url = new URL(value);
        if (url.protocol !== "https:" || url.username || url.password || url.port) return null;
        const host = url.hostname;
        if (["tenor.com", "www.tenor.com", "giphy.com", "www.giphy.com"].includes(host)) return url;
        if (["media.tenor.com", "media.giphy.com", "i.giphy.com", "media0.giphy.com", "media1.giphy.com", "media2.giphy.com", "media3.giphy.com", "media4.giphy.com", "i.imgur.com"].includes(host) && /\.(gif|mp4)$/i.test(url.pathname)) return url;
        if (["cdn.discordapp.com", "media.discordapp.net"].includes(host) && /^\/(?:ephemeral-)?attachments\//.test(url.pathname) && /\.(gif|mp4)$/i.test(url.pathname)) return url;
    } catch { return null; }
    return null;
}

export function mediaFromPage(html: string): string | null {
    const candidates: string[] = [];
    for (const tag of html.match(/<meta\b[^>]{0,8192}>/gi) ?? []) {
        const name = tag.match(/(?:property|name)\s*=\s*["']([^"']+)["']/i)?.[1];
        const content = tag.match(/content\s*=\s*["']([^"']+)["']/i)?.[1];
        if (content && name && /^(og:video(?::url|:secure_url)?|og:image(?::url|:secure_url)?|twitter:player:stream)$/i.test(name)) candidates.push(content.replace(/&amp;/g, "&"));
    }
    for (const match of html.matchAll(/"contentUrl"\s*:\s*"([^"\n]{1,4096})"/g)) {
        try { candidates.push(JSON.parse(`"${match[1]}"`)); } catch { continue; }
    }
    return candidates.find(value => { const url = previewUrl(value); return url && /\.(gif|mp4)$/i.test(url.pathname); }) ?? null;
}

export function bytesFromBase64(value: string): Uint8Array<ArrayBuffer> {
    const binary = atob(value);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    return bytes;
}
