/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import * as DataStore from "@api/DataStore";
import { Button } from "@components/Button";
import { copyToClipboard } from "@utils/clipboard";
import type { RenderModalProps } from "@vencord/discord-types";
import { ChannelStore, Modal, openModal, React, showToast, TextInput, UserStore, useEffect, useState, useStateFromStores } from "@webpack/common";

import { deriveKey, fingerprint, generateKeys, publicFromPrivate } from "./crypto";
import { chatLocked, LIMITATIONS, lockChat, settings, toggleChannel, unlockChat, useSessionRevision } from "./index";
import { openKeys, SavedKeys, sealKeys, Vault } from "./vault";
import { attachEncryptedImage } from "./images";

const drafts = new Map<string, SavedKeys>();
let setupOpen = false;
export function clearDrafts() { drafts.clear(); setupOpen = false; }
const emptyKeys = (): SavedKeys => ({ privateKey: "", publicKey: "", peerKey: "" });

export async function hasSavedKeys(channel: string) {
    const account = UserStore.getCurrentUser()?.id;
    return Boolean(account && await DataStore.get<Vault>(`EncryptedChats/vault/v1/${account}/${channel}`).catch(() => undefined));
}

function chatLabel(channel: string) {
    const dm = ChannelStore.getChannel(channel);
    if (dm?.type === 1) {
        const user = UserStore.getUser(dm.recipients[0]);
        return `DM with ${user?.globalName || user?.username || dm.recipients[0]}`;
    }
    return `${dm?.type === 3 ? "Group" : "Channel"}: ${dm?.name || channel}`;
}

