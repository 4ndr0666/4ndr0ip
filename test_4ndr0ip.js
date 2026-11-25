#!/usr/bin/env node
// test_4ndr0ip.js — 4ndr0ip v4.0.0 behavioral & regression test harness
// Executes the real content.js (MAIN), bridge.js (ISOLATED), background.js (SW),
// popup.js, manifest.json, and rules.json in isolated Node vm contexts.
'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');

const CONTENT_SRC = fs.readFileSync(path.join(__dirname, 'content.js'), 'utf8');
const BRIDGE_SRC = fs.readFileSync(path.join(__dirname, 'bridge.js'), 'utf8');
const BG_SRC = fs.readFileSync(path.join(__dirname, 'background.js'), 'utf8');
const POPUP_SRC = fs.readFileSync(path.join(__dirname, 'popup.js'), 'utf8');
const MANIFEST = JSON.parse(fs.readFileSync(path.join(__dirname, 'manifest.json'), 'utf8'));
const RULES = JSON.parse(fs.readFileSync(path.join(__dirname, 'rules.json'), 'utf8'));

const tests = [];
function test(name, fn) { tests.push({ name, fn }); }
function ok(cond, msg) { if (!cond) throw new Error(msg || 'assertion failed'); }
function eq(a, b, msg) { if (a !== b) throw new Error((msg || 'eq') + ': expected ' + JSON.stringify(b) + ', got ' + JSON.stringify(a)); }
async function flush() { for (let i = 0; i < 16; i++) await new Promise((r) => setImmediate(r)); }

// === Background SW loader (supports persistent storage across cold SW restarts) ===
function loadBackground(sharedStorage) {
  const store = sharedStorage || {};
  const listeners = { onMessage: [], onStartup: [], onInstalled: [] };
  const privacyCalls = [];
  const execCalls = [];

  const chrome = {
    runtime: {
      lastError: undefined,
      onMessage: { addListener: (fn) => listeners.onMessage.push(fn) },
      onStartup: { addListener: (fn) => listeners.onStartup.push(fn) },
      onInstalled: { addListener: (fn) => listeners.onInstalled.push(fn) }
    },
    storage: {
      local: {
        get(keys, cb) {
          const out = {};
          const ks = Array.isArray(keys) ? keys : [keys];
          for (const k of ks) if (k in store) out[k] = JSON.parse(JSON.stringify(store[k]));
          Promise.resolve().then(() => cb(out));
        },
        set(obj, cb) {
          for (const [k, v] of Object.entries(obj)) {
            // Simulate Chrome's JSON serialization (Set would become {}!)
            store[k] = JSON.parse(JSON.stringify(v));
          }
          Promise.resolve().then(() => cb && cb());
        },
        remove(keys, cb) {
          for (const k of (Array.isArray(keys) ? keys : [keys])) delete store[k];
          Promise.resolve().then(() => cb && cb());
        }
      }
    },
    scripting: {
      executeScript(opts) {
        execCalls.push(opts);
        return Promise.resolve([]);
      }
    },
    privacy: {
      network: {
        webRTCIPHandlingPolicy: {
          set(opts, cb) { privacyCalls.push(opts); if (cb) cb(); }
        }
      }
    }
  };

  const sandbox = { chrome, URL, Date, Promise, Set, Array, Object, Number, String, JSON, console };
  vm.runInNewContext(BG_SRC, sandbox, { filename: 'background.js' });

  function dispatch(msg, sender) {
    return new Promise((resolve) => {
      let responded = false;
      for (const fn of listeners.onMessage) {
        const keep = fn(msg, sender || {}, (res) => { responded = true; resolve(res); });
        if (keep) return;
      }
      if (!responded) resolve(undefined);
    });
  }

  return { sandbox, store, listeners, privacyCalls, execCalls, dispatch };
}

