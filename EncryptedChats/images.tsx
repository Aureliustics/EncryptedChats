/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { Button, LinkButton } from "@components/Button";
import { useIntersection } from "@utils/react";
import { PluginNative } from "@utils/types";
import { chooseFile } from "@utils/web";
import { ChannelStore, React, RelationshipStore, SelectedChannelStore, showToast, UploadHandler, UserStore, useEffect, useState, useStateFromStores } from "@webpack/common";

import { autoLoadImage, isEncryptedImage, MAX_CONTAINER_OVERHEAD, previewDimensions, unwrapImage, wrapImage } from "./container";
import { imageDimensions } from "./dimensions";
import { decryptImage, encryptImage, MAX_IMAGE_BYTES } from "./imageCrypto";
import { chatPeer, sessionFor, settings, useSessionRevision } from "./index";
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
        const original = new Uint8Array(await file.arrayBuffer());
        const bytes = await encryptImage(session.outgoing, original, channelId, session.account);
        const container = await wrapImage(bytes, imageDimensions(original));
        if (sessionFor(channelId) !== session || !settings.store.channels.split(",").includes(channelId)) throw new Error("Encryption changed while preparing the image. Try again.");
        const encrypted = new File([container], "encrypted-image.ecimg.png", { type: "image/png" });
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

interface Attachment { id: string; filename: string; url: string; size?: number; width?: number; height?: number; }
interface ImageMessage { id: string; channel_id: string; author: { id: string; }; attachments: Attachment[]; }

function ImagePreview({ message, attachment }: { message: ImageMessage; attachment: Attachment; }) {
    const { channels, showEncryptionLabel, clickToRenderImages, autoLoadOwnImages, autoLoadFriendImages, imageAutoLoadWhitelist } = settings.use(["channels", "showEncryptionLabel", "clickToRenderImages", "autoLoadOwnImages", "autoLoadFriendImages", "imageAutoLoadWhitelist"]);
    const enabled = channels.split(",").includes(message.channel_id);
    const friend = useStateFromStores([RelationshipStore], () => RelationshipStore.isFriend(message.author.id));
    const own = useStateFromStores([UserStore], () => UserStore.getCurrentUser()?.id === message.author.id);
    const revision = useSessionRevision();
    const trusted = friend || message.author.id === chatPeer(message.channel_id);
    const [previewRef, visible] = useIntersection();
    const [clicked, setClicked] = useState("");
    const clickKey = `${attachment.url}/${revision}/${clickToRenderImages}/${enabled}`;
    const allowed = visible && (clicked === clickKey || (own && autoLoadOwnImages) || autoLoadImage(clickToRenderImages, autoLoadFriendImages, imageAutoLoadWhitelist, message.author.id, own, trusted));
    const [media, setMedia] = useState<{ src: string; mime: string; size: number; dimensions?: { width: number; height: number; }; revision: number; url: string; } | null>(null);
    const [error, setError] = useState("");
    const [retry, setRetry] = useState(0);
    useEffect(() => {
        let active = true;
        let local: string | undefined;
        setMedia(null); setError("");
        if (!enabled || !allowed) return;
        (async () => {
            try {
                const session = sessionFor(message.channel_id);
                if (message.author.id !== session.account && message.author.id !== session.peer) throw new Error("This image is not from this channel's selected person.");
                if ((attachment.size ?? 0) > MAX_IMAGE_BYTES + 34 + MAX_CONTAINER_OVERHEAD) throw new Error("Encrypted image is too large.");
                const native = !IS_WEB ? VencordNative.pluginHelpers.EncryptedChats as PluginNative<typeof import("./native")> | undefined : undefined;
                if (!native?.loadEncryptedImage) throw new Error("Encrypted image previews require the updated desktop build.");
                const result = await native.loadEncryptedImage(attachment.url);
                if (!active) return;
                if (!result.ok) throw new Error(result.error);
                const payload = unwrapImage(bytesFromBase64(result.data));
                let image: Awaited<ReturnType<typeof decryptImage>>;
                try { image = await decryptImage(message.author.id === session.account ? session.outgoing : session.incoming, payload, message.channel_id, message.author.id); }
                catch { throw new Error("This image could not be authenticated. Check matching keys and use the original encrypted attachment."); }
                if (!active || sessionFor(message.channel_id) !== session) return;
                const dimensions = imageDimensions(image.bytes);
                if (dimensions && dimensions.width * dimensions.height > 64000000) throw new Error("Image exceeds the 64-megapixel preview limit.");
                local = URL.createObjectURL(new Blob([image.bytes], { type: image.mime }));
                setMedia({ src: local, mime: image.mime, size: image.bytes.length, dimensions, revision, url: attachment.url });
            } catch (error) { if (active) setError(error instanceof Error ? error.message : "Cannot decrypt image."); }
        })();
        return () => { active = false; if (local) URL.revokeObjectURL(local); };
    }, [attachment.url, message.channel_id, message.author.id, revision, enabled, allowed, retry]);
    if (!enabled) return <p className="vc-encrypted-chats-status">Encrypted image. Enable this chat to view it.</p>;
    const current = allowed && media?.revision === revision && media.url === attachment.url;
    const size = previewDimensions(attachment.width && attachment.height ? { width: attachment.width, height: attachment.height } : undefined);
    return <div className="vc-encrypted-chats-image" ref={previewRef}>
        {showEncryptionLabel && <span className="vc-encrypted-chats-badge">{current ? "Encrypted image · decrypted locally" : "Encrypted image"}</span>}
        {current ? <>
            <img className="vc-encrypted-chats-preview" src={media.src} alt="Locally decrypted image" />
            <div className="vc-encrypted-chats-preview-status">{media.dimensions && `${media.dimensions.width} × ${media.dimensions.height} · `}{(media.size / 1024).toFixed(1)} KiB · Original quality</div>
            <LinkButton href={media.src} download={`decrypted-image.${media.mime.split("/")[1]}`} size="small">Save original image</LinkButton>
        </> : <div className="vc-encrypted-chats-image-cover" style={{ width: size.width, aspectRatio: `${size.width}/${size.height}` }}>
            <div className="vc-encrypted-chats-noise" aria-hidden="true" />
            <div className="vc-encrypted-chats-image-overlay">
                {!allowed ? <Button variant="overlayPrimary" onClick={() => setClicked(clickKey)}>Render</Button>
                    : <><span role="status">{error || "Downloading and decrypting…"}</span>{error && <Button size="small" onClick={() => setRetry(value => value + 1)}>Retry</Button>}</>}
            </div>
        </div>}
    </div>;
}

export function EncryptedImages({ message }: { message: ImageMessage; }) {
    return <>{(message.attachments ?? []).filter(attachment => isEncryptedImage(attachment.filename)).slice(0, 10).map(attachment => <ImagePreview key={attachment.id} message={message} attachment={attachment} />)}</>;
}
