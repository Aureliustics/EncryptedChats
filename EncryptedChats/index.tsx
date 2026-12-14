/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import "./style.css";

import { definePluginSettings } from "@api/Settings";
import ErrorBoundary from "@components/ErrorBoundary";
import definePlugin, { OptionType } from "@utils/types";
import { ChannelStore, FluxDispatcher, Parser, React, showToast, UserStore, useEffect, useState } from "@webpack/common";

import { decrypt, deriveKey, encrypt, PREFIX, publicFromPrivate } from "./crypto";
import { EncryptionBadge, EncryptionToggle, LockIcon } from "./controls";
import { GifPreviews } from "./previews";
import { encryptedUploads, EncryptedImages, handleEncryptedPaste } from "./images";
import { previewUrl } from "./media";
import { clearSearchIndex, installSearchHook, markSearchStale, removeSearchHook, trackMessage, untrackMessages, warmSearch } from "./nativeSearch";
import { clearDrafts, Setup } from "./setup";
import { promptUnlock, resetUnlockPrompts } from "./unlock";

export const LIMITATIONS = "Encrypts text, emojis and GIF URLs for one selected person per DM, group DM or server text channel. Set up keys from the lock icon in the message bar. Reuse the existing DM pair by user ID. Other members cannot decrypt. Protect for me only encrypts a server channel or thread to yourself alone with a key derived from your own private key. Encrypts PNG/JPEG/GIF/WebP images up to 8 MiB through Attach encrypted image (or right-click the lock), or Ctrl+V when Encrypt pasted images is enabled. Regular uploads, stickers, polls, voice messages, reactions, calls, activity, reply/forward metadata and bot commands are not encrypted. Encrypted images upload as noise-looking PNG files that contain the ciphertext, so Discord thumbnails show noise and the aspect ratio stays visible; originals never upload through the dedicated action. Discord search, notification text, link/GIF embeds and mention notifications cannot read encrypted text, so the plugin adds locally decrypted matches from recent history to Discord's search results in unlocked protected channels. Optional local previews fetch Tenor/Giphy page animations and supported direct GIF/MP4 URLs on desktop, then display local media. Hosts see your request. Unsupported hosts remain links; previews have size/time limits. Editing your own message opens its decrypted text and re-encrypts it on save; unlock keys first. The optional blocker only covers regular composer sends and edits, not uploads before send, reactions, polls, commands, forwarding or other bypass paths. Decrypted text uses the normal message body. Encrypted code is hidden unless Show encrypted text is enabled. Copy Message still uses ciphertext. Both users need this plugin and matching keys. No forward secrecy or replay protection. Keys must be unlocked after restarting: a vault password prompt appears when you open a protected channel, send, edit or turn encryption on while locked.";
export const settings = definePluginSettings({
    clickToRenderImages: { type: OptionType.BOOLEAN, default: false, description: "Show a Render button for encrypted images instead of downloading and decrypting them automatically." },
    autoLoadOwnImages: { type: OptionType.BOOLEAN, default: true, description: "Always render your own encrypted images automatically, even when Click To Render Images is on." },
    autoLoadFriendImages: { type: OptionType.BOOLEAN, default: true, description: "Render encrypted images automatically from Discord friends and from the person you set this chat up with (when Click To Render Images is off)." },
    imageAutoLoadWhitelist: { type: OptionType.STRING, default: "", description: "Discord user IDs, separated by spaces or commas, whose encrypted images always render automatically (when Click To Render Images is off)." },
    encryptPastedImages: { type: OptionType.BOOLEAN, default: false, description: "Encrypt images pasted into the message box before upload in enabled encrypted chats. Unsupported files are blocked. Unlock keys first." },
    showEncryptionLabel: { type: OptionType.BOOLEAN, default: false, description: "Show the Encrypted text label beside the lock icon next to message authors." },
    showEncryptedText: { type: OptionType.BOOLEAN, default: false, description: "Show the encrypted code underneath decrypted messages." },
    promptForPassword: { type: OptionType.BOOLEAN, default: true, description: "Ask for your vault password when you open a protected channel whose keys are locked." },
    nativeSearch: { type: OptionType.BOOLEAN, default: true, description: "Add locally decrypted encrypted messages to Discord's own search results in unlocked protected channels. The first search scans recent history." },
    blockUnsupported: { type: OptionType.BOOLEAN, default: false, description: "Block unsupported content detected in regular composer sends in encrypted chats." },
    previewGifs: { type: OptionType.BOOLEAN, default: false, description: "Fetch and display local Tenor/Giphy/GIF previews on desktop. Media hosts see your IP; no Discord embed is needed." },
    channels: { type: OptionType.STRING, default: "", hidden: true, description: "Channels with encryption and decryption enabled." }
});

