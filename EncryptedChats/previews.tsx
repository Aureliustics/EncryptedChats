/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { Button } from "@components/Button";
import { PluginNative } from "@utils/types";
import { React, useEffect, useState } from "@webpack/common";

import { previewUrl } from "./media";

function Preview({ url }: { url: string; }) {
    const [media, setMedia] = useState<{ src: string; mime: string; } | null>(null);
    const [error, setError] = useState("");
    const [retry, setRetry] = useState(0);
    useEffect(() => {
        let active = true;
        let blobUrl: string | undefined;
        setMedia(null); setError("");
        const native = !IS_WEB ? VencordNative.pluginHelpers.EncryptedChats as PluginNative<typeof import("./native")> | undefined : undefined;
        if (!native?.loadGif) { setError("Local GIF previews require the desktop build and a full Discord restart after updating."); return; }
        native.loadGif(url).then(result => {
            if (!active) return;
            if (!result.ok) { setError(result.error); return; }
            const bytes = Uint8Array.from(atob(result.data), value => value.charCodeAt(0));
            blobUrl = URL.createObjectURL(new Blob([bytes], { type: result.mime }));
            setMedia({ src: blobUrl, mime: result.mime });
        }, () => { if (active) setError("Could not load local preview."); });
        return () => { active = false; if (blobUrl) URL.revokeObjectURL(blobUrl); };
    }, [url, retry]);
    if (error) return <div className="vc-encrypted-chats-preview-status">{error} <Button size="small" onClick={() => setRetry(value => value + 1)}>Retry</Button></div>;
    if (!media) return <div className="vc-encrypted-chats-preview-status">Loading local GIF preview…</div>;
    return media.mime === "video/mp4"
        ? <video className="vc-encrypted-chats-preview" src={media.src} muted loop autoPlay playsInline controls aria-label="Local animated preview" />
        : <img className="vc-encrypted-chats-preview" src={media.src} alt="Local GIF preview" loading="lazy" />;
}

export function GifPreviews({ text }: { text: string; }) {
    const urls = [...new Set(text.match(/https:\/\/[^\s<>]+/g) ?? [])].map(value => value.replace(/[),.!?]+$/, "")).filter(value => previewUrl(value)).slice(0, 3);
    return <div className="vc-encrypted-chats-previews">{urls.map(url => <Preview key={url} url={url} />)}</div>;
}
