// What's cooking? — recipe import go-between.
// Browsers can't read other websites directly, so the site asks this Worker to fetch a recipe page.
// It returns the page's schema.org Recipe data (what recipe sites publish for Google), or the page text
// as a fallback. Only the What's cooking? site (and local previews) may call it.

const ALLOWED_ORIGINS = [
  "https://tristan-massicotte.github.io",
  "http://localhost:5173",
  "http://127.0.0.1:5173",
];
const MAX_BYTES = 4_000_000;
const UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36";

export default {
  async fetch(req) {
    const origin = req.headers.get("Origin") || "";
    const allowed = ALLOWED_ORIGINS.includes(origin);
    const cors = {
      "Access-Control-Allow-Origin": allowed ? origin : ALLOWED_ORIGINS[0],
      "Access-Control-Allow-Methods": "GET, OPTIONS",
      "Access-Control-Max-Age": "86400",
      Vary: "Origin",
    };
    const reply = (body, status = 200) =>
      new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json; charset=utf-8" } });

    if (req.method === "OPTIONS") return new Response(null, { status: allowed ? 204 : 403, headers: cors });
    if (req.method !== "GET") return reply({ error: "Only GET is supported." }, 405);
    if (!allowed) return reply({ error: "This service only answers the What's cooking? site." }, 403);

    let target;
    try { target = new URL(new URL(req.url).searchParams.get("url") || ""); }
    catch { return reply({ error: "That doesn't look like a web address." }, 400); }
    if (!/^https?:$/.test(target.protocol)) return reply({ error: "Only http and https links work." }, 400);
    const host = target.hostname.toLowerCase();
    if (host === "localhost" || host.endsWith(".local") || /^[\d.]+$/.test(host) || host.includes(":")) {
      return reply({ error: "That address can't be imported." }, 400);
    }

    let res;
    try {
      res = await fetch(target.toString(), {
        redirect: "follow",
        headers: {
          "User-Agent": UA,
          Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
          "Accept-Language": "en-CA,en;q=0.9,fr-CA;q=0.8",
          "Sec-Fetch-Dest": "document", "Sec-Fetch-Mode": "navigate", "Sec-Fetch-Site": "none", "Upgrade-Insecure-Requests": "1",
        },
        cf: { cacheTtl: 3600, cacheEverything: true },
      });
    } catch {
      return reply({ error: "The recipe site couldn't be reached." }, 502);
    }
    if (res.status === 404 || res.status === 410) return reply({ error: "That page doesn't exist anymore. Check the link." }, 404);
    if (!res.ok) return reply({ error: `The recipe site answered with an error (${res.status}). Some sites block importers: try "Paste text" instead.` }, 502);
    const type = res.headers.get("Content-Type") || "";
    if (!/html|xml/i.test(type)) return reply({ error: "That link isn't a web page." }, 415);

    const html = (await res.text()).slice(0, MAX_BYTES);
    const recipe = findRecipe(html);
    const meta = {
      title: metaTag(html, "og:title") || (html.match(/<title[^>]*>([\s\S]*?)<\/title>/i) || [])[1] || "",
      image: metaTag(html, "og:image") || "",
      description: metaTag(html, "og:description") || metaTag(html, "description") || "",
      site: metaTag(html, "og:site_name") || host.replace(/^www\./, ""),
    };
    return reply({ url: res.url || target.toString(), recipe, meta, text: recipe ? null : pageText(html) });
  },
};

function metaTag(html, name) {
  const esc = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const a = html.match(new RegExp(`<meta[^>]+(?:property|name)=["']${esc}["'][^>]*content=["']([^"']*)["']`, "i"));
  const b = html.match(new RegExp(`<meta[^>]+content=["']([^"']*)["'][^>]*(?:property|name)=["']${esc}["']`, "i"));
  return ((a || b) || [])[1] || "";
}

function isRecipe(o) {
  const t = o && o["@type"];
  return Array.isArray(t) ? t.some(x => /recipe/i.test(x)) : typeof t === "string" && /recipe/i.test(t);
}
function search(node, depth = 0) {
  if (!node || typeof node !== "object" || depth > 6) return null;
  if (Array.isArray(node)) { for (const n of node) { const r = search(n, depth + 1); if (r) return r; } return null; }
  if (isRecipe(node)) return node;
  for (const k of ["@graph", "mainEntity", "mainEntityOfPage", "itemListElement", "item"]) {
    const r = search(node[k], depth + 1); if (r) return r;
  }
  return null;
}
function findRecipe(html) {
  const re = /<script[^>]+type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi;
  let m;
  while ((m = re.exec(html))) {
    let raw = m[1].trim().replace(/^<!\[CDATA\[|\]\]>$/g, "");
    let data;
    try { data = JSON.parse(raw); }
    catch { try { data = JSON.parse(raw.replace(/[\u0000-\u001f]+/g, " ")); } catch { continue; } }
    const r = search(data);
    if (r) return r;
  }
  return null;
}

// Rough readable text of the page, used when it has no structured recipe data.
function pageText(html) {
  const body = (html.match(/<body[\s\S]*<\/body>/i) || [html])[0]
    .replace(/<(script|style|noscript|svg|nav|footer|header|form|iframe)[\s\S]*?<\/\1>/gi, " ")
    .replace(/<(br|\/p|\/li|\/h\d|\/div|\/tr|li|h\d)[^>]*>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&#39;|&rsquo;/g, "'").replace(/&quot;/g, '"').replace(/&frac12;/g, "½").replace(/&frac14;/g, "¼").replace(/&frac34;/g, "¾")
    .replace(/[ \t]+/g, " ").replace(/\n\s*\n+/g, "\n");
  return body.trim().slice(0, 40000);
}
