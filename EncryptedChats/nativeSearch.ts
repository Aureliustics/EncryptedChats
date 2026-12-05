/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { ChannelStore, RestAPI, SelectedChannelStore } from "@webpack/common";

import { decrypt, PREFIX } from "./crypto";
import { chatLocked, protectedChat, sessionFor, settings } from "./index";

const NATIVE_PAGES = 10;
const NATIVE_REFRESH_PAGES = 5;
const NATIVE_CHANNELS = 5;
const MAX_NATIVE_HITS = 25;
const SEARCH_URL = /^\/(channels|guilds|users)\/(\d+|@me)\/messages\/search(\/tabs)?$/;
const UNSUPPORTED_FILTERS = ["has", "mentions", "mentions_role_id", "mention_everyone", "replied_to_user_id", "replied_to_message_id", "pinned", "embed_type", "embed_provider", "link_hostname", "attachment_filename", "attachment_extension", "author_type", "min_id", "max_id", "command_id", "command_name"];

type Session = ReturnType<typeof sessionFor>;
type RestGet = typeof RestAPI.get;
interface ApiMessage { id: string; content?: string; hit?: boolean; author: { id: string; }; }
interface Entry { id: string; text: string; message: ApiMessage; }
interface Index { session: Session; entries: Map<string, Entry>; newest: bigint; stale: boolean; }
interface Plan { tabs: boolean; params: Record<string, any>; terms: string[]; channels: string[]; authors: string[]; }

const indexes = new Map<string, Index>();
const pending = new Map<string, Promise<Index>>();
const originals: Partial<Record<"get" | "post", RestGet>> = {};

export function clearSearchIndex(channel?: string) {
    if (channel) {
        indexes.delete(channel);
        pending.delete(channel);
    } else {
        indexes.clear();
        pending.clear();
    }
}

export function markSearchStale() {
    for (const index of indexes.values()) index.stale = true;
}

const list = (value: unknown): string[] => Array.isArray(value) ? value.map(String) : value == null || value === "" ? [] : [String(value)];

function parseQuery(query: unknown): Record<string, any> {
    if (typeof query !== "string") return (query as Record<string, any>) ?? {};
    const params: Record<string, any> = {};
    for (const [name, value] of new URLSearchParams(query)) {
        const key = name.replace(/\[\]$/, "");
        params[key] = key in params ? [...list(params[key]), value] : value;
    }
    return params;
}

function compare(a: string, b: string, asc: boolean) {
    const x = BigInt(a), y = BigInt(b);
    return x === y ? 0 : (x > y) === asc ? 1 : -1;
}

async function fetchPage(channel: string, before: string): Promise<ApiMessage[]> {
    const response = await RestAPI.get({ url: `/channels/${channel}/messages`, query: { limit: 100, ...(before ? { before } : {}) } });
    return response.body;
}

async function decryptPage(channel: string, session: Session, batch: ApiMessage[]) {
    const found: Entry[] = [];
    for (const message of batch) {
        if (!message.content?.startsWith(PREFIX)) continue;
        if (message.author.id !== session.account && message.author.id !== session.peer) continue;
        try {
            const text = await decrypt(message.author.id === session.account ? session.outgoing : session.incoming, message.content, channel, message.author.id);
            found.push({ id: message.id, text, message });
        } catch { continue; }
    }
    return found;
}

async function loadIndex(channel: string) {
    const session = sessionFor(channel);
    let index = indexes.get(channel);
    if (!index || index.session !== session) {
        index = { session, entries: new Map(), newest: 0n, stale: false };
        indexes.set(channel, index);
    }
    if (index.newest && !index.stale) return index;
    const pages = index.newest ? NATIVE_REFRESH_PAGES : NATIVE_PAGES;
    let top = index.newest;
    let before = "";
    index.stale = false;
    for (let page = 0; page < pages; page++) {
        const batch = await fetchPage(channel, before);
        if (sessionFor(channel) !== session) throw new Error("Chat keys changed. Search again.");
        for (const entry of await decryptPage(channel, session, batch)) index.entries.set(entry.id, entry);
        if (!batch.length) break;
        if (BigInt(batch[0].id) > top) top = BigInt(batch[0].id);
        before = batch[batch.length - 1].id;
        if (batch.length < 100 || (index.newest && BigInt(before) <= index.newest)) break;
    }
    index.newest = top;
    return index;
}

function syncIndex(channel: string) {
    let work = pending.get(channel);
    if (!work) {
        work = loadIndex(channel).finally(() => pending.delete(channel));
        pending.set(channel, work);
    }
    return work;
}

