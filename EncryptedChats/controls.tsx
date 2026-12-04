/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { ChatBarButton, ChatBarButtonFactory } from "@api/ChatButtons";
import { IconComponent } from "@utils/types";
import { ContextMenuApi, Menu, React, showToast } from "@webpack/common";

import { chatLocked, settings, toggleChannel } from "./index";
import { attachEncryptedImage } from "./images";
import { openSearch } from "./search";
import { promptUnlock } from "./unlock";

export const LockIcon: IconComponent = ({ width = 20, height = 20, className }) => <svg width={width} height={height} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" className={className} aria-hidden="true">
    <rect x="5" y="10" width="14" height="11" rx="2" />
    <path d="M8 10V7a4 4 0 018 0v3M12 14v3" />
</svg>;

export function EncryptionBadge({ message }: { message: { content: string; channel_id: string; attachments?: { filename: string; }[]; }; }) {
    const { showEncryptionLabel, channels } = settings.use(["showEncryptionLabel", "channels"]);
    if (!message.content.startsWith("EC1:") && !message.attachments?.some(attachment => /\.ecimg$/i.test(attachment.filename))) return null;
    const title = channels.split(",").includes(message.channel_id) ? "Encrypted message format. Decryption requires matching unlocked keys." : "Encrypted message format. Decryption is off for this channel.";
    return <span className="vc-encrypted-chats-badge" title={title} aria-label={title} role="img"><LockIcon width={12} height={12} />{showEncryptionLabel && " Encrypted"}</span>;
}

export const EncryptionToggle: ChatBarButtonFactory = ({ channel, isAnyChat }) => {
    const { channels } = settings.use(["channels"]);
    if (!isAnyChat) return null;
    const enabled = channels.split(",").includes(channel.id);
    const label = enabled ? "Encryption on. Click to turn off; right-click to attach an encrypted image or search encrypted messages." : "Encryption off. Click to protect this channel. Enter your vault password when asked, or set up keys in plugin settings.";
    return <ChatBarButton tooltip={label} onClick={() => {
        toggleChannel(channel.id, !enabled);
        if (!enabled && chatLocked(channel.id)) { void promptUnlock(channel.id); return; }
        showToast({ text: enabled ? "Encryption off for this channel. Messages you send will be plaintext." : "Encryption on for this channel. Sending is blocked until its keys are unlocked.", variant: "default" });
    }} onContextMenu={event => ContextMenuApi.openContextMenu(event, () => <Menu.Menu navId="vc-encrypted-chats" onClose={ContextMenuApi.closeContextMenu} aria-label="Encrypted chats">
        <Menu.MenuItem id="vc-encrypted-chats-attach" label="Attach encrypted image" action={() => attachEncryptedImage(channel.id).catch(error => showToast({ text: error instanceof Error ? error.message : "Image encryption failed. Nothing uploaded.", variant: "critical" }))} />
        <Menu.MenuItem id="vc-encrypted-chats-search" label="Search encrypted messages" action={() => openSearch(channel.id)} />
    </Menu.Menu>)} buttonProps={{ "aria-pressed": enabled }}>
        <LockIcon className={enabled ? "vc-encrypted-chats-toggle-on" : "vc-encrypted-chats-toggle-off"} />
    </ChatBarButton>;
};
