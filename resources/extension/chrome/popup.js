(function() {
  "use strict";
  const api = globalThis.browser ?? chrome;
  const BRIDGE_PORTS = [19288, 19289, 19290];
  const BRIDGE_API = 1;
  const BRIDGE_DEADLINE_MS = 8e3;
  let found = null;
  async function ask(port) {
    try {
      const response = await fetch(`http://127.0.0.1:${port}/ping`, {
        signal: AbortSignal.timeout(1500)
      });
      const ping = await response.json();
      if (!response.ok || ping.app !== "plexo") return "closed";
      return ping.api === BRIDGE_API ? "ok" : "update";
    } catch {
      return "closed";
    }
  }
  async function reach() {
    const answers = await Promise.all(BRIDGE_PORTS.map(ask));
    const at = answers.indexOf("ok");
    found = at >= 0 ? BRIDGE_PORTS[at] : null;
    return at >= 0 ? "ok" : answers.includes("update") ? "update" : "closed";
  }
  async function send(request) {
    if (await reach() !== "ok" || found === null) return "closed";
    const port = found;
    try {
      const response = await fetch(`http://127.0.0.1:${port}/add`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(request),
        // Past Plexo's own deadline: Plexo answers nothing once this has given up.
        signal: AbortSignal.timeout(BRIDGE_DEADLINE_MS + 2e3)
      });
      if (!response.ok) return "kept";
      const { token } = await response.json();
      return { port, token };
    } catch (error) {
      return error instanceof DOMException && error.name === "TimeoutError" ? "kept" : "closed";
    }
  }
  async function confirm({ port, token }) {
    try {
      const response = await fetch(`http://127.0.0.1:${port}/confirm`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token }),
        signal: AbortSignal.timeout(3e3)
      });
      return response.ok;
    } catch {
      return false;
    }
  }
  function storeOf(source) {
    return source.cookieStoreId ?? (source.incognito ? "1" : void 0);
  }
  function hostOf$1(url) {
    try {
      return url ? [new URL(url).hostname] : [];
    } catch {
      return [];
    }
  }
  async function browserContext(urls, storeId, referer) {
    const cookies = /* @__PURE__ */ new Map();
    const hosts = [...urls, referer].flatMap(hostOf$1);
    for (const url of new Set(urls)) {
      if (!url || !/^https?:/i.test(url)) continue;
      const found2 = await api.cookies.getAll({ url, storeId }).catch(async () => {
        const all = await api.cookies.getAll({
          url,
          storeId,
          firstPartyDomain: null
        });
        return all.filter(({ firstPartyDomain: site }) => {
          return !site || hosts.some((host) => host === site || host.endsWith(`.${site}`));
        });
      }).catch(() => []);
      for (const { name, value, domain, hostOnly, path, secure } of found2) {
        cookies.set(`${domain}
${path}
${name}`, { name, value, domain, hostOnly, path, secure });
      }
    }
    return {
      cookies: [...cookies.values()],
      ...referer && /^https?:/i.test(referer) && { referer },
      userAgent: navigator.userAgent,
      name: browserName()
    };
  }
  function browserName() {
    const agent = navigator.userAgent;
    if (/Firefox\//.test(agent)) return "Firefox";
    if (/Edg\//.test(agent)) return "Edge";
    if (/OPR\//.test(agent)) return "Opera";
    if (/Vivaldi\//.test(agent)) return "Vivaldi";
    if ("brave" in navigator) return "Brave";
    return "Chrome";
  }
  function collectLinksInPage() {
    const results = [];
    const seen = /* @__PURE__ */ new Set();
    const add = (rawUrl, label, kind, tag) => {
      if (!rawUrl) return;
      const trimmed = rawUrl.trim();
      if (!trimmed || trimmed.startsWith("javascript:") || trimmed.startsWith("data:") || trimmed.startsWith("blob:")) {
        return;
      }
      let resolved = trimmed;
      if (!/^magnet:/i.test(trimmed)) {
        try {
          resolved = new URL(trimmed, location.href).toString();
        } catch {
          return;
        }
        if (!/^https?:/i.test(resolved)) return;
      }
      if (seen.has(resolved)) return;
      seen.add(resolved);
      const cleanLabel = (label || resolved).replace(/\s+/g, " ").trim().slice(0, 90);
      results.push({ url: resolved, label: cleanLabel, kind, tag });
    };
    const MEDIA_HOSTS = [
      "youtube.com",
      "youtu.be",
      "facebook.com",
      "fb.watch",
      "tiktok.com",
      "instagram.com",
      "open.spotify.com",
      "x.com",
      "twitter.com",
      "vimeo.com",
      "twitch.tv",
      "soundcloud.com",
      "bilibili.com",
      "pinterest.com",
      "reddit.com"
    ];
    const host = location.hostname.toLowerCase();
    if (MEDIA_HOSTS.some((d) => host === d || host.endsWith("." + d))) {
      add(location.href, document.title || location.href, "media", "PAGE");
    }
    document.querySelectorAll('meta[property="og:video"], meta[property="og:video:url"], meta[property="og:video:secure_url"], meta[property="og:audio"]').forEach((meta) => {
      const content = meta.getAttribute("content");
      if (content && /^https?:/i.test(content)) {
        add(content, document.title || "Page Media", "media", "META");
      }
    });
    document.querySelectorAll("video, audio, video source, audio source").forEach((el) => {
      const mediaEl = el;
      const src = "currentSrc" in mediaEl && mediaEl.currentSrc || mediaEl.getAttribute("src");
      if (src) {
        const extMatch = /\.([a-z0-9]{2,5})(?:[?#]|$)/i.exec(src);
        add(src, document.title || src.split("/").pop() || "Embedded Media", "media", (extMatch?.[1] || "MEDIA").toUpperCase());
      }
    });
    const FILE_EXT = /\.(zip|rar|7z|tar|gz|xz|exe|msi|iso|dmg|deb|rpm|apk|pdf|mp4|mkv|webm|mov|avi|mp3|m4a|flac|wav|ogg|m3u8|mpd|metalink|meta4)(?:[?#]|$)/i;
    const TORRENT_EXT = /\.(torrent|nzb)(?:[?#]|$)/i;
    document.querySelectorAll("a[href]").forEach((a) => {
      const href = a.getAttribute("href");
      if (!href) return;
      if (/^magnet:/i.test(href)) {
        const dnMatch = /[?&]dn=([^&]+)/i.exec(href);
        const dn = dnMatch ? decodeURIComponent(dnMatch[1].replace(/\+/g, " ")) : "Magnet Link";
        add(href, a.textContent?.trim() || dn, "torrent", "MAGNET");
        return;
      }
      let parsedHref;
      try {
        parsedHref = new URL(href, location.href);
      } catch {
        return;
      }
      const pathname = parsedHref.pathname;
      const linkHost = parsedHref.hostname.toLowerCase();
      if (TORRENT_EXT.test(pathname)) {
        const ext = TORRENT_EXT.exec(pathname)?.[1]?.toUpperCase() || "TORRENT";
        const fallback = pathname.split("/").pop() || "Torrent File";
        add(href, a.textContent?.trim() || fallback, "torrent", ext);
        return;
      }
      if (FILE_EXT.test(pathname) || a.hasAttribute("download")) {
        const ext = FILE_EXT.exec(pathname)?.[1]?.toUpperCase() || "FILE";
        const fallback = pathname.split("/").pop() || "Download";
        const isMediaExt = /^(MP4|MKV|WEBM|MOV|AVI|MP3|M4A|FLAC|WAV|OGG|M3U8|MPD)$/i.test(ext);
        add(href, a.textContent?.trim() || fallback, isMediaExt ? "media" : "file", ext);
        return;
      }
      if (linkHost === "youtu.be" && pathname.length > 1 || (linkHost === "youtube.com" || linkHost.endsWith(".youtube.com")) && /^\/(?:watch|shorts|playlist)/i.test(pathname) || (linkHost === "tiktok.com" || linkHost.endsWith(".tiktok.com")) && /\/video\//i.test(pathname) || (linkHost === "instagram.com" || linkHost.endsWith(".instagram.com")) && /^\/(?:p|reel|reels|tv)\//i.test(pathname) || linkHost === "open.spotify.com" && /^\/(?:track|album|playlist|episode)\//i.test(pathname) || (linkHost === "facebook.com" || linkHost.endsWith(".facebook.com") || linkHost === "fb.watch") && /\/(?:watch|reel|videos)\b/i.test(pathname)) {
        const platform = linkHost.replace(/^www\./, "").split(".")[0].toUpperCase();
        add(href, a.textContent?.trim() || parsedHref.toString(), "media", platform);
      }
    });
    return results.slice(0, 80);
  }
  async function scrapeTabLinks(tabId) {
    const scripting = globalThis.chrome?.scripting;
    if (!scripting?.executeScript) return [];
    try {
      const injected = await scripting.executeScript({
        target: { tabId },
        func: collectLinksInPage
      });
      const first = injected?.[0]?.result;
      return Array.isArray(first) ? first : [];
    } catch {
      return [];
    }
  }
  const DEFAULTS = {
    capture: true,
    sites: [],
    skipSmall: false,
    minMegabytes: 1
  };
  async function loadSettings() {
    return { ...DEFAULTS, ...await api.storage.local.get(DEFAULTS) };
  }
  function saveSettings(patch) {
    return api.storage.local.set(patch);
  }
  function excluded(sites, urls) {
    return urls.some((url) => {
      if (!url) return false;
      let host;
      try {
        host = new URL(url).hostname;
      } catch {
        return false;
      }
      return sites.some((site) => host === site || host.endsWith(`.${site}`));
    });
  }
  const element = (id) => document.getElementById(id);
  const ALL_SITES = { origins: ["<all_urls>"] };
  let currentTab = null;
  let scrapedLinks = [];
  let activeFilter = "all";
  const sentUrls = /* @__PURE__ */ new Set();
  async function activeTab() {
    const [tab] = await api.tabs.query({ active: true, currentWindow: true });
    return tab ?? null;
  }
  function hostOf(tab) {
    return tab?.url && /^https?:/i.test(tab.url) ? new URL(tab.url).hostname : null;
  }
  async function sendScrapedItem(link) {
    const pageUrl = currentTab?.url;
    const storeId = currentTab ? storeOf(currentTab) : void 0;
    const request = /^magnet:/i.test(link.url) ? { url: link.url } : {
      url: link.url,
      browser: await browserContext([link.url], storeId, pageUrl),
      pageUrl
    };
    const handoff = await send(request);
    if (typeof handoff === "string") return false;
    const ok = await confirm(handoff);
    if (ok) sentUrls.add(link.url);
    return ok;
  }
  function renderScrapedList() {
    const filtered = activeFilter === "all" ? scrapedLinks : scrapedLinks.filter((item) => item.kind === activeFilter);
    element("scrape-count").textContent = String(scrapedLinks.length);
    const sendAllBtn = element("send-all");
    sendAllBtn.hidden = filtered.length < 2;
    const container = element("scraped-list");
    container.replaceChildren();
    if (filtered.length === 0) {
      const empty = document.createElement("div");
      empty.className = "empty-scrape";
      empty.textContent = scrapedLinks.length === 0 ? "No downloadable links found on this page." : `No ${activeFilter} links found on this page.`;
      container.appendChild(empty);
      return;
    }
    for (const item of filtered) {
      const row = document.createElement("div");
      row.className = "scraped-item";
      const tag = document.createElement("span");
      tag.className = "scraped-tag";
      tag.textContent = item.tag;
      const info = document.createElement("div");
      info.className = "scraped-info";
      const title = document.createElement("div");
      title.className = "scraped-title";
      title.textContent = item.label;
      title.title = item.label;
      const urlEl = document.createElement("div");
      urlEl.className = "scraped-url";
      urlEl.textContent = item.url;
      urlEl.title = item.url;
      info.append(title, urlEl);
      const btn = document.createElement("button");
      btn.type = "button";
      const alreadySent = sentUrls.has(item.url);
      btn.className = alreadySent ? "mini-btn" : "mini-btn primary";
      btn.textContent = alreadySent ? "Sent ✓" : "Send";
      btn.disabled = alreadySent;
      btn.addEventListener("click", () => {
        btn.disabled = true;
        btn.textContent = "…";
        void sendScrapedItem(item).then((ok) => {
          btn.textContent = ok ? "Sent ✓" : "Retry";
          btn.disabled = ok;
          if (ok) btn.className = "mini-btn";
        });
      });
      row.append(tag, info, btn);
      container.appendChild(row);
    }
  }
  async function runScrape() {
    currentTab = await activeTab();
    if (currentTab?.id !== void 0 && currentTab.url && /^https?:/i.test(currentTab.url)) {
      scrapedLinks = await scrapeTabLinks(currentTab.id);
    } else {
      scrapedLinks = [];
    }
    renderScrapedList();
  }
  async function render() {
    currentTab = await activeTab();
    const host = hostOf(currentTab);
    const [settings, reached, access] = await Promise.all([
      loadSettings(),
      reach(),
      api.permissions.contains(ALL_SITES)
    ]);
    const [tone, text] = reached === "closed" ? ["", "VeloxGet not open"] : reached === "update" ? ["warn", "Update VeloxGet"] : settings.capture ? ["ok", "Connected"] : ["", "Capture off"];
    element("status-dot").className = `dot ${tone}`;
    element("status-text").textContent = text;
    element("access").hidden = access;
    element("closed").hidden = reached !== "closed";
    element("capture").checked = settings.capture;
    element("capture-hint").textContent = settings.capture ? "Downloads open in VeloxGet instead of the browser." : "Downloads stay in the browser.";
    element("site-row").hidden = host === null;
    if (host) {
      const on = !excluded(settings.sites, [`https://${host}/`]);
      const site = element("site");
      site.checked = on && settings.capture;
      site.disabled = !settings.capture;
      element("site-host").textContent = host;
      element("site-hint").textContent = !settings.capture ? "Capture is off everywhere." : on ? "Downloads from this site go to VeloxGet." : "Downloads from this site stay in the browser.";
    }
  }
  document.querySelectorAll(".tab[data-filter]").forEach((tabBtn) => {
    tabBtn.addEventListener("click", () => {
      activeFilter = tabBtn.dataset.filter || "all";
      document.querySelectorAll(".tab").forEach((b) => b.classList.remove("active"));
      tabBtn.classList.add("active");
      renderScrapedList();
    });
  });
  element("rescan").addEventListener("click", () => {
    element("scraped-list").innerHTML = '<div class="empty-scrape">Scanning active tab…</div>';
    void runScrape();
  });
  element("send-all").addEventListener("click", async () => {
    const filtered = activeFilter === "all" ? scrapedLinks : scrapedLinks.filter((item) => item.kind === activeFilter);
    const btn = element("send-all");
    btn.disabled = true;
    for (const item of filtered) {
      if (!sentUrls.has(item.url)) {
        await sendScrapedItem(item);
      }
    }
    btn.disabled = false;
    renderScrapedList();
  });
  element("capture").addEventListener("change", (event) => {
    void saveSettings({ capture: event.target.checked });
  });
  element("site").addEventListener("change", async (event) => {
    const host = hostOf(await activeTab());
    if (!host) return;
    const { sites } = await loadSettings();
    const covering = (site) => host === site || host.endsWith(`.${site}`);
    await saveSettings({
      sites: event.target.checked ? sites.filter((site) => !covering(site)) : [...sites, host]
    });
  });
  element("grant").addEventListener("click", () => {
    void api.permissions.request(ALL_SITES).then(render);
  });
  element("open-plexo").addEventListener("click", () => {
    void api.runtime.sendMessage({ wakePlexo: true });
  });
  element("options").addEventListener("click", () => void api.runtime.openOptionsPage());
  api.storage.onChanged.addListener(() => void render());
  void render();
  void runScrape();
  void api.runtime.sendMessage({ checkPlexo: true }).catch(() => {
  });
})();
