// 4ndr0ip Popup v4.0.0
'use strict';

document.addEventListener('DOMContentLoaded', () => {
  const scanBtn = document.getElementById('scan-btn');
  const statusDiv = document.getElementById('status');
  const ipv6Check = document.getElementById('ipv6-check');
  const exportBtn = document.getElementById('export-btn');
  const logBtn = document.getElementById('toggle-log');
  const logPanel = document.getElementById('log-panel');
  const logList = document.getElementById('log-list');
  const clearBtn = document.getElementById('clear-btn');

  function renderMessageItem(text) {
    logList.textContent = '';
    const li = document.createElement('li');
    li.textContent = text;
    logList.appendChild(li);
  }

  function renderLogs(leakLog) {
    logList.textContent = '';
    const entries = leakLog && typeof leakLog === 'object' ? Object.entries(leakLog) : [];
    if (entries.length === 0) {
      renderMessageItem('No leaks logged');
      return;
    }
    for (const [domain, data] of entries) {
      const li = document.createElement('li');
      const ips = data && Array.isArray(data.ips) ? data.ips.join(', ') : '';
      const count = data && data.count ? data.count : 0;
      li.textContent = `${domain}: ${ips} (${count}x)`;
      logList.appendChild(li);
    }
  }

  async function loadLogs() {
    try {
      const response = await chrome.runtime.sendMessage({ action: 'getLogs' });
      renderLogs(response && response.leakLog ? response.leakLog : {});
    } catch (_) {
      renderMessageItem('No leaks logged');
    }
  }

  // Scan trigger
  scanBtn.onclick = () => {
    statusDiv.textContent = 'Scanning...';
    statusDiv.className = 'status';
    chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
      const activeUrl = tabs && tabs[0] && tabs[0].url ? tabs[0].url : '';
      chrome.runtime.sendMessage({ action: 'scan', url: activeUrl }, (res) => {
        if (chrome.runtime && chrome.runtime.lastError) {
          statusDiv.textContent = 'Scan unavailable';
          statusDiv.className = 'status disabled';
          return;
        }
        const leaks = res && Array.isArray(res.leaks) ? res.leaks : [];
        if (leaks.length > 0) {
          statusDiv.textContent = `Found ${leaks.length} leaked IP(s) on ${res.domain}`;
          statusDiv.className = 'status disabled';
        } else {
          statusDiv.textContent = 'Clean — WebRTC hardened';
          statusDiv.className = 'status enabled';
        }
      });
    });
  };

  // IPv6 toggle (synced to bridge.js -> content.js)
  ipv6Check.onchange = () => {
    chrome.storage.sync.set({ ipv6Enabled: ipv6Check.checked });
  };

  // Export logs as CSV download
  exportBtn.onclick = () => {
    chrome.runtime.sendMessage({ action: 'exportLogs' }, (res) => {
      if ((chrome.runtime && chrome.runtime.lastError) || !res || typeof res.csv !== 'string') return;
      const blob = new Blob([res.csv], { type: 'text/csv;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = '4ndr0ip-leak-logs.csv';
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    });
  };

  // Clear logs
  clearBtn.onclick = () => {
    chrome.runtime.sendMessage({ action: 'clearLogs' }, () => {
      void (chrome.runtime && chrome.runtime.lastError);
      renderMessageItem('Logs cleared');
    });
  };

  // Toggle logs
  logBtn.onclick = () => {
    const hidden = logPanel.style.display === '' || logPanel.style.display === 'none';
    logPanel.style.display = hidden ? 'block' : 'none';
    if (hidden) loadLogs();
  };

  // Init
  chrome.storage.sync.get(['ipv6Enabled'], (result) => {
    if (chrome.runtime && chrome.runtime.lastError) return;
    ipv6Check.checked = !result || result.ipv6Enabled !== false;
  });
});