type Session = { account: string; peer: string; outgoing: CryptoKey; incoming: CryptoKey; };
const sessions = new Map<string, Session>();
const subscribers = new Set<() => void>();
function refresh() { for (const listener of subscribers) listener(); }
export function protectedChat(id: string) { return settings.store.channels.split(",").includes(id); }
export function toggleChannel(id: string, enabled: boolean) {
    const ids = settings.store.channels.split(",").filter(Boolean);
    settings.store.channels = (enabled ? [...new Set([...ids, id])] : ids.filter(value => value !== id)).join(",");
    if (!enabled) clearSearchIndex(id);
    refresh();
}
export function chatPeer(id: string) { return sessions.get(id)?.peer; }
export function sessionFor(id: string) {
    const session = sessions.get(id);
    if (!session || session.account !== UserStore.getCurrentUser()?.id) throw new Error("Unlock this encrypted chat first.");
    return session;
}
export function chatLocked(id: string) {
    const account = UserStore.getCurrentUser()?.id;
    return !account || sessions.get(id)?.account !== account;
}
export function useSessionRevision() {
    const [revision, setRevision] = useState(0);
    useEffect(() => {
        const update = () => setRevision(value => value + 1);
        subscribers.add(update);
        return () => { subscribers.delete(update); };
    }, []);
    return revision;
}
function notify(message: string) { showToast({ text: message, variant: "critical" }); }
function unsupportedText(content: string) {
    if (/<@!?\d+>|<@&\d+>|@everyone|@here/.test(content)) return true;
    return (content.match(/https?:\/\/[^\s<>]+/g) ?? []).some(url => !settings.store.previewGifs || !previewUrl(url.replace(/[),.!?]+$/, "")));
}

export function lockChat(channel: string) { sessions.delete(channel); clearSearchIndex(channel); refresh(); }

export async function unlockChat(channel: string, privateKey: string, peerKey: string, peerId?: string) {
    const dm = ChannelStore.getChannel(channel);
    const account = UserStore.getCurrentUser()?.id;
    if (!dm || ![0, 1, 3, 5, 10, 11, 12].includes(dm.type) || !account) throw new Error("Choose a text channel, DM or group DM.");
    const peer = dm.type === 1 ? dm.recipients[0] : peerId?.trim();
    if (!peer || !/^\d{15,22}$/.test(peer)) throw new Error("Enter the other person's Discord user ID.");
    if (peer === account && peerKey.trim() !== await publicFromPrivate(privateKey)) throw new Error("Your own user ID is only allowed with your own public key. Use Protect for me only.");
    if (dm.type === 1 && peerId && peerId !== peer) throw new Error("The user ID does not match this DM.");
    if (dm.type === 3 && !dm.recipients.includes(peer)) throw new Error("That user is not in this group DM.");
    const [outgoing, incoming] = await Promise.all([
        deriveKey(privateKey, peerKey, channel, account), deriveKey(privateKey, peerKey, channel, peer)
    ]);
    if (UserStore.getCurrentUser()?.id !== account) throw new Error("Account changed. Try again.");
    sessions.set(channel, { account, peer, outgoing, incoming }); refresh();
}

interface EditPayload { type: string; channelId: string; content?: string; encryptedChatsDecrypted?: boolean; }

async function decryptEdit(channelId: string, content: string) {
    const session = sessionFor(channelId);
    return decrypt(session.outgoing, content, channelId, session.account);
}

async function startDecryptedEdit(payload: EditPayload & { content: string; }) {
    const content = await decryptEdit(payload.channelId, payload.content).catch(() => {
        if (chatLocked(payload.channelId)) void promptUnlock(payload.channelId);
        else notify("Cannot decrypt this message for editing.");
        return payload.content;
    });
    FluxDispatcher.dispatch({ ...payload, type: "MESSAGE_START_EDIT", content, encryptedChatsDecrypted: true });
}

