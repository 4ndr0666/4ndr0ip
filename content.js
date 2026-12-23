// content.js — 4ndr0ip MAIN-world WebRTC prototype hook (document_start)
// Paradigm: Hook RTCPeerConnection.prototype methods/accessors instead of
// wrapping the constructor with a Proxy so `new RTCPeerConnection()` keeps the
// calling page at the top of the stack (preventing Chromium from attributing
// native WebGPU/GPU factory warnings to 4ndr0ip) while preserving native
// instanceof, prototype, static methods, and zero-Proxy stealth.
(() => {
  'use strict';
  if (window._4ndr0ipActive) return;
  window._4ndr0ipActive = true;

  const CHANNEL = '__4ndr0ip_leak_v4__';
  const IPV4_REGEX = /(?:(?:25[0-5]|2[0-4]\d|[01]?\d\d?)\.){3}(?:25[0-5]|2[0-4]\d|[01]?\d\d?)/g;
  const IPV6_REGEX = /(?:[0-9a-fA-F]{1,4}:){7}[0-9a-fA-F]{1,4}|fe80:(?::[0-9a-fA-F]{1,4}){0,4}(?:%[0-9a-zA-Z]+)?|fc00:(?::[0-9a-fA-F]{1,4}){0,6}|fd[0-9a-fA-F]{2}:(?::[0-9a-fA-F]{1,4}){0,6}/g;

  const hookedProtos = new WeakSet();
  const attachedPcs = new WeakSet();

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

  function onIceCandidate(e) {
    try {
      if (e && e.candidate && e.candidate.candidate) {
        emitLeak(extractIps(e.candidate.candidate));
      }
    } catch (_) {}
  }

  function observeSdpPromise(res, fallbackPc) {
    try {
      if (res && typeof res.then === 'function') {
        res.then(
          (desc) => {
            try {
              const sdp = (desc && desc.sdp) || (fallbackPc && fallbackPc.localDescription && fallbackPc.localDescription.sdp);
              if (sdp) emitLeak(extractIps(sdp));
            } catch (_) {}
          },
          () => {}
        );
      }
    } catch (_) {}
  }

  function hookPrototype(OrigRTC) {
    if (typeof OrigRTC !== 'function' || !OrigRTC.prototype) return;
    const proto = OrigRTC.prototype;
    if (hookedProtos.has(proto)) return;
    hookedProtos.add(proto);

    const origAddEventListener =
      typeof proto.addEventListener === 'function'
        ? proto.addEventListener
        : (typeof EventTarget !== 'undefined' && EventTarget.prototype && EventTarget.prototype.addEventListener) || null;

    function attachIceListener(pc) {
      if (!pc || (typeof pc !== 'object' && typeof pc !== 'function')) return;
      if (attachedPcs.has(pc)) return;
      attachedPcs.add(pc);
      if (typeof origAddEventListener === 'function') {
        try {
          origAddEventListener.call(pc, 'icecandidate', onIceCandidate);
        } catch (_) {}
      }
    }

    if (typeof proto.addEventListener === 'function') {
      proto.addEventListener = function addEventListener() {
        attachIceListener(this);
        return origAddEventListener.apply(this, arguments);
      };
    }

    if (typeof proto.setLocalDescription === 'function') {
      const origSetLocal = proto.setLocalDescription;
      proto.setLocalDescription = function setLocalDescription(desc) {
        attachIceListener(this);
        try {
          if (desc && desc.sdp) emitLeak(extractIps(desc.sdp));
        } catch (_) {}
        const res = origSetLocal.apply(this, arguments);
        if (!desc || !desc.sdp) observeSdpPromise(res, this);
        return res;
      };
    }

    for (const method of ['createOffer', 'createAnswer']) {
      if (typeof proto[method] === 'function') {
        const origFn = proto[method];
        proto[method] = function () {
          attachIceListener(this);
          const res = origFn.apply(this, arguments);
          observeSdpPromise(res, null);
          return res;
        };
      }
    }

    try {
      const desc = Object.getOwnPropertyDescriptor(proto, 'onicecandidate');
      if (desc && desc.configurable && typeof desc.set === 'function') {
        Object.defineProperty(proto, 'onicecandidate', {
          configurable: true,
          enumerable: desc.enumerable,
          get: desc.get,
          set: function (fn) {
            attachIceListener(this);
            return desc.set.call(this, fn);
          }
        });
      }
    } catch (_) {}
  }

  hookPrototype(window.RTCPeerConnection);
  hookPrototype(window.webkitRTCPeerConnection);
})();