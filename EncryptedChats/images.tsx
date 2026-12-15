/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { Button } from "@components/Button";
import { PluginNative } from "@utils/types";
import { chooseFile } from "@utils/web";
import { ChannelStore, React, SelectedChannelStore, showToast, UploadHandler, useEffect, useState } from "@webpack/common";

import { decryptImage, encryptImage, MAX_IMAGE_BYTES } from "./imageCrypto";
import { sessionFor, settings, useSessionRevision } from "./index";
import { bytesFromBase64 } from "./media";

export const encryptedUploads = new WeakSet<File>();

export async function attachEncryptedImage(channelId: string) {
    const file = await chooseFile("image/png,image/jpeg,image/gif,image/webp");
    if (file) await uploadEncryptedImages(channelId, [file]);
}

export async function uploadEncryptedImages(channelId: string, files: File[]) {
    if (!settings.store.channels.split(",").includes(channelId)) throw new Error("Turn on encryption for this channel first.");
    if (SelectedChannelStore.getChannelId() !== channelId) throw new Error("Open this channel in Discord before attaching an encrypted image.");
    const session = sessionFor(channelId);
    if (!files.length || files.length > 10) throw new Error("Paste between 1 and 10 images at a time.");
    const uploads: File[] = [];
    for (const file of files) {
        if (file.size > MAX_IMAGE_BYTES) throw new Error("Choose an image smaller than 8 MiB.");
        const bytes = await encryptImage(session.outgoing, new Uint8Array(await file.arrayBuffer()), channelId, session.account);
        if (sessionFor(channelId) !== session || !settings.store.channels.split(",").includes(channelId)) throw new Error("Encryption changed while preparing the image. Try again.");
        const encrypted = new File([bytes], "encrypted-image.ecimg", { type: "application/octet-stream" });
        encryptedUploads.add(encrypted);
        uploads.push(encrypted);
    }
    if (SelectedChannelStore.getChannelId() !== channelId) throw new Error("Channel changed while encrypting. Paste again in the intended channel.");
    await UploadHandler.promptToUpload(uploads, ChannelStore.getChannel(channelId), 0);
}

export function handleEncryptedPaste(event: ClipboardEvent) {
    const channelId = SelectedChannelStore.getChannelId();
    if (!settings.store.encryptPastedImages || !settings.store.channels.split(",").includes(channelId)) return;
    if (!(event.target instanceof Element) || !event.target.closest('[contenteditable="true"][role="textbox"]')) return;
    const files = Array.from(event.clipboardData?.files ?? []);
    if (!files.length) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    void uploadEncryptedImages(channelId, files).catch(error => {
        showToast({ text: error instanceof Error ? error.message : "Image encryption failed. Paste blocked.", variant: "critical" });
    });
}

interface Attachment { id: string; filename: string; url: string; size?: number; }
interface ImageMessage { id: string; channel_id: string; author: { id: string; }; attachments: Attachment[]; }

function ImagePreview({ message, attachment }: { message: ImageMessage; attachment: Attachment; }) {
    const { channels, showEncryptionLabel } = settings.use(["channels", "showEncryptionLabel"]);
    const enabled = channels.split(",").includes(message.channel_id);
    const revision = useSessionRevision();
    const [media, setMedia] = useState<{ src: string; revision: number; url: string; } | null>(null);
    const [error, setError] = useState("");
    const [retry, setRetry] = useState(0);
    useEffect(() => {
        let active = true;
        let local: string | undefined;
        setMedia(null); setError("");
        if (!enabled) return;
        (async () => {
            try {
                const session = sessionFor(message.channel_id);
                if (message.author.id !== session.account && message.author.id !== session.peer) throw new Error("This image is not from this channel's selected person.");
                if ((attachment.size ?? 0) > MAX_IMAGE_BYTES + 34) throw new Error("Encrypted image is too large.");
                const native = !IS_WEB ? VencordNative.pluginHelpers.EncryptedChats as PluginNative<typeof import("./native")> | undefined : undefined;
                if (!native?.loadEncryptedImage) throw new Error("Encrypted image previews require the updated desktop build.");
                const result = await native.loadEncryptedImage(attachment.url);
                if (!active) return;
                if (!result.ok) throw new Error(result.error);
                const bytes = bytesFromBase64(result.data);
                const image = await decryptImage(message.author.id === session.account ? session.outgoing : session.incoming, bytes, message.channel_id, message.author.id);
                if (!active || sessionFor(message.channel_id) !== session) return;
                local = URL.createObjectURL(new Blob([image.bytes], { type: image.mime }));
                setMedia({ src: local, revision, url: attachment.url });
            } catch (error) { if (active) setError(error instanceof Error ? error.message : "Cannot decrypt image."); }
        })();
        return () => { active = false; if (local) URL.revokeObjectURL(local); };
    }, [attachment.url, message.channel_id, message.author.id, revision, enabled, retry]);
    if (!enabled) return null;
    const current = media?.revision === revision && media.url === attachment.url;
    return <div className="vc-encrypted-chats-image">
        {showEncryptionLabel && <span className="vc-encrypted-chats-badge">{current ? "Encrypted image · decrypted locally" : "Encrypted image"}</span>}
        {current ? <img className="vc-encrypted-chats-preview" src={media.src} alt="Locally decrypted image" />
            : <div className="vc-encrypted-chats-preview-status">{error || "Downloading and decrypting image…"}{error && <Button size="small" onClick={() => setRetry(value => value + 1)}>Retry</Button>}</div>}
    </div>;
}

export function EncryptedImages({ message }: { message: ImageMessage; }) {
    return <>{(message.attachments ?? []).filter(attachment => /\.ecimg$/i.test(attachment.filename)).slice(0, 4).map(attachment => <ImagePreview key={attachment.id} message={message} attachment={attachment} />)}</>;
}