function interceptEdit(payload: EditPayload) {
    if (payload.type !== "MESSAGE_START_EDIT" || payload.encryptedChatsDecrypted || typeof payload.content !== "string" || !payload.content.startsWith(PREFIX) || !protectedChat(payload.channelId)) return false;
    void startDecryptedEdit({ ...payload, content: payload.content });
    return true;
}

function Decrypted({ message, original }: { message: { content: string; channel_id: string; id: string; author: { id: string; }; }; original: React.ReactNode; }) {
    const revision = useSessionRevision();
    const [result, setResult] = useState<{ source: string; revision: number; text: string; } | null>(null);
    const [error, setError] = useState("");
    const { previewGifs, showEncryptedText, channels } = settings.use(["previewGifs", "showEncryptedText", "channels"]);
    const enabled = channels.split(",").includes(message.channel_id);
    useEffect(() => {
        let active = true;
        setResult(null); setError("");
        if (!enabled) return;
        (async () => {
            try {
                const session = sessionFor(message.channel_id);
                if (message.author.id !== session.account && message.author.id !== session.peer) throw new Error("Unexpected sender.");
                const key = message.author.id === session.account ? session.outgoing : session.incoming;
                const text = await decrypt(key, message.content, message.channel_id, message.author.id);
                if (active) setResult({ source: message.content, revision, text });
            } catch (error) { if (active) setError(error instanceof Error && error.message.includes("Unlock") ? "Encrypted message. Locked. Right-click the lock icon and choose Encryption setup to unlock." : "Cannot decrypt with this channel's selected person and keys."); }
        })();
        return () => { active = false; };
    }, [message.content, message.channel_id, message.author.id, revision, enabled]);
    if (!enabled) return <>
        <span className="vc-encrypted-chats-status">Enable encryption for this channel to decrypt.</span>
        {showEncryptedText && <pre className="vc-encrypted-chats-code"><code>{original}</code></pre>}
    </>;
    if (!result || result.source !== message.content || result.revision !== revision) return <>
        <span className="vc-encrypted-chats-status">{error || "Decrypting…"}</span>
        {showEncryptedText && <pre className="vc-encrypted-chats-code"><code>{message.content}</code></pre>}
    </>;
    return <>
        {Parser.parse(result.text, true, { channelId: message.channel_id, messageId: message.id, allowLinks: true, allowHeading: true, allowList: true, allowEmojiLinks: true })}
        {previewGifs && <GifPreviews text={result.text} />}
        {showEncryptedText && <pre className="vc-encrypted-chats-code"><code>{message.content}</code></pre>}
    </>;
}

const MessageText = ErrorBoundary.wrap(Decrypted, { fallback: () => <span className="vc-encrypted-chats-status">Unable to display encrypted message.</span> });
const ImageAttachments = ErrorBoundary.wrap(EncryptedImages, { noop: true });

interface MessageContentProps {
    message: { content: string; channel_id: string; id: string; author: { id: string; }; };
    content: React.ReactNode;
}

