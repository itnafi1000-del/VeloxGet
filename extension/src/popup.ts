import { api } from './api'
import { browserContext, confirm, reach, send, storeOf } from './plexo'
import { scrapeTabLinks, type ScrapedKind, type ScrapedLink } from './scraper'
import { excluded, loadSettings, saveSettings } from './settings'

const element = <T extends HTMLElement>(id: string): T => document.getElementById(id) as T
const ALL_SITES = { origins: ['<all_urls>'] }

let currentTab: chrome.tabs.Tab | null = null
let scrapedLinks: ScrapedLink[] = []
let activeFilter: 'all' | ScrapedKind = 'all'
const sentUrls = new Set<string>()

async function activeTab(): Promise<chrome.tabs.Tab | null> {
  const [tab] = await api.tabs.query({ active: true, currentWindow: true })
  return tab ?? null
}

function hostOf(tab: chrome.tabs.Tab | null): string | null {
  return tab?.url && /^https?:/i.test(tab.url) ? new URL(tab.url).hostname : null
}

async function sendScrapedItem(link: ScrapedLink): Promise<boolean> {
  const pageUrl = currentTab?.url
  const storeId = currentTab ? storeOf(currentTab) : undefined
  const request = /^magnet:/i.test(link.url)
    ? { url: link.url }
    : {
        url: link.url,
        browser: await browserContext([link.url], storeId, pageUrl),
        pageUrl
      }
  const handoff = await send(request)
  if (typeof handoff === 'string') return false
  const ok = await confirm(handoff)
  if (ok) sentUrls.add(link.url)
  return ok
}

function renderScrapedList(): void {
  const filtered =
    activeFilter === 'all' ? scrapedLinks : scrapedLinks.filter((item) => item.kind === activeFilter)
  element('scrape-count').textContent = String(scrapedLinks.length)
  const sendAllBtn = element<HTMLButtonElement>('send-all')
  sendAllBtn.hidden = filtered.length < 2

  const container = element('scraped-list')
  container.replaceChildren()

  if (filtered.length === 0) {
    const empty = document.createElement('div')
    empty.className = 'empty-scrape'
    empty.textContent =
      scrapedLinks.length === 0
        ? 'No downloadable links found on this page.'
        : `No ${activeFilter} links found on this page.`
    container.appendChild(empty)
    return
  }

  for (const item of filtered) {
    const row = document.createElement('div')
    row.className = 'scraped-item'

    const tag = document.createElement('span')
    tag.className = 'scraped-tag'
    tag.textContent = item.tag

    const info = document.createElement('div')
    info.className = 'scraped-info'

    const title = document.createElement('div')
    title.className = 'scraped-title'
    title.textContent = item.label
    title.title = item.label

    const urlEl = document.createElement('div')
    urlEl.className = 'scraped-url'
    urlEl.textContent = item.url
    urlEl.title = item.url

    info.append(title, urlEl)

    const btn = document.createElement('button')
    btn.type = 'button'
    const alreadySent = sentUrls.has(item.url)
    btn.className = alreadySent ? 'mini-btn' : 'mini-btn primary'
    btn.textContent = alreadySent ? 'Sent ✓' : 'Send'
    btn.disabled = alreadySent
    btn.addEventListener('click', () => {
      btn.disabled = true
      btn.textContent = '…'
      void sendScrapedItem(item).then((ok) => {
        btn.textContent = ok ? 'Sent ✓' : 'Retry'
        btn.disabled = ok
        if (ok) btn.className = 'mini-btn'
      })
    })

    row.append(tag, info, btn)
    container.appendChild(row)
  }
}

async function runScrape(): Promise<void> {
  currentTab = await activeTab()
  if (currentTab?.id !== undefined && currentTab.url && /^https?:/i.test(currentTab.url)) {
    scrapedLinks = await scrapeTabLinks(currentTab.id)
  } else {
    scrapedLinks = []
  }
  renderScrapedList()
}

async function render(): Promise<void> {
  currentTab = await activeTab()
  const host = hostOf(currentTab)
  const [settings, reached, access] = await Promise.all([
    loadSettings(),
    reach(),
    api.permissions.contains(ALL_SITES)
  ])
  const [tone, text]: [string, string] =
    reached === 'closed'
      ? ['', 'VeloxGet not open']
      : reached === 'update'
        ? ['warn', 'Update VeloxGet']
        : settings.capture
          ? ['ok', 'Connected']
          : ['', 'Capture off']
  element('status-dot').className = `dot ${tone}`
  element('status-text').textContent = text
  element('access').hidden = access
  element('closed').hidden = reached !== 'closed'

  element<HTMLInputElement>('capture').checked = settings.capture
  element('capture-hint').textContent = settings.capture
    ? 'Downloads open in VeloxGet instead of the browser.'
    : 'Downloads stay in the browser.'

  element('site-row').hidden = host === null
  if (host) {
    const on = !excluded(settings.sites, [`https://${host}/`])
    const site = element<HTMLInputElement>('site')
    site.checked = on && settings.capture
    site.disabled = !settings.capture
    element('site-host').textContent = host
    element('site-hint').textContent = !settings.capture
      ? 'Capture is off everywhere.'
      : on
        ? 'Downloads from this site go to VeloxGet.'
        : 'Downloads from this site stay in the browser.'
  }
}

document.querySelectorAll<HTMLButtonElement>('.tab[data-filter]').forEach((tabBtn) => {
  tabBtn.addEventListener('click', () => {
    activeFilter = (tabBtn.dataset.filter as 'all' | ScrapedKind) || 'all'
    document.querySelectorAll('.tab').forEach((b) => b.classList.remove('active'))
    tabBtn.classList.add('active')
    renderScrapedList()
  })
})

element('rescan').addEventListener('click', () => {
  element('scraped-list').innerHTML = '<div class="empty-scrape">Scanning active tab…</div>'
  void runScrape()
})

element('send-all').addEventListener('click', async () => {
  const filtered =
    activeFilter === 'all' ? scrapedLinks : scrapedLinks.filter((item) => item.kind === activeFilter)
  const btn = element<HTMLButtonElement>('send-all')
  btn.disabled = true
  for (const item of filtered) {
    if (!sentUrls.has(item.url)) {
      await sendScrapedItem(item)
    }
  }
  btn.disabled = false
  renderScrapedList()
})

element<HTMLInputElement>('capture').addEventListener('change', (event) => {
  void saveSettings({ capture: (event.target as HTMLInputElement).checked })
})

element<HTMLInputElement>('site').addEventListener('change', async (event) => {
  const host = hostOf(await activeTab())
  if (!host) return
  const { sites } = await loadSettings()
  const covering = (site: string): boolean => host === site || host.endsWith(`.${site}`)
  await saveSettings({
    sites: (event.target as HTMLInputElement).checked
      ? sites.filter((site) => !covering(site))
      : [...sites, host]
  })
})

element('grant').addEventListener('click', () => {
  void api.permissions.request(ALL_SITES).then(render)
})
element('open-plexo').addEventListener('click', () => {
  void api.runtime.sendMessage({ wakePlexo: true })
})
element('options').addEventListener('click', () => void api.runtime.openOptionsPage())

api.storage.onChanged.addListener(() => void render())
void render()
void runScrape()
void api.runtime.sendMessage({ checkPlexo: true }).catch(() => {})
