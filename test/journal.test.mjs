// Failing-if-broken: every changed soul reaches Durable Object storage.
// storage.put(entries) takes at most 128 pairs per call, and a busy queue
// changes more than that between two snapshots (each vote is its own soul).
// Below that: the Durable Object lifecycle (sockets, alarm, import, outbound
// dial) and the entry Worker's routes, with storage and sockets faked.
// A test marked `todo` describes a known bug: it reports, but does not fail the run.
// Run: npm run test:journal
import assert from "node:assert/strict";
import test from "node:test";
import worker from "../src/index.js";
import { GunRelay } from "../src/relay.js";

const MAX_KEYS = 128; // https://developers.cloudflare.com/durable-objects/api/sqlite-storage-api/

function relayOn(rows, { env = {}, sockets = [] } = {}) {
  const storage = {
    failPuts: 0,
    alarms: 0,
    async list() { return new Map(rows); },
    async get(k) { return rows.get(k); },
    async put(k, v) {
      const entries = typeof k === "string" ? [[k, v]] : Object.entries(k);
      if (entries.length > MAX_KEYS) throw new RangeError(`put got ${entries.length} keys, max ${MAX_KEYS}`);
      if (storage.failPuts-- > 0) throw new Error("storage unavailable");
      for (const [key, val] of entries) rows.set(key, structuredClone(val));
    },
    async delete(k) { rows.delete(k); },
    async setAlarm() { storage.alarms++; },
  };
  let ready;
  const state = { storage, blockConcurrencyWhile: (fn) => (ready = fn()), getWebSockets: () => sockets };
  const relay = new GunRelay(state, env);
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

// ---------- helpers for the lifecycle tests ----------

const until = async (ok, what) => {
  for (let i = 0; i < 200 && !ok(); i++) await new Promise((r) => setTimeout(r, 10));
  assert.ok(ok(), `timed out: ${what}`);
};
const fakeSocket = () => {
  const sent = [];
  return { sent, send: (raw) => sent.push(raw) };
};
const putMsg = (id, soul, key, value, state) =>
  JSON.stringify({ "#": id, put: { [soul]: { _: { "#": soul, ">": { [key]: state } }, [key]: value } } });
const getMsg = (id, soul) => JSON.stringify({ "#": id, get: { "#": soul } });
const stubFetch = (t, fn) => t.mock.method(globalThis, "fetch", fn);

// Replaces the global WebSocket that connectOutbound dials with.
function stubWebSocket(t) {
  const dials = [];
  const real = globalThis.WebSocket;
  globalThis.WebSocket = class extends EventTarget {
    constructor(url) { super(); this.url = url; this.sent = []; dials.push(this); }
    send(raw) { this.sent.push(raw); }
    close() { this.emit("close"); }
    emit(type) { this.dispatchEvent(new Event(type)); }
  };
  t.after(() => { globalThis.WebSocket = real; });
  return dials;
}

// ---------- journal content ----------

test("a changed soul is journaled again, an unchanged one is not", async () => {
  const rows = new Map();
  const { relay, storage, ready } = relayOn(rows);
  await ready;
  const ws = fakeSocket();
  await relay.webSocketMessage(ws, putMsg("c1-", "t/a", "text", "old", 1000));
  await relay.webSocketMessage(ws, putMsg("c2-", "t/b", "text", "same", 1000));
  await holds(relay, 2);
  await relay.snapshotJournal();

  await relay.webSocketMessage(ws, putMsg("c3-", "t/a", "text", "new", 2000));
  await until(() => relay.gun._.graph["t/a"].text === "new", "update applied");
  const written = [];
  const put = storage.put;
  storage.put = (k, v) => { written.push(...Object.keys(k)); return put(k, v); };
  await relay.snapshotJournal();
  assert.deepEqual(written, ["soul:t/a"]);
  assert.equal(rows.get("soul:t/a").text, "new");
});

test("a restart keeps write times, so a stale write cannot win", async () => {
  const rows = new Map([["soul:t/a", { _: { "#": "t/a", ">": { text: 2000 } }, text: "current" }]]);
  const { relay, ready } = relayOn(rows);
  await ready;
  await holds(relay, 1);
  assert.equal(relay.gun._.graph["t/a"]._[">"].text, 2000);

  const ws = fakeSocket();
  await relay.webSocketMessage(ws, putMsg("s1-", "t/a", "text", "stale", 1000));
  // A later message on the same socket proves the stale one was handled.
  await relay.webSocketMessage(ws, putMsg("s2-", "t/b", "text", "marker", 1000));
  await holds(relay, 2);
  assert.equal(relay.gun._.graph["t/a"].text, "current");
});

// ---------- client sockets ----------

test("a write from one socket reaches a subscribed socket until it closes", async () => {
  const { relay, ready } = relayOn(new Map());
  await ready;
  const a = fakeSocket();
  const b = fakeSocket();
  relay.attachInbound(a);
  relay.attachInbound(b);
  await relay.webSocketMessage(b, getMsg("g1-", "t/room"));
  await relay.webSocketMessage(a, putMsg("w1-", "t/room", "p1", "hello-one", 1000));
  await until(() => b.sent.join().includes("hello-one"), "b receives the write");

  await relay.webSocketClose(b);
  assert.equal(relay.inbound.has(b), false);
  assert.equal(relay.inbound.size, 1);
  const before = b.sent.length;
  await relay.webSocketMessage(a, putMsg("w2-", "t/room", "p2", "hello-two", 1000));
  await until(() => relay.gun._.graph["t/room"].p2 === "hello-two", "second write applied");
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(b.sent.length, before);
});

test("binary frames are read, and garbage does not break the relay", async () => {
  const { relay, ready } = relayOn(new Map());
  await ready;
  const ws = fakeSocket();
  for (const junk of ["", "not json", "{", "[", "null"]) await relay.webSocketMessage(ws, junk);
  await relay.webSocketMessage(ws, new TextEncoder().encode(putMsg("b1-", "t/bin", "text", "ok", 1000)).buffer);
  await until(() => relay.gun._.graph["t/bin"]?.text === "ok", "binary write applied");
});

test("sockets that outlived hibernation are attached again on boot", async () => {
  const ws = fakeSocket();
  const rows = new Map([["soul:t/a", { _: { "#": "t/a", ">": { text: 1000 } }, text: "kept" }]]);
  const { relay, ready } = relayOn(rows, { sockets: [ws] });
  await ready;
  assert.equal(relay.inbound.size, 1);
  await holds(relay, 1);
  await relay.webSocketMessage(ws, getMsg("h1-", "t/a"));
  assert.equal(relay.inbound.size, 1);
  await until(() => ws.sent.join().includes("kept"), "old data is served");
});

// ---------- alarm ----------

test("the alarm repeats while a socket is open and stops when idle", async () => {
  const ws = fakeSocket();
  const { relay, storage, ready } = relayOn(new Map(), { sockets: [ws] });
  await ready;
  assert.equal(storage.alarms, 1);
  await relay.alarm();
  assert.equal(storage.alarms, 2);

  await relay.webSocketClose(ws); // an alarm is already set, so no second one
  assert.equal(storage.alarms, 2);
  await relay.alarm();
  assert.equal(storage.alarms, 2);
});

test("every second alarm sends a heartbeat", async () => {
  const ws = fakeSocket();
  const { relay, ready } = relayOn(new Map(), { sockets: [ws] });
  await ready;
  const beats = () => ws.sent.filter((m) => m === "[]").length;
  await relay.alarm();
  assert.equal(beats(), 0);
  await relay.alarm();
  assert.equal(beats(), 1);
});

test("a failed setAlarm does not block the next one", async () => {
  const { relay, storage, ready } = relayOn(new Map());
  await ready;
  await relay.alarm();
  const setAlarm = storage.setAlarm;
  storage.setAlarm = async () => { throw new Error("storage unavailable"); };
  await relay.armAlarm(1000);
  storage.setAlarm = setAlarm;
  const before = storage.alarms;
  await relay.armAlarm(1000);
  assert.equal(storage.alarms, before + 1);
});

test("a failed final journal write is retried after the last socket closes", {
  todo: "BUG: alarm() catches the error and does not re-arm when no socket is open",
}, async () => {
  const rows = new Map();
  const { relay, storage, ready } = relayOn(rows);
  await ready;
  const ws = fakeSocket();
  await relay.webSocketMessage(ws, putMsg("f1-", "t/last", "text", "last words", 1000));
  await holds(relay, 1);
  await relay.webSocketClose(ws);
  storage.failPuts = 1;
  const before = storage.alarms;
  await relay.alarm();
  assert.equal(rows.size, 0);
  assert.equal(storage.alarms, before + 1, "unsaved data needs another alarm");
});

// ---------- one-time import ----------

const IMPORT = { GUN_IMPORT_URL: "http://old.test/export" };

test("an import runs once and is journaled", async (t) => {
  const graph = { "t/old": { _: { "#": "t/old", ">": { text: 1000 } }, text: "carried" }, junk: null };
  const fetched = stubFetch(t, async () => Response.json(graph));
  const rows = new Map();
  const first = relayOn(rows, { env: IMPORT });
  await first.ready;
  await holds(first.relay, 1);
  await first.relay.snapshotJournal();
  assert.equal(rows.get("soul:t/old").text, "carried");
  assert.ok(rows.has("import:" + IMPORT.GUN_IMPORT_URL));

  await relayOn(rows, { env: IMPORT }).ready;
  assert.equal(fetched.mock.callCount(), 1);
});

test("a failed import does not stop the relay and is tried on the next boot", async (t) => {
  const fetched = stubFetch(t, async () => Response.json({ error: "down" }, { status: 503 }));
  const rows = new Map();
  const { relay, ready } = relayOn(rows, { env: IMPORT });
  await ready;
  hear(relay, 1);
  await holds(relay, 1);
  assert.equal(rows.has("import:" + IMPORT.GUN_IMPORT_URL), false);
  await relayOn(rows, { env: IMPORT }).ready;
  assert.equal(fetched.mock.callCount(), 2);
});

test("a large import is fully stored by the end of boot", async (t) => {
  const graph = Object.fromEntries(Array.from({ length: 3000 }, (_, i) => [vote(i)._["#"], vote(i)]));
  stubFetch(t, async () => Response.json(graph));
  const rows = new Map();
  await relayOn(rows, { env: IMPORT }).ready;
  assert.ok(rows.has("import:" + IMPORT.GUN_IMPORT_URL));
  assert.equal(rows.size - 1, 3000);
});

test("an import that could not be stored is fetched again on the next boot", {
  todo: "BUG: maybeImport() writes the done marker before the souls, so a failed write loses the import",
}, async (t) => {
  const fetched = stubFetch(t, async () => Response.json({ [vote(1)._["#"]]: vote(1) }));
  const rows = new Map();
  const { storage, ready } = relayOn(rows, { env: IMPORT });
  const put = storage.put;
  storage.put = async (k, v) => {
    if (typeof k !== "string") throw new Error("storage unavailable");
    return put(k, v);
  };
  await ready;
  assert.equal([...rows.keys()].some((k) => k.startsWith("soul:")), false);
  await relayOn(rows, { env: IMPORT }).ready;
  assert.equal(fetched.mock.callCount(), 2);
});

// ---------- outbound dial ----------

const PEER = { GUN_PEERS: " http://up.test/gun , " };

test("an outbound peer is dialled, joined to the mesh, and redialled after a drop", async (t) => {
  const dials = stubWebSocket(t);
  const { relay, ready } = relayOn(new Map(), { env: PEER });
  await ready;
  assert.deepEqual(dials.map((d) => d.url), ["ws://up.test/gun"]);
  dials[0].emit("open");
  assert.equal(relay.outbound.size, 1);
  relay.dialOutbound();
  assert.equal(dials.length, 1, "an open peer is not dialled twice");

  t.mock.timers.enable({ apis: ["setTimeout"] });
  dials[0].emit("close");
  assert.equal(relay.outbound.size, 0);
  t.mock.timers.tick(4999);
  assert.equal(dials.length, 1);
  t.mock.timers.tick(1);
  assert.equal(dials.length, 2);
});

test("redial waits grow from 5 s and stop at 60 s", async (t) => {
  const dials = stubWebSocket(t);
  const { ready } = relayOn(new Map(), { env: PEER });
  await ready;
  t.mock.timers.enable({ apis: ["setTimeout"] });
  for (const wait of [5000, 10000, 20000, 40000, 60000, 60000]) {
    const n = dials.length;
    dials.at(-1).emit("error"); // the relay closes it, which schedules the redial
    t.mock.timers.tick(wait - 1);
    assert.equal(dials.length, n, `no dial before ${wait} ms`);
    t.mock.timers.tick(1);
    assert.equal(dials.length, n + 1, `dial at ${wait} ms`);
  }
});

test("a peer that is still connecting is not dialled again", {
  todo: "BUG: outbound is filled on open, so each alarm starts one more dial to a slow or dead peer",
}, async (t) => {
  const dials = stubWebSocket(t);
  const { relay, ready } = relayOn(new Map(), { env: PEER, sockets: [fakeSocket()] });
  await ready;
  await relay.alarm();
  await relay.alarm();
  assert.equal(dials.length, 1);
});

// ---------- HTTP ----------

test("/healthz reports souls, peers and journaled souls", async () => {
  const { relay, ready } = relayOn(new Map(), { sockets: [fakeSocket()] });
  await ready;
  hear(relay, 2);
  await holds(relay, 2);
  const health = async () => (await relay.fetch(new Request("http://relay.test/healthz"))).json();
  const before = await health();
  assert.deepEqual([before.ok, before.souls, before.peers, before.journaled], [true, 2, 1, 0]);
  await relay.snapshotJournal();
  assert.equal((await health()).journaled, 2);
});

test("the Worker sends only health checks and websockets to the one relay object", async () => {
  const names = new Set();
  const proxied = [];
  const env = {
    GUN_RELAY: {
      idFromName: (name) => { names.add(name); return name; },
      get: () => ({ fetch: async (req) => { proxied.push(new URL(req.url).pathname); return new Response("from relay"); } }),
    },
  };
  const go = (path, headers) => worker.fetch(new Request("http://relay.test" + path, { headers }), env);
  const ws = { Upgrade: "websocket" };

  for (const path of ["/", "/gun"]) {
    const res = await go(path);
    assert.equal(res.status, 200);
    assert.match(await res.text(), /alive/);
  }
  assert.equal((await go("/nope")).status, 404);
  assert.deepEqual(proxied, []);

  await go("/healthz");
  await go("/gun", ws);
  await go("/other", ws);
  assert.deepEqual(proxied, ["/healthz", "/gun", "/other"]);
  assert.deepEqual([...names], ["gun"]);
});
