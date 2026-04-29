// 4ndr0ip Background – MV3 Pure v4.0 (Lethal Fix)
// Fixed all reported issues + passive protection + clean export

const IP_REGEX = /(?:(?:25[0-5]|2[0-4]\d|[01]?\d\d?)\.){3}(?:25[0-5]|2[0-4]\d|[01]?\d\d?)|(?:[0-9a-fA-F]{1,4}:){7}[0-9a-fA-F]{1,4}|fe80:(?::[0-9a-fA-F]{1,4}){0,4}%[0-9a-zA-Z]+|fc00:(?::[0-9a-fA-F]{1,4}){0,6}/g;

let leakLog = {};

// Unified message handler
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg.type === 'logLeak') {
    const domain = sender.tab?.url ? new URL(sender.tab.url).hostname : 'unknown';
    
    if (!leakLog[domain]) {
      leakLog[domain] = { ips: new Set(), count: 0, ts: Date.now() };
    }
    (msg.ips || []).forEach(ip => leakLog[domain].ips.add(ip));
    leakLog[domain].count++;

    chrome.storage.local.set({ leakLog });
    return;
  }

  if (msg.action === 'getLogs') {
    chrome.storage.local.get(['leakLog'], (result) => {
      sendResponse({ leakLog: result.leakLog || {} });
    });
    return true;
  }

  if (msg.action === 'clearLogs') {
    leakLog = {};
    chrome.storage.local.clear();
    sendResponse({ status: 'cleared' });
    return true;
  }

  if (msg.action === 'exportLogs') {
    chrome.storage.local.get(['leakLog'], (result) => {
      const data = result.leakLog || {};
      let csv = "Domain,IPs,Count,First_Seen\n";
      
      Object.entries(data).forEach(([domain, entry]) => {
        const ips = Array.from(entry.ips || []).join('; ');
        csv += `"${domain}","${ips}",${entry.count || 0},"${new Date(entry.ts).toISOString()}"\n`;
      });

      sendResponse({ csv: csv });
    });
    return true;
  }

  return false;
});

// Passive + manual injection
function injectContentScript(tabId) {
  if (!tabId) return;
  chrome.scripting.executeScript({
    target: { tabId: tabId },
    files: ['content.js'],
    world: "MAIN"
  });
}

chrome.action.onClicked.addListener((tab) => {
  if (tab?.id) injectContentScript(tab.id);
});

chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
  if (changeInfo.status === "complete") {
    injectContentScript(tabId);
  }
});

// WebRTC Hardening
function disableWebRTC() {
  chrome.privacy.network.webRTCIPHandlingPolicy.set({
    value: 'disable_non_proxied_udp'
  }, () => {
    console.log('[4ndr0ip] WebRTC protection: disable_non_proxied_udp activated');
  });
}

chrome.runtime.onStartup.addListener(disableWebRTC);
chrome.runtime.onInstalled.addListener((details) => {
  disableWebRTC();
  console.log('4ndr0ip v4.0 — Lethal Edition initialized');
});
