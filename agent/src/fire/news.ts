// Local news for color the sensors can't give — evac chatter, road closures, firefighter reports,
// what outlets are saying. Google News RSS: keyless, no API, just a search feed. We parse the RSS
// with regex (workerd has no DOMParser), keep the last ~3 days, and hand the agent headlines +
// sources + links to weave in. Soft-fails to [] so a flaky feed never breaks the render.

export interface NewsItem { title: string; source: string; ageHours: number; link: string }

function decode(s: string): string {
  return s
    .replace(/<!\[CDATA\[/g, '').replace(/\]\]>/g, '')
    .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"').replace(/&#39;|&#x27;/g, "'").replace(/&nbsp;/g, ' ')
    .replace(/<[^>]+>/g, '').trim();
}

export async function fetchNews(
  query: string,
  f: typeof fetch = fetch,
  nowMs: number = Date.now(),
): Promise<{ items: NewsItem[]; error?: string }> {
  // Bing News RSS — keyless and (unlike Google News) reachable from Cloudflare Worker egress IPs.
  const url = `https://www.bing.com/news/search?q=${encodeURIComponent(query)}&format=RSS&setlang=en-US`;
  try {
    const res = await f(url, {
      headers: { 'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36' },
    });
    if (!res.ok) return { items: [], error: `news ${res.status}` };
    const xml = await res.text();
    const blocks = xml.split('<item>').slice(1).map((b) => b.split('</item>')[0]);
    const pick = (b: string, re: RegExp) => (b.match(re)?.[1] ?? '');
    const items = blocks
      .map((b) => {
        let title = decode(pick(b, /<title>([\s\S]*?)<\/title>/));
        // Bing wraps the real article URL in an apiclick redirect (?url=ENCODED); unwrap it.
        const rawLink = pick(b, /<link>([\s\S]*?)<\/link>/).trim().replace(/&amp;/g, '&');
        const urlParam = rawLink.match(/[?&]url=([^&]+)/);
        const link = urlParam ? decodeURIComponent(urlParam[1]) : rawLink;
        // source: <News:Source>…</News:Source> or <source>…</source>, else the article domain.
        const srcTag = decode(pick(b, /<(?:News:)?[Ss]ource[^>]*>([\s\S]*?)<\/(?:News:)?[Ss]ource>/));
        const source = srcTag || (link.match(/^https?:\/\/(?:www\.)?([^/]+)/)?.[1] ?? 'News');
        if (source && title.endsWith(` - ${source}`)) title = title.slice(0, -(source.length + 3));
        const pub = pick(b, /<pubDate>([\s\S]*?)<\/pubDate>/).trim();
        const ms = pub ? Date.parse(pub) : NaN;
        const ageHours = Number.isNaN(ms) ? 9999 : Math.round((nowMs - ms) / 3_600_000);
        return { title, source, ageHours, link };
      })
      .filter((i) => i.title && i.ageHours <= 72)
      .slice(0, 6);
    return { items };
  } catch (e) {
    return { items: [], error: 'news ' + (e instanceof Error ? e.message : String(e)) };
  }
}

// US state codes -> full names, so "Paonia, CO" searches "Colorado" (real coverage) not the bare
// token "CO" (junk — Google returns almost nothing). The state name is what surfaces regional fire news.
const STATES: Record<string, string> = {
  AL: 'Alabama', AK: 'Alaska', AZ: 'Arizona', AR: 'Arkansas', CA: 'California', CO: 'Colorado',
  CT: 'Connecticut', DE: 'Delaware', FL: 'Florida', GA: 'Georgia', HI: 'Hawaii', ID: 'Idaho',
  IL: 'Illinois', IN: 'Indiana', IA: 'Iowa', KS: 'Kansas', KY: 'Kentucky', LA: 'Louisiana',
  ME: 'Maine', MD: 'Maryland', MA: 'Massachusetts', MI: 'Michigan', MN: 'Minnesota', MS: 'Mississippi',
  MO: 'Missouri', MT: 'Montana', NE: 'Nebraska', NV: 'Nevada', NH: 'New Hampshire', NJ: 'New Jersey',
  NM: 'New Mexico', NY: 'New York', NC: 'North Carolina', ND: 'North Dakota', OH: 'Ohio', OK: 'Oklahoma',
  OR: 'Oregon', PA: 'Pennsylvania', RI: 'Rhode Island', SC: 'South Carolina', SD: 'South Dakota',
  TN: 'Tennessee', TX: 'Texas', UT: 'Utah', VT: 'Vermont', VA: 'Virginia', WA: 'Washington',
  WV: 'West Virginia', WI: 'Wisconsin', WY: 'Wyoming',
};

const escHtml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const ageStr = (h: number) => (h < 1 ? 'just now' : h < 24 ? `${h}h ago` : `${Math.round(h / 24)}d ago`);

// Pre-rendered "In the news" block (top N) — handed to the agent as a ready building block so it
// doesn't depend on a flaky second tool call to surface news.
export function renderNewsBlock(items: NewsItem[], n = 3): string {
  if (!items.length) return '';
  const rows = items
    .slice(0, n)
    .map((i) => `<a href="${escHtml(i.link)}">${escHtml(i.title)}</a><span class="src">${escHtml(i.source)} · ${ageStr(i.ageHours)}</span>`)
    .join('');
  return `<div class="sec"><h3>In the news</h3></div><div class="news">${rows}</div>`;
}

// Default search for a watched place. ponytail: Bing News (our worker-reachable source) is fussy and
// flaky from datacenter IPs — plain region-level keywords ("Colorado wildfire evacuation") return the
// regional fire picture reliably, while town-level AND-terms and OR/paren queries come back empty. So
// we search at the STATE level (that regional coverage IS the color); a named incident usually shows up
// there anyway. Upgrade path if hyper-local news matters: a keyed news API (GNews/NewsData) instead.
export function newsQuery(label: string, _fireNames: string[] = []): string {
  const parts = label.split(',').map((s) => s.trim()).filter(Boolean);
  const region = parts.length > 1 ? (STATES[parts[parts.length - 1].toUpperCase()] ?? parts[parts.length - 1]) : parts[0] || 'wildfire';
  return `${region} wildfire evacuation`;
}
