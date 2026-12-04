/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { Button } from "@components/Button";
import { ModalCloseButton, ModalContent, ModalFooter, ModalHeader, ModalProps, ModalRoot, ModalSize, openModal } from "@utils/modal";
import { ChannelStore, NavigationRouter, React, RestAPI, showToast, TextInput, useEffect, useState } from "@webpack/common";

import { decrypt, PREFIX } from "./crypto";
import { chatLocked, protectedChat, sessionFor, useSessionRevision } from "./index";
import { promptUnlock } from "./unlock";

const PAGES_PER_LOAD = 5;
const MAX_RESULTS = 50;

interface ApiMessage { id: string; content?: string; timestamp: string; author: { id: string; username: string; global_name?: string | null; }; }
interface Entry { id: string; author: string; time: string; text: string; }

function Highlight({ text, terms }: { text: string; terms: string[]; }) {
    const pattern = new RegExp(`(${terms.map(term => term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})`, "gi");
    return <>{text.split(pattern).map((part, index) => index % 2 ? <mark key={index}>{part}</mark> : part)}</>;
}

function SearchModal({ channel, modal }: { channel: string; modal: ModalProps; }) {
    const revision = useSessionRevision();
    const [query, setQuery] = useState("");
    const [entries, setEntries] = useState<Entry[]>([]);
    const [scanned, setScanned] = useState(0);
    const [oldest, setOldest] = useState("");
    const [done, setDone] = useState(false);
    const [busy, setBusy] = useState(false);
    const [status, setStatus] = useState("");
    const cursor = React.useRef("");
    const alive = React.useRef(true);
    async function loadMore() {
        if (busy || done) return;
        setBusy(true); setStatus("");
        try {
            const session = sessionFor(channel);
            for (let page = 0; page < PAGES_PER_LOAD; page++) {
                const response = await RestAPI.get({ url: `/channels/${channel}/messages`, query: { limit: 100, ...(cursor.current ? { before: cursor.current } : {}) } });
                const batch: ApiMessage[] = response.body;
                if (!alive.current) return;
                if (sessionFor(channel) !== session) throw new Error("Chat keys changed. Search again.");
                const found: Entry[] = [];
                for (const message of batch) {
                    if (!message.content?.startsWith(PREFIX)) continue;
                    if (message.author.id !== session.account && message.author.id !== session.peer) continue;
                    try {
                        const text = await decrypt(message.author.id === session.account ? session.outgoing : session.incoming, message.content, channel, message.author.id);
                        found.push({ id: message.id, author: message.author.global_name || message.author.username, time: message.timestamp, text });
                    } catch { continue; }
                }
                if (batch.length) { cursor.current = batch[batch.length - 1].id; setOldest(batch[batch.length - 1].timestamp); }
                setScanned(value => value + batch.length);
                setEntries(value => [...value, ...found]);
                if (batch.length < 100) { setDone(true); break; }
            }
        } catch (error) { if (alive.current) setStatus(error instanceof Error ? error.message : "Could not load messages. Check channel access and try again."); }
        finally { if (alive.current) setBusy(false); }
    }
    useEffect(() => {
        void loadMore();
        return () => { alive.current = false; };
    }, []);
    useEffect(() => { if (chatLocked(channel)) modal.onClose(); }, [revision]);
    function jump(id: string) {
        const guild = ChannelStore.getChannel(channel)?.guild_id;
        modal.onClose();
        NavigationRouter.transitionTo(`/channels/${guild || "@me"}/${channel}/${id}`);
    }
    const terms = query.toLowerCase().split(/\s+/).filter(Boolean);
    const matches = terms.length ? entries.filter(entry => { const text = entry.text.toLowerCase(); return terms.every(term => text.includes(term)); }) : [];
    return <ModalRoot {...modal} size={ModalSize.MEDIUM}>
        <ModalHeader>
            <h3 className="vc-encrypted-chats-modal-title">Search encrypted messages</h3>
            <ModalCloseButton onClick={modal.onClose} />
        </ModalHeader>
        <ModalContent>
            <div className="vc-encrypted-chats-settings">
                <TextInput aria-label="Search encrypted messages" placeholder="Search decrypted messages in this channel" value={query} onChange={setQuery} autoFocus />
                <p className="vc-encrypted-chats-setup-status" role="status">
                    {busy ? "Loading and decrypting history… " : ""}Scanned {scanned} messages{oldest ? ` back to ${new Date(oldest).toLocaleDateString()}` : ""}, {entries.length} decrypted. {done ? "Reached the start of the channel. " : ""}{terms.length ? `${matches.length} match${matches.length === 1 ? "" : "es"}${matches.length > MAX_RESULTS ? `, showing ${MAX_RESULTS}` : ""}.` : "Type to search."} {status}
                </p>
                <div className="vc-encrypted-chats-search-results">
                    {matches.slice(0, MAX_RESULTS).map(entry => <div key={entry.id} className="vc-encrypted-chats-search-result">
                        <div className="vc-encrypted-chats-search-meta">
                            <span>{entry.author}</span><span>{new Date(entry.time).toLocaleString()}</span>
                            <Button size="small" onClick={() => jump(entry.id)}>Jump</Button>
                        </div>
                        <div className="vc-encrypted-chats-search-text"><Highlight text={entry.text} terms={terms} /></div>
                    </div>)}
                </div>
            </div>
        </ModalContent>
        <ModalFooter>
            <Button disabled={busy || done} onClick={() => void loadMore()}>Load older messages</Button>
            <Button variant="secondary" onClick={modal.onClose}>Close</Button>
        </ModalFooter>
    </ModalRoot>;
}

export function openSearch(channel: string) {
    if (!protectedChat(channel)) { showToast({ text: "Turn on encryption for this channel first.", variant: "critical" }); return; }
    if (chatLocked(channel)) { void promptUnlock(channel); return; }
    openModal(modal => <SearchModal channel={channel} modal={modal} />);
}
