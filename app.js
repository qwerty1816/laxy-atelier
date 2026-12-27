(() => {
  "use strict";
  const HEADER_LIMIT = 8192;
  const CHECK_INTERVAL = 5 * 60 * 1000;
  const REQUEST_TIMEOUT = 12000;
  const RAW_ORIGIN = "https://raw.githubusercontent.com";

  // Only parse metadata text between the two userscript header delimiters.
  function parseVersion(source) {
    const header = /^\uFEFF?[ \t]*\/\/[ \t]*==UserScript==[ \t]*\r?\n([\s\S]*?)^\s*\/\/[ \t]*==\/UserScript==[ \t]*(?:\r?\n|$)/m.exec(source.slice(0, HEADER_LIMIT));
    if (!header) return null;
    const matches = [...header[1].matchAll(/^[ \t]*\/\/[ \t]*@version[ \t]+([^\r\n]+?)[ \t]*\r?$/gm)];
    if (matches.length !== 1) return null;
    const version = matches[0][1];
    return /^\d+(?:\.\d+){0,5}(?:[-+][0-9A-Za-z.-]{1,48})?$/.test(version) && version.length <= 64 ? version : null;
  }

  async function readVersion(response) {
    if (!response.ok) throw new Error("Version HTTP " + response.status);
    if (!response.body || typeof response.body.getReader !== "function") {
      // Fallback for browsers without streamed fetch.
      return parseVersion(await response.text());
    }
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let source = "", bytes = 0;
    try {
      while (bytes < HEADER_LIMIT) {
        const { value, done } = await reader.read();
        if (done) {
          source += decoder.decode();
          break;
        }
        const chunk = value.subarray(0, HEADER_LIMIT - bytes);
        bytes += chunk.byteLength;
        source += decoder.decode(chunk, { stream: true });
        // A split CRLF or partially received closing line is safe: wait for another chunk.
        if (/^[ \t]*\/\/[ \t]*==\/UserScript==[ \t]*\r?\n/m.test(source)) break;
      }
      return parseVersion(source);
    } finally {
      // Large scripts do not need to be downloaded beyond their metadata.
      try { void reader.cancel().catch(() => {}); } catch (_) {}
      try { reader.releaseLock(); } catch (_) {}
    }
  }

  function validateSource(rawURL) {
    const url = new URL(rawURL);
    if (url.origin !== RAW_ORIGIN || url.username || url.password || url.search || url.hash ||
      !/^\/qwerty1816\/[A-Za-z0-9_.-]+\/main\/[A-Za-z0-9_.-]+\.user\.js$/.test(url.pathname)) {
      throw new Error("Invalid script source");
    }
    return url;
  }

  async function fetchVersion(rawURL, fetcher = fetch, timeout = REQUEST_TIMEOUT) {
    const url = validateSource(rawURL);
    // Bust the CDN cache on each scheduled check without credentials.
    url.searchParams.set("atelier_version", String(Math.floor(Date.now() / 1000)));
    const controller = new AbortController();
    let timer;
    const deadline = new Promise((_, reject) => {
      timer = setTimeout(() => {
        controller.abort();
        reject(new Error("Version request timed out"));
      }, timeout);
    });
    try {
      const result = (async () => {
        const response = await fetcher(url.href, {
          method: "GET", mode: "cors", credentials: "omit", cache: "no-store",
          referrerPolicy: "no-referrer", signal: controller.signal
        });
        const version = await readVersion(response);
        if (!version) throw new Error("Invalid userscript metadata");
        return version;
      })();
      return await Promise.race([result, deadline]);
    } finally { clearTimeout(timer); }
  }

  function setTab(card, selected, moveFocus = false) {
    const tabs = [...card.querySelectorAll('[role="tab"]')];
    for (const tab of tabs) {
      const active = tab === selected;
      tab.setAttribute("aria-selected", String(active));
      tab.tabIndex = active ? 0 : -1;
      const panel = card.querySelector("#" + tab.getAttribute("aria-controls"));
      if (panel) panel.hidden = !active;
    }
    if (moveFocus) selected.focus();
  }

  function setupAccordion(cards) {
    for (const card of cards) {
      const tabs = [...card.querySelectorAll('[role="tab"]')];
      card.addEventListener("toggle", () => {
        if (card.open) {
          for (const other of cards) if (other !== card && other.open) other.open = false;
          setTab(card, tabs[0]);
        }
      });
      for (const tab of tabs) {
        tab.addEventListener("click", () => setTab(card, tab));
        tab.addEventListener("keydown", event => {
          const current = tabs.indexOf(tab);
          let next;
          if (event.key === "ArrowRight") next = (current + 1) % tabs.length;
          else if (event.key === "ArrowLeft") next = (current - 1 + tabs.length) % tabs.length;
          else if (event.key === "Home") next = 0;
          else if (event.key === "End") next = tabs.length - 1;
          else return;
          event.preventDefault();
          setTab(card, tabs[next], true);
        });
      }
    }
  }

  function createVersionUpdater(cards, { fetcher = fetch, now = Date.now, interval = CHECK_INTERVAL, timeout = REQUEST_TIMEOUT } = {}) {
    let lastStart = -Infinity, inflight = null;
    const refresh = () => {
      if (inflight) return inflight;
      const current = now();
      if (current >= lastStart && current - lastStart < interval) return Promise.resolve(false);
      lastStart = current;
      inflight = Promise.allSettled(cards.map(async card => {
        const target = card.querySelector(".version");
        const source = card.querySelector('a[href^="' + RAW_ORIGIN + '/"]');
        if (!target || !source) return;
        const launcher = card.dataset.project === "records";
        target.dataset.status = "loading";
        target.textContent = "버전 확인 중";
        try {
          const version = await fetchVersion(source.href, fetcher, timeout);
          target.textContent = (launcher ? "런처 v" : "v") + version;
          target.dataset.status = "ok";
        } catch (_) {
          target.textContent = "버전 확인 불가";
          target.dataset.status = "error";
        }
      })).finally(() => { inflight = null; });
      return inflight;
    };
    return refresh;
  }

  function init() {
    const cards = [...document.querySelectorAll(".project")];
    setupAccordion(cards);
    const refresh = createVersionUpdater(cards);
    function refreshIfVisible() { if (!document.hidden) void refresh(); }
    refreshIfVisible();
    window.addEventListener("focus", refreshIfVisible);
    window.addEventListener("pageshow", refreshIfVisible);
    window.addEventListener("online", refreshIfVisible);
    document.addEventListener("visibilitychange", refreshIfVisible);
    window.setInterval(refreshIfVisible, CHECK_INTERVAL);
  }
  if (typeof module !== "undefined" && module.exports) {
    module.exports = { parseVersion, readVersion, validateSource, fetchVersion, createVersionUpdater, setupAccordion };
  }
  if (typeof document !== "undefined") init();
})();