// === MAIN + ISOLATED page pair loader ===
function loadPageAndBridge(opts) {
  const o = opts || {};
  const attrs = {};
  const messageListeners = [];
  const runtimeSent = [];
  const storageChangedListeners = [];

  class FakeRTC {
    constructor(cfg) {
      this.cfg = cfg;
      this.listeners = [];
    }
    addEventListener(type, fn) { this.listeners.push({ type, fn }); }
    emitCandidate(candidate) {
      for (const l of this.listeners) if (l.type === 'icecandidate') l.fn({ candidate: { candidate } });
    }
    setLocalDescription(desc) { this.lastDesc = desc; return Promise.resolve(); }
    static generateCertificate() { return Promise.resolve('cert'); }
  }

  const sharedWindow = {
    RTCPeerConnection: FakeRTC,
    webkitRTCPeerConnection: FakeRTC,
    addEventListener(type, fn) { if (type === 'message') messageListeners.push(fn); },
    postMessage(data) {
      for (const fn of messageListeners) fn({ source: sharedWindow, data });
    }
  };
  const doc = {
    documentElement: {
      getAttribute: (k) => (k in attrs ? attrs[k] : null),
      setAttribute: (k, v) => { attrs[k] = String(v); }
    }
  };

  const bridgeChrome = {
    runtime: {
      lastError: undefined,
      sendMessage(msg, cb) { runtimeSent.push(msg); if (cb) cb({ status: 'ok' }); }
    },
    storage: {
      sync: {
        get(_keys, cb) { cb({ ipv6Enabled: o.ipv6Enabled !== false }); }
      },
      onChanged: {
        addListener: (fn) => storageChangedListeners.push(fn)
      }
    }
  };

  const bridgeCtx = { window: sharedWindow, document: doc, chrome: bridgeChrome, Array, Object, String, console };
  vm.runInNewContext(BRIDGE_SRC, bridgeCtx, { filename: 'bridge.js' });

  const mainCtx = { window: sharedWindow, document: doc, Proxy, Reflect, Set, Array, Object, String, console };
  vm.runInNewContext(CONTENT_SRC, mainCtx, { filename: 'content.js' });

  return { sharedWindow, FakeRTC, runtimeSent, attrs, storageChangedListeners };
}

// === Tests ===
test('T01 manifest declares document_start ISOLATED bridge and MAIN content script', () => {
  eq(MANIFEST.manifest_version, 3, 'T01a');
  ok(Array.isArray(MANIFEST.content_scripts) && MANIFEST.content_scripts.length === 2, 'T01b');
  eq(MANIFEST.content_scripts[0].js[0], 'bridge.js', 'T01c');
  eq(MANIFEST.content_scripts[0].world, 'ISOLATED', 'T01d');
  eq(MANIFEST.content_scripts[0].run_at, 'document_start', 'T01e');
  eq(MANIFEST.content_scripts[1].js[0], 'content.js', 'T01f');
  eq(MANIFEST.content_scripts[1].world, 'MAIN', 'T01g');
  eq(MANIFEST.content_scripts[1].run_at, 'document_start', 'T01h');
});

test('T02 rules.json has unique IDs, keeps IP grabbers, and drops over-broad *stun*/*turn* wildcards', () => {
  const ids = RULES.map((r) => r.id);
  eq(ids.length, new Set(ids).size, 'T02a unique rule IDs');
  ok(RULES.some((r) => r.condition.urlFilter === '||grabify.link'), 'T02b grabify present');
  ok(!RULES.some((r) => r.condition.urlFilter === '*stun*' || r.condition.urlFilter === '*turn*'), 'T02c no over-broad wildcards');
  ok(RULES.some((r) => r.condition.urlFilter === '||stun.'), 'T02d anchored stun rule');
  ok(RULES.some((r) => r.condition.urlFilter === '||turn.'), 'T02e anchored turn rule');
});

test('T03 content.js Proxy preserves instanceof, prototype, and static methods on RTCPeerConnection', () => {
  const { sharedWindow, FakeRTC } = loadPageAndBridge();
  const pc = new sharedWindow.RTCPeerConnection({ iceServers: [] });
  ok(pc instanceof FakeRTC, 'T03a instanceof preserved');
  ok(pc instanceof sharedWindow.RTCPeerConnection, 'T03b instanceof Proxy preserved');
  eq(typeof sharedWindow.RTCPeerConnection.generateCertificate, 'function', 'T03c static method preserved');
  eq(sharedWindow.webkitRTCPeerConnection, sharedWindow.RTCPeerConnection, 'T03d webkit alias hooked');
});

test('T04 content.js + bridge.js relay IPv4 and IPv6 ICE candidate leaks to SW without MAIN chrome.runtime', () => {
  const { sharedWindow, runtimeSent } = loadPageAndBridge({ ipv6Enabled: true });
  const pc = new sharedWindow.RTCPeerConnection();
  pc.emitCandidate('candidate:1 1 UDP 2122252543 203.0.113.42 54321 typ host');
  pc.emitCandidate('candidate:2 1 UDP 2122252543 2001:0db8:85a3:0000:0000:8a2e:0370:7334 54322 typ host');
  eq(runtimeSent.length, 2, 'T04a two leak messages forwarded');
  eq(runtimeSent[0].ips[0], '203.0.113.42', 'T04b IPv4 captured');
  eq(runtimeSent[1].ips[0], '2001:0db8:85a3:0000:0000:8a2e:0370:7334', 'T04c IPv6 captured');
});

