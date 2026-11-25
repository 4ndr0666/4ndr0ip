// content.js — 4ndr0ip MAIN-world WebRTC Proxy hook (document_start)
// Paradigm: Proxy construct trap preserving RTCPeerConnection prototype,
// instanceof, and static methods while relaying leaked IPs through bridge.js.
(() => {
  'use strict';
  if (window._4ndr0ipActive) return;
  window._4ndr0ipActive = true;

  const CHANNEL = '__4ndr0ip_leak_v4__';
  const IPV4_REGEX = /(?:(?:25[0-5]|2[0-4]\d|[01]?\d\d?)\.){3}(?:25[0-5]|2[0-4]\d|[01]?\d\d?)/g;
  const IPV6_REGEX = /(?:[0-9a-fA-F]{1,4}:){7}[0-9a-fA-F]{1,4}|fe80:(?::[0-9a-fA-F]{1,4}){0,4}(?:%[0-9a-zA-Z]+)?|fc00:(?::[0-9a-fA-F]{1,4}){0,6}|fd[0-9a-fA-F]{2}:(?::[0-9a-fA-F]{1,4}){0,6}/g;

  function isIpv6Enabled() {
    try {
      const root = document.documentElement;
      if (!root) return true;
      return root.getAttribute('data-4ndr0ip-ipv6') !== '0';
    } catch (_) {
      return true;
    }
  }

  function extractIps(text) {
    if (typeof text !== 'string' || !text) return [];
    const found = new Set();
    const v4 = text.match(IPV4_REGEX) || [];
    for (let i = 0; i < v4.length; i++) found.add(v4[i]);
    if (isIpv6Enabled()) {
      const v6 = text.match(IPV6_REGEX) || [];
      for (let i = 0; i < v6.length; i++) found.add(v6[i]);
    }
    return Array.from(found);
  }

  function emitLeak(ips) {
    if (!ips || ips.length === 0) return;
    try {
      window.postMessage({ channel: CHANNEL, type: 'logLeak', ips: ips }, '*');
    } catch (_) {}
  }

  function wrapPeerConnection(OrigRTC) {
    if (typeof OrigRTC !== 'function') return OrigRTC;
    const proxy = new Proxy(OrigRTC, {
      construct(target, args, newTarget) {
        const pc = Reflect.construct(target, args, newTarget);
        try {
          if (typeof pc.addEventListener === 'function') {
            pc.addEventListener('icecandidate', (e) => {
              try {
                if (e && e.candidate && e.candidate.candidate) {
                  emitLeak(extractIps(e.candidate.candidate));
                }
              } catch (_) {}
            });
          }
          if (typeof pc.setLocalDescription === 'function') {
            const origSetLocal = pc.setLocalDescription;
            pc.setLocalDescription = function (desc) {
              try {
                if (desc && desc.sdp) emitLeak(extractIps(desc.sdp));
              } catch (_) {}
              return origSetLocal.apply(this, arguments);
            };
          }
        } catch (_) {}
        return pc;
      }
    });
    return proxy;
  }

  const OrigRTC = window.RTCPeerConnection;
  if (typeof OrigRTC === 'function') {
    const proxied = wrapPeerConnection(OrigRTC);
    window.RTCPeerConnection = proxied;
    if (window.webkitRTCPeerConnection === OrigRTC) {
      window.webkitRTCPeerConnection = proxied;
    }
  } else if (typeof window.webkitRTCPeerConnection === 'function') {
    window.webkitRTCPeerConnection = wrapPeerConnection(window.webkitRTCPeerConnection);
  }
})();
