// 4ndr0ip Background — MV3 Pure v4.0.0
// JSON-safe Array-backed chrome.storage.local persistence, serialized write
// queue (immune to MV3 SW cold-start wipes), WebRTC privacy hardening, and
// complete popup message handlers (logLeak, getLogs, clearLogs, exportLogs, scan).
'use strict';

const STORAGE_KEY = 'leakLog';
const MAX_DOMAINS = 500;
const MAX_IPS_PER_DOMAIN = 64;

let writeQueue = Promise.resolve();

function extractHostname(url) {
  if (typeof url !== 'string' || !url) return 'unknown';
  try {
    const parsed = new URL(url);
    return parsed.hostname || 'unknown';
  } catch (_) {
    return 'unknown';
  }
}

function csvEscape(value) {
  const str = String(value == null ? '' : value);
  return '"' + str.replace(/"/g, '""') + '"';
}

function normalizeEntry(entry) {
  const rawIps = entry && Array.isArray(entry.ips) ? entry.ips : [];
  const ips = Array.from(new Set(rawIps.filter((ip) => typeof ip === 'string' && ip.length > 0))).slice(0, MAX_IPS_PER_DOMAIN);
  return {
    ips: ips,
    count: Number(entry && entry.count) || 0,
    ts: Number(entry && entry.ts) || Date.now(),
    lastSeen: Number(entry && entry.lastSeen) || Number(entry && entry.ts) || Date.now()
  };
}

function getStoredLeakLog() {
  return new Promise((resolve) => {
    chrome.storage.local.get([STORAGE_KEY], (result) => {
      if (chrome.runtime && chrome.runtime.lastError) {
        resolve({});
        return;
      }
      const raw = (result && result[STORAGE_KEY] && typeof result[STORAGE_KEY] === 'object') ? result[STORAGE_KEY] : {};
      const clean = {};
      for (const [domain, entry] of Object.entries(raw)) {
        clean[domain] = normalizeEntry(entry);
      }
      resolve(clean);
    });
  });
}

function saveStoredLeakLog(logObj) {
  return new Promise((resolve) => {
    chrome.storage.local.set({ [STORAGE_KEY]: logObj }, () => {
      void (chrome.runtime && chrome.runtime.lastError);
      resolve();
    });
  });
}

function enqueueWrite(taskFn) {
  writeQueue = writeQueue.then(taskFn, taskFn);
  return writeQueue;
}

function recordLeak(domain, incomingIps) {
  const cleanIps = Array.isArray(incomingIps)
    ? incomingIps.filter((ip) => typeof ip === 'string' && ip.length > 0 && ip.length <= 64)
    : [];
  if (cleanIps.length === 0) return Promise.resolve();

  return enqueueWrite(async () => {
    const log = await getStoredLeakLog();
    const now = Date.now();
    const existing = log[domain] ? normalizeEntry(log[domain]) : { ips: [], count: 0, ts: now, lastSeen: now };
    const merged = new Set(existing.ips);
    for (const ip of cleanIps) {
      if (merged.size < MAX_IPS_PER_DOMAIN) merged.add(ip);
    }
    existing.ips = Array.from(merged);
    existing.count += 1;
    existing.lastSeen = now;
    log[domain] = existing;

    const keys = Object.keys(log);
    if (keys.length > MAX_DOMAINS) {
      keys.sort((a, b) => (log[a].lastSeen || 0) - (log[b].lastSeen || 0));
      for (let i = 0; i < keys.length - MAX_DOMAINS; i++) {
        delete log[keys[i]];
      }
    }
    await saveStoredLeakLog(log);
  });
}

// Unified message handler
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || typeof msg !== 'object') return false;

  if (msg.type === 'logLeak') {
    const domain = extractHostname(sender && sender.tab ? sender.tab.url : '');
    recordLeak(domain, msg.ips).then(() => {
      try { sendResponse({ status: 'logged', domain }); } catch (_) {}
    });
    return true;
  }

  if (msg.action === 'getLogs') {
    writeQueue.then(() => getStoredLeakLog()).then((leakLog) => {
      sendResponse({ leakLog });
    });
    return true;
  }

  if (msg.action === 'clearLogs') {
    enqueueWrite(() => new Promise((resolve) => {
      chrome.storage.local.remove([STORAGE_KEY], () => {
        void (chrome.runtime && chrome.runtime.lastError);
        resolve();
      });
    })).then(() => {
      sendResponse({ status: 'cleared' });
    });
    return true;
  }

  if (msg.action === 'exportLogs') {
    writeQueue.then(() => getStoredLeakLog()).then((data) => {
      let csv = 'Domain,IPs,Count,First_Seen\n';
      for (const [domain, entry] of Object.entries(data)) {
        const ips = Array.isArray(entry.ips) ? entry.ips.join('; ') : '';
        const iso = new Date(entry.ts || 0).toISOString();
        csv += [csvEscape(domain), csvEscape(ips), entry.count || 0, csvEscape(iso)].join(',') + '\n';
      }
      sendResponse({ csv });
    });
    return true;
  }

  if (msg.action === 'scan') {
    const domain = extractHostname(msg.url);
    writeQueue.then(() => getStoredLeakLog()).then((data) => {
      const entry = data[domain];
      const leaks = entry && Array.isArray(entry.ips) ? entry.ips : [];
      sendResponse({
        domain,
        leaks,
        count: entry ? entry.count : 0,
        policy: 'disable_non_proxied_udp'
      });
    });
    return true;
  }

  return false;
});

// Guarded programmatic injection helper (restricted schemes skipped safely)
function injectContentScript(tabId, url) {
  if (!tabId) return Promise.resolve(false);
  if (typeof url === 'string' && !/^https?:/i.test(url)) return Promise.resolve(false);
  if (!chrome.scripting || typeof chrome.scripting.executeScript !== 'function') return Promise.resolve(false);
  return chrome.scripting.executeScript({
    target: { tabId: tabId },
    files: ['content.js'],
    world: 'MAIN'
  }).then(() => true).catch(() => false);
}

// WebRTC Hardening
function disableWebRTC() {
  if (!chrome.privacy || !chrome.privacy.network || !chrome.privacy.network.webRTCIPHandlingPolicy) return;
  chrome.privacy.network.webRTCIPHandlingPolicy.set({
    value: 'disable_non_proxied_udp'
  }, () => {
    void (chrome.runtime && chrome.runtime.lastError);
  });
}

chrome.runtime.onStartup.addListener(disableWebRTC);
chrome.runtime.onInstalled.addListener(() => {
  disableWebRTC();
});