test('T05 ipv6Enabled=false suppresses IPv6 leaks while still logging IPv4 leaks', () => {
  const { sharedWindow, runtimeSent } = loadPageAndBridge({ ipv6Enabled: false });
  const pc = new sharedWindow.RTCPeerConnection();
  pc.emitCandidate('candidate:1 1 UDP 2122252543 2001:0db8:85a3:0000:0000:8a2e:0370:7334 54322 typ host');
  eq(runtimeSent.length, 0, 'T05a IPv6 suppressed');
  pc.emitCandidate('candidate:2 1 UDP 2122252543 198.51.100.7 54321 typ host');
  eq(runtimeSent.length, 1, 'T05b IPv4 still logged');
  eq(runtimeSent[0].ips[0], '198.51.100.7', 'T05c');
});

test('T06 setLocalDescription SDP IP leaks are captured and original method still runs', async () => {
  const { sharedWindow, runtimeSent } = loadPageAndBridge();
  const pc = new sharedWindow.RTCPeerConnection();
  await pc.setLocalDescription({ type: 'offer', sdp: 'v=0\r\nc=IN IP4 192.0.2.99\r\n' });
  eq(runtimeSent.length, 1, 'T06a SDP leak relayed');
  eq(runtimeSent[0].ips[0], '192.0.2.99', 'T06b');
  eq(pc.lastDesc.type, 'offer', 'T06c original setLocalDescription invoked');
});

test('T07 background.js persists JSON-safe Array IPs across MV3 SW cold restarts (no Set loss)', async () => {
  const sharedStore = {};
  const bg1 = loadBackground(sharedStore);
  await bg1.dispatch({ type: 'logLeak', ips: ['203.0.113.10', '203.0.113.10'] }, { tab: { url: 'https://leak.example/page' } });
  await flush();

  // Simulate MV3 service worker termination and cold restart
  const bg2 = loadBackground(sharedStore);
  await bg2.dispatch({ type: 'logLeak', ips: ['203.0.113.11'] }, { tab: { url: 'https://leak.example/other' } });
  const res = await bg2.dispatch({ action: 'getLogs' });
  ok(res && res.leakLog && res.leakLog['leak.example'], 'T07a domain persisted across SW restart');
  ok(Array.isArray(res.leakLog['leak.example'].ips), 'T07b ips is a real Array, not {}');
  eq(res.leakLog['leak.example'].ips.join(','), '203.0.113.10,203.0.113.11', 'T07c deduplicated merge');
  eq(res.leakLog['leak.example'].count, 2, 'T07d count incremented across restart');
});

test('T08 background.js exportLogs returns valid escaped CSV and clearLogs wipes storage', async () => {
  const sharedStore = {};
  const bg = loadBackground(sharedStore);
  await bg.dispatch({ type: 'logLeak', ips: ['198.51.100.1'] }, { tab: { url: 'https://csv.example/' } });
  const exp = await bg.dispatch({ action: 'exportLogs' });
  ok(exp && typeof exp.csv === 'string' && exp.csv.startsWith('Domain,IPs,Count,First_Seen\n'), 'T08a header');
  ok(exp.csv.includes('"csv.example","198.51.100.1",1,'), 'T08b row');
  const cleared = await bg.dispatch({ action: 'clearLogs' });
  eq(cleared.status, 'cleared', 'T08c');
  const after = await bg.dispatch({ action: 'getLogs' });
  eq(Object.keys(after.leakLog).length, 0, 'T08d storage empty');
});

test('T09 background.js scan handler returns domain leaks or clean status immediately', async () => {
  const sharedStore = {};
  const bg = loadBackground(sharedStore);
  const clean = await bg.dispatch({ action: 'scan', url: 'https://clean.example/' });
  eq(clean.domain, 'clean.example', 'T09a');
  eq(clean.leaks.length, 0, 'T09b');
  await bg.dispatch({ type: 'logLeak', ips: ['203.0.113.55'] }, { tab: { url: 'https://dirty.example/a' } });
  const dirty = await bg.dispatch({ action: 'scan', url: 'https://dirty.example/b' });
  eq(dirty.leaks.join(','), '203.0.113.55', 'T09c');
  eq(dirty.policy, 'disable_non_proxied_udp', 'T09d');
});