function ChatKeys({ account, channel, close }: { account: string; channel: string; close(): void; }) {
    useSessionRevision();
    const context = `EncryptedChats/vault/v1/${account}/${channel}`;
    const dm = ChannelStore.getChannel(channel);
    const dmPeer = dm?.type === 1 ? dm.recipients[0] : "";
    const [keys, setKeys] = useState<SavedKeys>(() => drafts.get(context) ?? { ...emptyKeys(), peerId: dmPeer });
    const [password, setPassword] = useState("");
    const [status, setStatus] = useState("");
    const [busy, setBusy] = useState(false);
    const [loaded, setLoaded] = useState(false);
    const [saved, setSaved] = useState(false);
    const { channels } = settings.use(["channels"]);
    useEffect(() => {
        let active = true;
        DataStore.get<Vault>(context).then(value => {
            if (active) { setSaved(Boolean(value)); setLoaded(true); }
        }, () => { if (active) setStatus("Cannot read local key storage. Saving and generation are blocked."); });
        return () => { active = false; };
    }, [context]);
    function update(value: SavedKeys) { drafts.set(context, value); setKeys(value); }
    async function run(action: () => Promise<void>) {
        setBusy(true);
        try { await action(); }
        catch (error) { setStatus(error instanceof Error ? error.message : "Could not complete key setup."); }
        finally { setBusy(false); }
    }
    async function persist(value: SavedKeys) {
        if (UserStore.getCurrentUser()?.id !== account) throw new Error("Account changed. Reopen this window.");
        const existing = await DataStore.get<Vault>(context);
        if (existing) {
            let old: SavedKeys;
            try { old = await openKeys(existing, password, context); }
            catch { throw new Error("Wrong vault password or damaged saved keys. Existing keys were not changed."); }
            if (old.privateKey !== value.privateKey) throw new Error("This chat already has a saved private key. Unlock it instead of replacing it.");
        }
        const normalized = { ...value, privateKey: value.privateKey.trim(), peerKey: value.peerKey.trim(), peerId: dmPeer || value.peerId?.trim() || "", publicKey: await publicFromPrivate(value.privateKey) };
        if (normalized.peerKey) await deriveKey(normalized.privateKey, normalized.peerKey, channel, account);
        const encrypted = await sealKeys(normalized, password, context);
        await DataStore.set(context, encrypted);
        update(normalized); setSaved(true);
        return normalized;
    }
    const enabled = channels.split(",").includes(channel);
    const unlocked = !chatLocked(channel);
    const solo = dm?.type !== 1 && dm?.type !== 3;
    const disabled = busy || !loaded;
    return <section className="vc-encrypted-chats-settings">
        <p className="vc-encrypted-chats-setup-status">{chatLabel(channel)}. Encryption {enabled ? "ON" : "OFF"}. {saved ? `Keys saved locally, ${unlocked ? "unlocked" : "locked"}.` : "No keys saved yet."} The message-bar lock toggles both sending and decryption.</p>
        <p>{saved ? "Your keys are saved in a password-encrypted vault on this device. Enter your vault password to unlock them or manage them below." : "Choose a strong vault password (at least 12 characters, not your Discord password). Generate your keys, or paste an existing private key and save it. Then add the other person's public key and click Save and protect chat."}</p>
        <div className="vc-encrypted-chats-field"><label>Local vault password</label>
        <TextInput aria-label="Local vault password" placeholder="Local vault password (not your Discord password)" type="password" value={password} onChange={setPassword} disabled={busy} /></div>
        <div className="vc-encrypted-chats-field"><label>Your private key</label>
        <TextInput aria-label="Your private key" placeholder="Your private key" type="password" value={keys.privateKey} onChange={privateKey => update({ ...keys, privateKey, publicKey: "" })} disabled={busy || saved} />
        <Button disabled={!keys.privateKey || busy} onClick={() => run(async () => { await copyToClipboard(keys.privateKey); setStatus("Private key copied. Store it privately; never send it to anyone. Your clipboard now contains a secret."); })}>Copy private key</Button></div>
        <div className="vc-encrypted-chats-field"><label>Your public key</label>
        <TextInput aria-label="Your public key" placeholder="Your public key (share this)" value={keys.publicKey} editable={false} />
        <Button disabled={!keys.publicKey || busy} onClick={() => run(async () => { await copyToClipboard(keys.publicKey); setStatus("Public key copied. This is the key you can share."); })}>Copy public key</Button></div>
        {!dmPeer && <div className="vc-encrypted-chats-field"><label>Other person's Discord user ID</label>
        <TextInput aria-label="Other person's Discord user ID" placeholder="Required for group DMs and server channels" value={keys.peerId || ""} onChange={peerId => update({ ...keys, peerId })} disabled={busy} />
        <Button disabled={disabled || !keys.peerId} onClick={() => run(async () => {
            const peer = keys.peerId;
            const source = ChannelStore.getSortedPrivateChannels().find(item => item.type === 1 && item.recipients[0] === peer);
            if (!source) throw new Error("Open a DM with this person first, or paste your existing private key and their public key.");
            const sourceContext = `EncryptedChats/vault/v1/${account}/${source.id}`;
            const vault = await DataStore.get<Vault>(sourceContext);
            if (!vault) throw new Error("No saved DM keys found for this person.");
            let imported: SavedKeys;
            try { imported = await openKeys(vault, password, sourceContext); }
            catch { throw new Error("Enter the vault password used for your DM with this person."); }
            if (saved && keys.privateKey && keys.privateKey !== imported.privateKey) throw new Error("This channel has another saved key. Existing keys were not replaced.");
            await persist({ ...imported, peerId: peer });
            setStatus("Existing DM key pair copied into this channel's encrypted vault. No new key pair was generated. Click Save and protect chat when ready.");
        })}>Use saved DM keys for this person</Button></div>}
        <div className="vc-encrypted-chats-field"><label>Other person's public key</label>
        <TextInput aria-label="Other person's public key" placeholder="Other person's public key" value={keys.peerKey} onChange={peerKey => update({ ...keys, peerKey })} disabled={busy} />
        <Button disabled={!keys.peerKey || busy} onClick={() => run(async () => { await copyToClipboard(keys.peerKey); setStatus("Other person's public key copied."); })}>Copy peer public key</Button></div>
        <h3>Set up</h3>
        <div className="vc-encrypted-chats-actions">
        {!saved && <Button disabled={disabled || Boolean(keys.privateKey)} onClick={() => run(async () => {
            if (password.length < 12) throw new Error("Enter a vault password of at least 12 characters first.");
            const pair = await generateKeys();
            const stored = await persist({ ...pair, peerKey: keys.peerKey, peerId: dmPeer || keys.peerId });
            setStatus(`Generated and saved locally. Your fingerprint: ${await fingerprint(stored.publicKey)}. Back up your private key and vault password.`);
        })}>Generate and save my keys</Button>}
        <Button disabled={disabled || !keys.privateKey} onClick={() => run(async () => {
            await persist(keys); setStatus("Keys saved locally. Your public key has not changed. Protect the chat after adding the peer public key.");
        })}>Save keys locally</Button>
        <Button disabled={disabled || !keys.privateKey || !keys.peerKey} onClick={() => run(async () => {
            const value = await persist(keys);
            await unlockChat(channel, value.privateKey, value.peerKey, value.peerId);
            toggleChannel(channel, true);
            setStatus(`Saved locally. Chat protected and unlocked. Peer fingerprint: ${await fingerprint(value.peerKey)}. Verify before sending.`);
        })}>Save and protect chat</Button>
        {solo && <Button disabled={disabled || !keys.privateKey} onClick={() => run(async () => {
            const value = await persist({ ...keys, peerKey: await publicFromPrivate(keys.privateKey), peerId: account });
            await unlockChat(channel, value.privateKey, value.peerKey, value.peerId);
            toggleChannel(channel, true);
            setStatus(`Saved locally. Channel protected for you only with a key derived from your private key. Your fingerprint: ${await fingerprint(value.publicKey)}. Back up your private key and vault password.`);
        })}>Protect for me only</Button>}
        </div>
        <h3>Manage</h3>
        <div className="vc-encrypted-chats-actions">
        <Button disabled={disabled || !saved} onClick={() => run(async () => {
            const vault = await DataStore.get<Vault>(context);
            if (!vault) throw new Error("No saved keys for this chat.");
            let stored: SavedKeys;
            try { stored = await openKeys(vault, password, context); }
            catch { throw new Error("Wrong vault password or damaged saved keys. Nothing was changed."); }
            if (UserStore.getCurrentUser()?.id !== account) throw new Error("Account changed. Reopen this window.");
            update({ ...stored, peerId: dmPeer || stored.peerId });
            if (stored.peerKey && settings.store.channels.split(",").includes(channel)) await unlockChat(channel, stored.privateKey, stored.peerKey, stored.peerId);
            setStatus(`Saved keys restored${stored.peerKey && settings.store.channels.split(",").includes(channel) ? " and chat unlocked" : ""}. Your fingerprint: ${await fingerprint(stored.publicKey)}.`);
        })}>Unlock saved keys</Button>
        <Button disabled={busy} onClick={() => {
            lockChat(channel); drafts.delete(context); setKeys(emptyKeys()); setPassword("");
            setStatus("Locked. Saved keys remain on this device. Enter the vault password and click Unlock saved keys to restore them.");
        }}>Lock chat</Button>
        <Button disabled={busy} onClick={() => {
            close();
            attachEncryptedImage(channel).catch(error => showToast({ text: error instanceof Error ? error.message : "Image encryption failed. Nothing uploaded.", variant: "critical" }));
        }}>Attach encrypted image</Button>
        <Button disabled={busy} variant="dangerSecondary" onClick={() => {
            lockChat(channel);
            toggleChannel(channel, false);
            setStatus("Protection removed. Future messages are plaintext. Saved keys are retained so old history can be recovered.");
        }}>Turn off for this channel</Button>
        <Button disabled={disabled || !saved} variant="dangerSecondary" onClick={() => run(async () => {
            const vault = await DataStore.get<Vault>(context);
            if (!vault) throw new Error("No saved keys for this channel.");
            try { await openKeys(vault, password, context); }
            catch { throw new Error("Wrong vault password or damaged saved keys. Nothing was deleted."); }
            if (UserStore.getCurrentUser()?.id !== account) throw new Error("Account changed. Reopen this window.");
            await DataStore.del(context);
            lockChat(channel); drafts.delete(context); setKeys(emptyKeys()); setPassword(""); setSaved(false);
            setStatus("Saved keys deleted from this device for this channel. Encryption stays on and sending is blocked until you save new keys or turn it off. Messages stay encrypted; you need your backed-up private key to read them again.");
        })}>Delete saved keys for this channel</Button>
        </div>
        <p className="vc-encrypted-chats-setup-status" role="status">{status}</p>
    </section>;
}

