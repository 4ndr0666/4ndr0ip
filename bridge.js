// bridge.js — 4ndr0ip ISOLATED-world IPC bridge (document_start)
// Relays verified WebRTC IP-leak telemetry from MAIN-world content.js to the
// MV3 service worker and mirrors the ipv6Enabled setting into the DOM.
(() => {
  'use strict';
  if (window._4ndr0ipBridgeActive) return;
  window._4ndr0ipBridgeActive = true;

  const CHANNEL = '__4ndr0ip_leak_v4__';

  function publishIpv6Setting(enabled) {
    try {
      const root = document.documentElement;
      if (root) root.setAttribute('data-4ndr0ip-ipv6', enabled === false ? '0' : '1');
    } catch (_) {}
  }

  try {
    if (chrome && chrome.storage && chrome.storage.sync) {
      chrome.storage.sync.get(['ipv6Enabled'], (res) => {
        if (chrome.runtime && chrome.runtime.lastError) return;
        publishIpv6Setting(res ? res.ipv6Enabled !== false : true);
      });
      if (chrome.storage.onChanged) {
        chrome.storage.onChanged.addListener((changes, area) => {
          if (area === 'sync' && changes && changes.ipv6Enabled) {
            publishIpv6Setting(changes.ipv6Enabled.newValue !== false);
          }
        });
      }
    }
  } catch (_) {}

  window.addEventListener('message', (event) => {
    try {
      if (event.source !== window) return;
      const data = event.data;
      if (!data || typeof data !== 'object' || data.channel !== CHANNEL || data.type !== 'logLeak') return;
      if (!Array.isArray(data.ips)) return;
      const cleanIps = data.ips
        .filter((ip) => typeof ip === 'string' && ip.length > 0 && ip.length <= 64)
        .slice(0, 32);
      if (cleanIps.length === 0) return;
      if (chrome && chrome.runtime && typeof chrome.runtime.sendMessage === 'function') {
        chrome.runtime.sendMessage({ type: 'logLeak', ips: cleanIps }, () => {
          void (chrome.runtime && chrome.runtime.lastError);
        });
      }
    } catch (_) {}
  });
})();
