/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { ChatBarButton, ChatBarButtonFactory } from "@api/ChatButtons";
import { IconComponent } from "@utils/types";
import { ContextMenuApi, Menu, React, showToast } from "@webpack/common";

import { isEncryptedImage } from "./container";
import { chatLocked, settings, toggleChannel } from "./index";
import { attachEncryptedImage } from "./images";
import { hasSavedKeys, openSetup } from "./setup";
import { promptUnlock } from "./unlock";

export const LockIcon: IconComponent = ({ width = 20, height = 20, className }) => <svg width={width} height={height} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" className={className} aria-hidden="true">
    <rect x="5" y="10" width="14" height="11" rx="2" />
    <path d="M8 10V7a4 4 0 018 0v3M12 14v3" />
</svg>;

export function EncryptionBadge({ message }: { message: { content: string; channel_id: string; attachments?: { filename: string; }[]; }; }) {
    const { showEncryptionLabel, channels } = settings.use(["showEncryptionLabel", "channels"]);
    if (!message.content.startsWith("EC1:") && !message.attachments?.some(attachment => isEncryptedImage(attachment.filename))) return null;
    const title = channels.split(",").includes(message.channel_id) ? "Encrypted message format. Decryption requires matching unlocked keys." : "Encrypted message format. Decryption is off for this channel.";
    return <span className="vc-encrypted-chats-badge" title={title} aria-label={title} role="img"><LockIcon width={12} height={12} />{showEncryptionLabel && " Encrypted"}</span>;
}

async function toggle(channel: string, enabled: boolean) {
    if (!enabled && !await hasSavedKeys(channel)) { openSetup(channel); return; }
    toggleChannel(channel, !enabled);
    if (!enabled && chatLocked(channel)) { void promptUnlock(channel); return; }
    showToast({ text: enabled ? "Encryption off for this channel. Messages you send will be plaintext." : "Encryption on for this channel.", variant: "default" });
}

export const EncryptionToggle: ChatBarButtonFactory = ({ channel, isAnyChat }) => {
    const { channels } = settings.use(["channels"]);
    if (!isAnyChat) return null;
    const enabled = channels.split(",").includes(channel.id);
    const label = enabled ? "Encryption on. Click to turn off; right-click for setup, keys and encrypted images." : "Encryption off. Click to turn on (opens setup the first time); right-click for setup, keys and encrypted images.";
    return <ChatBarButton tooltip={label} onClick={() => void toggle(channel.id, enabled)} onContextMenu={event => ContextMenuApi.openContextMenu(event, () => <Menu.Menu navId="vc-encrypted-chats" onClose={ContextMenuApi.closeContextMenu} aria-label="Encrypted chats">
        <Menu.MenuItem id="vc-encrypted-chats-setup" label="Encryption setup and keys" action={() => openSetup(channel.id)} />
        <Menu.MenuItem id="vc-encrypted-chats-attach" label="Attach encrypted image" action={() => attachEncryptedImage(channel.id).catch(error => showToast({ text: error instanceof Error ? error.message : "Image encryption failed. Nothing uploaded.", variant: "critical" }))} />
    </Menu.Menu>)} buttonProps={{ "aria-pressed": enabled }}>
        <LockIcon className={enabled ? "vc-encrypted-chats-toggle-on" : "vc-encrypted-chats-toggle-off"} />
    </ChatBarButton>;
};