function SetupModal({ channel, modal }: { channel: string; modal: RenderModalProps; }) {
    const account = useStateFromStores([UserStore], () => UserStore.getCurrentUser()?.id);
    useEffect(() => () => { setupOpen = false; }, []);
    return <Modal {...modal} size="lg" title="Encryption setup" actions={[{ text: "Close", variant: "secondary", onClick: modal.onClose }]}>
        {account ? <ChatKeys key={`${account}/${channel}`} account={account} channel={channel} close={modal.onClose} /> : <p>Discord is still loading your account. Try again shortly.</p>}
    </Modal>;
}

export function openSetup(channel: string) {
    if (setupOpen) return;
    if (!ChannelStore.getChannel(channel)) { showToast({ text: "Open the channel in Discord first.", variant: "critical" }); return; }
    setupOpen = true;
    openModal(modal => <SetupModal channel={channel} modal={modal} />);
}

export function Setup() {
    return <section className="vc-encrypted-chats-settings">
        <details><summary>Features and limitations</summary><p>{LIMITATIONS}</p></details>
        <p>Set up keys inside a chat: click the lock icon in the message bar. The first time in a chat it opens Encryption setup; later, right-click the lock for setup, keys and encrypted images. Keys save locally, encrypted with your vault password. Restarting requires your vault password, not a new keypair. Back up your private key and password; clearing Discord's local data can delete the vault.</p>
    </section>;
}