export function warmSearch() {
    const channel = SelectedChannelStore.getChannelId();
    if (channel && settings.store.nativeSearch && protectedChat(channel) && !chatLocked(channel)) void syncIndex(channel).catch(() => undefined);
}

export function trackMessage(channel: string, message: Partial<ApiMessage> & { id: string; }) {
    const index = indexes.get(channel);
    if (!index) return;
    const known = index.entries.get(message.id);
    if (known && typeof message.content !== "string") {
        known.message = { ...known.message, ...message };
        return;
    }
    const full = { ...known?.message, ...message };
    if (!full.author || typeof full.content !== "string") return;
    void decryptPage(channel, index.session, [full as ApiMessage]).then(([entry]) => {
        if (indexes.get(channel) !== index) return;
        if (entry) index.entries.set(entry.id, entry);
        else index.entries.delete(message.id);
    });
}

export function untrackMessages(channel: string, ids: string[]) {
    const index = indexes.get(channel);
    if (index) for (const id of ids) index.entries.delete(id);
}

function planSearch(request: Parameters<RestGet>[0]): Plan | null {
    if (typeof request === "string" || !settings.store.nativeSearch) return null;
    const match = SEARCH_URL.exec(request.url.split("?")[0]);
    if (!match) return null;
    const tabs = Boolean(match[3]);
    const params: Record<string, any> = (tabs ? request.body?.tabs?.messages : parseQuery(request.query)) ?? {};
    const saved = settings.store.channels.split(",").filter(Boolean);
    const filtered = list(tabs ? request.body?.channel_ids : params.channel_id);
    const scope = match[1] === "channels" ? [match[2]]
        : match[1] === "users" ? saved.filter(id => [1, 3].includes(ChannelStore.getChannel(id)?.type ?? -1))
            : filtered.length ? filtered : saved.filter(id => ChannelStore.getChannel(id)?.guild_id === match[2]);
    const channels = scope.filter(id => protectedChat(id) && !chatLocked(id)).slice(0, NATIVE_CHANNELS);
    if (!channels.length) return null;
    if ((Number(params.offset) || 0) > 0 || Object.keys(params.cursor ?? {}).length) return null;
    if (UNSUPPORTED_FILTERS.some(key => list(params[key]).length)) return null;
    const terms = [params.content, ...list(params.contents)].filter(value => typeof value === "string").join(" ").toLowerCase().split(/\s+/).filter(Boolean);
    if (!terms.length) return null;
    return { tabs, params, terms, channels, authors: list(params.author_id) };
}

function safePlan(request: Parameters<RestGet>[0]) {
    try { return planSearch(request); } catch { return null; }
}

async function mergeSearch(plan: Plan, response: any, loading: Promise<(Index | null)[]>) {
    const target = plan.tabs ? response?.body?.tabs?.messages : response?.body;
    if (!Array.isArray(target?.messages)) return;
    const seen = new Set<string>(target.messages.flat().map((message: ApiMessage) => message.id));
    const hits: ApiMessage[] = [];
    for (const index of await loading) {
        if (!index) continue;
        for (const entry of index.entries.values()) {
            if (seen.has(entry.id) || (plan.authors.length && !plan.authors.includes(entry.message.author.id))) continue;
            const text = entry.text.toLowerCase();
            if (plan.terms.every(term => text.includes(term))) hits.push(entry.message);
        }
    }
    if (!hits.length) return;
    const asc = plan.params.sort_order === "asc";
    hits.sort((a, b) => compare(a.id, b.id, asc));
    const added = hits.slice(0, MAX_NATIVE_HITS).map(message => [{ ...message, hit: true }]);
    const merged: ApiMessage[][] = [...added, ...target.messages];
    const key = (group: ApiMessage[]) => (group.find(message => message.hit) ?? group[0]).id;
    if (plan.params.sort_by !== "relevance") merged.sort((a, b) => compare(key(a), key(b), asc));
    target.messages = merged;
    target.total_results = (Number(target.total_results) || 0) + added.length;
}

export function installSearchHook() {
    if (originals.get) return;
    for (const method of ["get", "post"] as const) {
        const original = RestAPI[method];
        originals[method] = original;
        RestAPI[method] = (...args: Parameters<RestGet>) => {
            const request: Promise<any> = original.apply(RestAPI, args);
            const plan = safePlan(args[0]);
            if (!plan) return request;
            const loading = Promise.all(plan.channels.map(channel => syncIndex(channel).catch(() => null)));
            return request.then(async response => {
                await mergeSearch(plan, response, loading).catch(() => undefined);
                return response;
            });
        };
    }
}

export function removeSearchHook() {
    for (const method of ["get", "post"] as const) {
        const original = originals[method];
        if (original) RestAPI[method] = original;
        delete originals[method];
    }
    clearSearchIndex();
}
