import assert from "node:assert/strict";
import { performance } from "node:perf_hooks";
import { generateKeys, deriveKey, encrypt, decrypt, fingerprint } from "../EncryptedChats/crypto.ts";

const alice = await generateKeys();
const bob = await generateKeys();
const mallory = await generateKeys();
const start = performance.now();
const a = await deriveKey(alice.privateKey, bob.publicKey, "chat", "alice");
const b = await deriveKey(bob.privateKey, alice.publicKey, "chat", "alice");
const setupMs = performance.now() - start;
const text = "Hello 🔐 👨‍👩‍👧‍👦 <:custom:123456789> <a:dance:987654321> **bold** ||spoiler|| https://example.com/cat.gif 日本語";
const wire = await encrypt(a, text, "chat", "alice");
assert.equal(await decrypt(b, wire, "chat", "alice"), text);
assert.equal(await decrypt(a, wire, "chat", "alice"), text);
assert.notEqual(await encrypt(a, text, "chat", "alice"), wire);
assert.equal((await fingerprint(alice.publicKey)).length, 64);
await assert.rejects(decrypt(b, wire, "other-chat", "alice"));
await assert.rejects(decrypt(b, wire, "chat", "bob"));
const wrong = await deriveKey(mallory.privateKey, bob.publicKey, "chat", "alice");
await assert.rejects(decrypt(wrong, wire, "chat", "alice"));
const parts = wire.split(":");
const bytes = Buffer.from(parts[2], "base64"); bytes[0] ^= 1;
await assert.rejects(decrypt(b, `${parts[0]}:${parts[1]}:${bytes.toString("base64")}`, "chat", "alice"));
await assert.rejects(decrypt(b, "EC2:bad:bad", "chat", "alice"));
await assert.rejects(decrypt(b, "EC1:AA==:AA==", "chat", "alice"));
await assert.rejects(deriveKey("invalid", bob.publicKey, "chat", "alice"));
const reverse = await deriveKey(bob.privateKey, alice.publicKey, "chat", "bob");
await assert.rejects(decrypt(reverse, wire, "chat", "alice"));
assert.equal(await decrypt(a, await encrypt(a, "", "chat", "alice"), "chat", "alice"), "");
const benchStart = performance.now();
for (let i = 0; i < 300; i++) {
    const encrypted = await encrypt(a, text, "chat", "alice");
    assert.equal(await decrypt(b, encrypted, "chat", "alice"), text);
}
console.log(JSON.stringify({ passed: true, setupTwoKeysMs: setupMs, averageEncryptAndDecryptMs: (performance.now() - benchStart) / 300 }, null, 2));