test('T10 background.js sets disable_non_proxied_udp on install/startup and guards restricted URLs in injectContentScript', async () => {
  const bg = loadBackground({});
  bg.listeners.onInstalled.forEach((fn) => fn({ reason: 'install' }));
  eq(bg.privacyCalls.length, 1, 'T10a privacy policy set');
  eq(bg.privacyCalls[0].value, 'disable_non_proxied_udp', 'T10b');
  const skipped = await bg.sandbox.injectContentScript(1, 'chrome://extensions');
  eq(skipped, false, 'T10c restricted scheme skipped');
  eq(bg.execCalls.length, 0, 'T10d no executeScript on chrome://');
  const ran = await bg.sandbox.injectContentScript(2, 'https://example.com');
  eq(ran, true, 'T10e https allowed');
  eq(bg.execCalls.length, 1, 'T10f');
});

test('T11 popup.js renders leakLog safely via textContent (no XSS), runs scan, and downloads CSV', async () => {
  const elements = {};
  function makeEl(tag, id) {
    const el = {
      tagName: tag, id, style: { display: 'none' }, children: [],
      _text: '', _innerHTML: '',
      get textContent() { return this._text; },
      set textContent(v) { this._text = String(v); if (v === '') this.children = []; },
      get innerHTML() { return this._innerHTML; },
      set innerHTML(v) { throw new Error('innerHTML forbidden (XSS risk)'); },
      appendChild(c) { this.children.push(c); return c; },
      click() { this.clicked = true; },
      remove() { this.removed = true; }
    };
    if (id) elements[id] = el;
    return el;
  }
  ['scan-btn', 'status', 'ipv6-check', 'export-btn', 'toggle-log', 'log-panel', 'log-list', 'clear-btn'].forEach((id) => makeEl('div', id));
  const body = makeEl('body');
  let domReady = null;
  let downloadedName = null;

  const doc = {
    body,
    addEventListener(ev, fn) { if (ev === 'DOMContentLoaded') domReady = fn; },
    getElementById: (id) => elements[id],
    createElement: (tag) => {
      const el = makeEl(tag);
      if (tag === 'a') {
        const origClick = el.click.bind(el);
        el.click = () => { downloadedName = el.download; origClick(); };
      }
      return el;
    }
  };

  const chrome = {
    runtime: {
      lastError: undefined,
      sendMessage(msg, cb) {
        let resp = {};
        if (msg.action === 'getLogs') resp = { leakLog: { '<img src=x onerror=alert(1)>': { ips: ['203.0.113.9'], count: 1 } } };
        if (msg.action === 'scan') resp = { domain: 'safe.example', leaks: [], count: 0 };
        if (msg.action === 'exportLogs') resp = { csv: 'Domain,IPs,Count,First_Seen\n' };
        if (msg.action === 'clearLogs') resp = { status: 'cleared' };
        if (cb) { cb(resp); return; }
        return Promise.resolve(resp);
      }
    },
    tabs: { query: (_q, cb) => cb([{ url: 'https://safe.example/' }]) },
    storage: { sync: { get: (_k, cb) => cb({ ipv6Enabled: true }), set() {} } }
  };

  const ctx = {
    document: doc,
    chrome,
    Blob: class FakeBlob { constructor(parts) { this.parts = parts; } },
    URL: { createObjectURL: () => 'blob:fake', revokeObjectURL: () => {} },
    setTimeout: (fn) => fn(),
    Array, Object, String, Promise, console
  };
  vm.runInNewContext(POPUP_SRC, ctx, { filename: 'popup.js' });
  domReady();

  // Trigger toggle-log -> loadLogs()
  elements['toggle-log'].onclick();
  await flush();
  eq(elements['log-list'].children.length, 1, 'T11a rendered 1 row');
  ok(elements['log-list'].children[0].textContent.includes('203.0.113.9'), 'T11b textContent populated safely');

  // Trigger scan
  elements['scan-btn'].onclick();
  eq(elements['status'].textContent, 'Clean — WebRTC hardened', 'T11c scan resolved');

  // Trigger export
  elements['export-btn'].onclick();
  eq(downloadedName, '4ndr0ip-leak-logs.csv', 'T11d CSV download triggered');
});

async function main() {
  let pass = 0; let fail = 0;
  for (const t of tests) {
    try { await t.fn(); pass++; }
    catch (e) { fail++; console.log('  [FAIL] ' + t.name + ' :: ' + (e && e.message)); }
  }
  console.log(`\n[test_4ndr0ip] ${pass}/${tests.length} cases passed${fail ? ` — ${fail} FAILED` : ''}`);
  process.exitCode = (fail || tests.length !== 11) ? 1 : 0;
}
main();
