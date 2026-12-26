/**
 * Cloudflare Worker RSS Proxy — "Industry Radar" Curated News Strip
 * $0 cost, zero API keys, caches parsed headlines for 2 hours per feed.
 *
 * Route:
 *   GET /api/news?topic=all|travel|ai|fx|finance
 *
 * Legal Note: Returns headline, publisher name, date, and original URL only.
 * Never republishes full third-party articles or logos.
 */

const FEEDS = [
  { topic: "travel", source: "Skift", url: "https://skift.com/feed/" },
  { topic: "ai", source: "Ars Technica AI", url: "https://arstechnica.com/ai/feed/" },
  { topic: "ai", source: "Hacker News", url: "https://hnrss.org/frontpage?count=10" },
  { topic: "fx", source: "FXStreet", url: "https://www.fxstreet.com/rss/news" },
  { topic: "finance", source: "CFPB News", url: "https://www.consumerfinance.gov/about-us/newsroom/feed/" }
];

const CACHE_TTL_SECONDS = 7200; // 2 hours

function decodeXml(str) {
  return String(str || "")
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .trim();
}

function pickTag(block, tag) {
  const m = block.match(new RegExp(`<${tag}[^>]*>([\\s\\S]*?)<\\/${tag}>`, "i"));
  return m ? decodeXml(m[1]) : "";
}

function parseRssItems(xml, source, topic, limit = 4) {
  const items = [];
  const matches = xml.match(/<item[\s\S]*?<\/item>/gi) || xml.match(/<entry[\s\S]*?<\/entry>/gi) || [];
  for (const block of matches.slice(0, limit)) {
    const title = pickTag(block, "title");
    let link = pickTag(block, "link");
    if (!link) {
      const hrefMatch = block.match(/<link[^>]+href=["']([^"']+)["']/i);
      if (hrefMatch) link = hrefMatch[1];
    }
    const pubDate = pickTag(block, "pubDate") || pickTag(block, "updated") || pickTag(block, "published");
    if (title && link && /^https?:\/\//i.test(link)) {
      items.push({
        topic,
        source,
        title: title.slice(0, 140),
        url: link,
        date: pubDate ? new Date(pubDate).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" }) : ""
      });
    }
  }
  return items;
}

export async function handleNewsRequest(request) {
  const url = new URL(request.url);
  if (request.method !== "GET" || url.pathname !== "/api/news") {
    return new Response(JSON.stringify({ error: "Not found" }), { status: 404, headers: { "Content-Type": "application/json" } });
  }

  const cache = caches.default;
  const cached = await cache.match(request);
  if (cached) return cached;

  const topicFilter = (url.searchParams.get("topic") || "all").toLowerCase();
  const activeFeeds = topicFilter === "all" ? FEEDS : FEEDS.filter(f => f.topic === topicFilter);

  const settled = await Promise.allSettled(
    activeFeeds.map(async f => {
      const r = await fetch(f.url, { headers: { "User-Agent": "NotAnotherAI-Studio-Radar/1.0" } });
      if (!r.ok) return [];
      const xml = await r.text();
      return parseRssItems(xml, f.source, f.topic, 3);
    })
  );

  const items = settled
    .filter(s => s.status === "fulfilled")
    .flatMap(s => s.value)
    .slice(0, 12);

  const response = new Response(JSON.stringify({ updated: new Date().toISOString(), items }), {
    status: 200,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": `public, max-age=${CACHE_TTL_SECONDS}`
    }
  });

  await cache.put(request, response.clone());
  return response;
}
