// Failing-if-broken: every changed soul reaches Durable Object storage.
// storage.put(entries) takes at most 128 pairs per call, and a busy queue
// changes more than that between two snapshots (each vote is its own soul).
// Run: npm run test:journal
import assert from "node:assert/strict";
import test from "node:test";
import { GunRelay } from "../src/relay.js";

const MAX_KEYS = 128; // https://developers.cloudflare.com/durable-objects/api/sqlite-storage-api/

function relayOn(rows) {
  const storage = {
    failPuts: 0,
    async list() { return new Map(rows); },
    async get(k) { return rows.get(k); },
    async put(k, v) {
      const entries = typeof k === "string" ? [[k, v]] : Object.entries(k);
      if (entries.length > MAX_KEYS) throw new RangeError(`put got ${entries.length} keys, max ${MAX_KEYS}`);
      if (storage.failPuts-- > 0) throw new Error("storage unavailable");
      for (const [key, val] of entries) rows.set(key, structuredClone(val));
    },
    async delete(k) { rows.delete(k); },
    async setAlarm() {},
  };
  let ready;
  const state = { storage, blockConcurrencyWhile: (fn) => (ready = fn()), getWebSockets: () => [] };
  const relay = new GunRelay(state, {});
  return { relay, storage, ready };
}
const vote = (i) => ({ _: { "#": `t/room/v/p${i}`, ">": { voter: 1000 + i } }, voter: 1 });
// The ids end in "-" because Gun makes ids of its own by adding a digit: m1 + 0 = m10.
const hear = (relay, n) => {
  for (let i = 0; i < n; i++) {
    const node = vote(i);
    relay.mesh.hear(JSON.stringify({ "#": `m${i}-`, put: { [node._["#"]]: node } }), { id: "in", wire: { send() {} } });
  }
};
// Gun takes in messages in slices, so wait for the graph instead of a fixed time.
const holds = async (relay, n) => {
  const size = () => Object.keys(relay.gun._.graph).length;
  for (let i = 0; i < 200 && size() < n; i++) await new Promise((r) => setTimeout(r, 25));
  assert.equal(size(), n);
};

test("a burst of 300 votes is journaled and survives a restart", async () => {
  const rows = new Map();
  const { relay, ready } = relayOn(rows);
  await ready;
  hear(relay, 300);
  await holds(relay, 300);
  await relay.snapshotJournal();
  assert.equal(rows.size, 300);

  const second = relayOn(rows);
  await second.ready;
  await holds(second.relay, 300);
});

test("a failed write is tried again at the next snapshot", async () => {
  const rows = new Map();
  const { relay, storage, ready } = relayOn(rows);
  await ready;
  hear(relay, 3);
  await holds(relay, 3);
  storage.failPuts = 1;
  await relay.snapshotJournal().catch(() => {});
  await relay.snapshotJournal();
  assert.equal(rows.size, 3);
});