export default definePlugin({
    name: "EncryptedChats",
    description: LIMITATIONS,
    authors: [{ name: "Local custom plugin", id: 0n }],
    dependencies: ["MessageEventsAPI", "ChatInputButtonAPI", "MessageAccessoriesAPI", "MessageDecorationsAPI"],
    chatBarButton: { icon: LockIcon, render: EncryptionToggle },
    renderMessageDecoration({ message }) { return <EncryptionBadge message={message} />; },
    renderMessageAccessory({ message }) { return <ImageAttachments message={message} />; },
    patches: [{
        find: ".SEND_FAILED,",
        replacement: {
            match: /(let\{className:\i,message:\i[^}]{0,500}\}=)(\i)/,
            replace: "$1$self.renderMessageProps($2)"
        }
    }],
    renderMessageProps(props: MessageContentProps) {
        if (!props.message.content.startsWith(PREFIX)) return props;
        return { ...props, content: [<MessageText key="encrypted-chats-text" message={props.message} original={props.content} />] };
    },
    flux: {
        CHANNEL_SELECT({ channelId }: { channelId: string | null; }) {
            if (channelId && settings.store.promptForPassword && protectedChat(channelId) && chatLocked(channelId)) void promptUnlock(channelId, true);
        },
        MESSAGE_CREATE({ channelId, message, optimistic }: { channelId: string; message: { id: string; }; optimistic?: boolean; }) { if (!optimistic) trackMessage(channelId, message); },
        MESSAGE_UPDATE({ message }: { message: { id: string; channel_id: string; }; }) { trackMessage(message.channel_id, message); },
        MESSAGE_DELETE({ channelId, id }: { channelId: string; id: string; }) { untrackMessages(channelId, [id]); },
        MESSAGE_DELETE_BULK({ channelId, ids }: { channelId: string; ids: string[]; }) { untrackMessages(channelId, ids); },
        CONNECTION_OPEN: markSearchStale,
        CONNECTION_RESUMED: markSearchStale,
        SEARCH_ENSURE_SEARCH_STATE: warmSearch,
        SEARCH_QUERY_TEXT_CHANGE: warmSearch
    },
    settings,
    settingsAboutComponent: Setup,
    start() {
        window.addEventListener("paste", handleEncryptedPaste, true);
        FluxDispatcher._interceptors.push(interceptEdit);
        installSearchHook();
    },
    stop() {
        window.removeEventListener("paste", handleEncryptedPaste, true);
        const index = FluxDispatcher._interceptors.indexOf(interceptEdit);
        if (index !== -1) FluxDispatcher._interceptors.splice(index, 1);
        removeSearchHook();
        sessions.clear(); clearDrafts(); resetUnlockPrompts(); refresh();
    },
    async onBeforeMessageSend(channelId, message, options, props) {
        if (!protectedChat(channelId)) return;
        try {
            const session = sessionFor(channelId);
            const unsafeAttachments = Boolean(props.hasAttachments || options.uploads?.length) && !(options.uploads?.length && options.uploads.every(upload => encryptedUploads.has(upload.item?.file)));
            if (settings.store.blockUnsupported && (unsafeAttachments || props.hasStickers || options.stickers?.length || options.stickerIds?.length || options.command || options.messageReference || options.alsoForwardToChannelId || options.scheduledTimestamp || options.mediaMention || message.tts || unsupportedText(message.content))) {
                throw new Error("Blocked: this send includes content or metadata that cannot be encrypted normally.");
            }
            if (!message.content) return;
            const wire = await encrypt(session.outgoing, message.content, channelId, session.account);
            if (!protectedChat(channelId)) throw new Error("Encryption was turned off while sending. Send again.");
            if (sessionFor(channelId) !== session) throw new Error("Chat keys changed while encrypting. Send again.");
            if (wire.length > 2000) throw new Error("Encrypted message exceeds 2000 characters. Send a shorter message.");
            message.content = wire;
            message.validNonShortcutEmojis = [];
            message.invalidEmojis = [];
        } catch (error) {
            if (chatLocked(channelId)) void promptUnlock(channelId);
            else notify(error instanceof Error ? error.message : "Encryption failed. Message blocked.");
            return { cancel: true };
        }
    },
    async onBeforeMessageEdit(channelId, messageId, message) {
        if (!protectedChat(channelId)) return;
        try {
            const session = sessionFor(channelId);
            if (message.content.startsWith(PREFIX)) throw new Error("Replace the entire ciphertext with your new plaintext before saving.");
            if (settings.store.blockUnsupported && (message.tts || unsupportedText(message.content))) throw new Error("Blocked: encrypted edits cannot provide native embeds, mention or TTS notifications.");
            const wire = await encrypt(session.outgoing, message.content, channelId, session.account);
            if (!protectedChat(channelId)) throw new Error("Encryption was turned off while saving. Save again.");
            if (sessionFor(channelId) !== session) throw new Error("Chat keys changed while encrypting. Save again.");
            if (wire.length > 2000) throw new Error("Encrypted edit exceeds 2000 characters.");
            message.content = wire;
            message.validNonShortcutEmojis = [];
            message.invalidEmojis = [];
        } catch (error) {
            if (chatLocked(channelId)) void promptUnlock(channelId);
            else notify(error instanceof Error ? error.message : "Encryption failed. Edit blocked.");
            return { cancel: true };
        }
    }
});





