/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import * as DataStore from "@api/DataStore";
import { Button } from "@components/Button";
import { ModalCloseButton, ModalContent, ModalFooter, ModalHeader, ModalProps, ModalRoot, ModalSize, openModal } from "@utils/modal";
import { React, showToast, TextInput, UserStore, useEffect, useState } from "@webpack/common";

import { chatLocked, unlockChat } from "./index";
import { openKeys, SavedKeys, Vault } from "./vault";

let promptOpen = false;
const dismissed = new Set<string>();

export function resetUnlockPrompts() { promptOpen = false; dismissed.clear(); }

async function unlockSaved(channel: string, password: string) {
    const account = UserStore.getCurrentUser()?.id;
    if (!account) throw new Error("Account unavailable. Try again shortly.");
    const context = `EncryptedChats/vault/v1/${account}/${channel}`;
    const vault = await DataStore.get<Vault>(context);
    if (!vault) throw new Error("No saved keys for this channel. Set them up in plugin settings.");
    let stored: SavedKeys;
    try { stored = await openKeys(vault, password, context); }
    catch { throw new Error("Wrong vault password or damaged saved keys."); }
    if (!stored.peerKey) throw new Error("These saved keys have no peer public key. Finish setup in plugin settings.");
    await unlockChat(channel, stored.privateKey, stored.peerKey, stored.peerId);
}

function UnlockPrompt({ channel, modal }: { channel: string; modal: ModalProps; }) {
    const [password, setPassword] = useState("");
    const [status, setStatus] = useState("");
    const [busy, setBusy] = useState(false);
    useEffect(() => () => {
        promptOpen = false;
        if (chatLocked(channel)) dismissed.add(channel);
    }, [channel]);
    async function submit() {
        if (busy || !password) return;
        setBusy(true);
        try {
            await unlockSaved(channel, password);
            modal.onClose();
            showToast({ text: "Encrypted chat unlocked.", variant: "default" });
        } catch (error) { setStatus(error instanceof Error ? error.message : "Could not unlock this chat."); }
        finally { setBusy(false); }
    }
    return <ModalRoot {...modal} size={ModalSize.SMALL}>
        <ModalHeader>
            <h3 className="vc-encrypted-chats-modal-title">Unlock encrypted chat</h3>
            <ModalCloseButton onClick={modal.onClose} />
        </ModalHeader>
        <ModalContent>
            <div className="vc-encrypted-chats-settings" onKeyDown={event => { if (event.key === "Enter") void submit(); }}>
                <p>Enter your local vault password (not your Discord password) to unlock the saved keys for this chat.</p>
                <TextInput aria-label="Local vault password" placeholder="Local vault password" type="password" value={password} onChange={setPassword} disabled={busy} autoFocus />
                <p className="vc-encrypted-chats-setup-status" role="status">{status}</p>
            </div>
        </ModalContent>
        <ModalFooter>
            <Button disabled={busy || !password} onClick={() => void submit()}>Unlock</Button>
            <Button variant="secondary" onClick={modal.onClose}>Cancel</Button>
        </ModalFooter>
    </ModalRoot>;
}

export async function promptUnlock(channel: string, automatic = false) {
    if (promptOpen || (automatic && dismissed.has(channel))) return;
    promptOpen = true;
    const account = UserStore.getCurrentUser()?.id;
    const vault = account ? await DataStore.get<Vault>(`EncryptedChats/vault/v1/${account}/${channel}`).catch(() => undefined) : undefined;
    if (!vault || !chatLocked(channel)) {
        promptOpen = false;
        if (!vault && !automatic) showToast({ text: "No saved keys for this channel. Set them up in plugin settings.", variant: "critical" });
        return;
    }
    openModal(modal => <UnlockPrompt channel={channel} modal={modal} />);
}
