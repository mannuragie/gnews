import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const DIST = path.join(ROOT, "dist");

const siteConfig = JSON.parse(fs.readFileSync(path.join(ROOT, "config/site.json"), "utf8"));
const affiliates = JSON.parse(fs.readFileSync(path.join(ROOT, "data/affiliates.json"), "utf8"));
const affiliateMap = new Map(affiliates.map((item) => [item.id, item]));

const BASE_PATH = normalizeBasePath(process.env.SITE_BASE_PATH ?? siteConfig.basePath ?? "");
const SITE_URL = (process.env.SITE_URL ?? siteConfig.siteUrl).replace(/\/+$/, "");

function normalizeBasePath(raw) {
  if (!raw || raw === "/") return "";
  const cleaned = raw.trim().replace(/^\/+|\/+$/g, "");
  return cleaned ? `/${cleaned}` : "";
}

function urlPath(p) {
  if (!p) return BASE_PATH || "/";
  if (/^https?:\/\//i.test(p)) return p;
  const normalized = p.startsWith("/") ? p : `/${p}`;
  return `${BASE_PATH}${normalized}`;
}

function absoluteUrl(p) {
  if (/^https?:\/\//i.test(p)) return p;
  const normalized = p.startsWith("/") ? p : `/${p}`;
  return `${SITE_URL}${normalized}`;
}

function escapeHtml(str = "") {
  return String(str)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function escapeXml(str = "") {
  return String(str)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

function formatDate(iso) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return new Intl.DateTimeFormat("en-US", {
    year: "numeric",
    month: "short",
    day: "numeric",
    timeZone: "UTC",
  }).format(date);
}

/* ---------- Minimal, Reliable YAML Frontmatter Parser ---------- */
function parseFrontmatter(rawContent) {
  const match = rawContent.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n([\s\S]*)$/);
  if (!match) {
    return { data: {}, body: rawContent };
  }
  const yamlText = match[1];
  const body = match[2].trim();
  const data = {};
  const lines = yamlText.split(/\r?\n/);

  let currentKey = null;
  let currentListItem = null;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!line.trim() || line.trim().startsWith("#")) continue;

    // Nested object property inside a list item (e.g. "    url: ...")
    const nestedProp = line.match(/^\s{4,}([A-Za-z0-9_]+):\s*(.*)$/);
    if (nestedProp && currentKey && currentListItem && typeof currentListItem === "object") {
      currentListItem[nestedProp[1]] = parseScalar(nestedProp[2]);
      continue;
    }

    // List item starting with "  - ..."
    const listItemObj = line.match(/^\s+-\s+([A-Za-z0-9_]+):\s*(.*)$/);
    if (listItemObj && currentKey) {
      if (!Array.isArray(data[currentKey])) data[currentKey] = [];
      currentListItem = { [listItemObj[1]]: parseScalar(listItemObj[2]) };
      data[currentKey].push(currentListItem);
      continue;
    }

    const listItemScalar = line.match(/^\s+-\s+(.*)$/);
    if (listItemScalar && currentKey) {
      if (!Array.isArray(data[currentKey])) data[currentKey] = [];
      currentListItem = null;
      data[currentKey].push(parseScalar(listItemScalar[1]));
      continue;
    }

    // Top-level key: value
    const topProp = line.match(/^([A-Za-z0-9_]+):\s*(.*)$/);
    if (topProp) {
      currentKey = topProp[1];
      currentListItem = null;
      const val = topProp[2].trim();
      if (val === "") {
        data[currentKey] = [];
      } else {
        data[currentKey] = parseScalar(val);
      }
    }
  }

  return { data, body };
}

function parseScalar(raw) {
  const s = raw.trim();
  if (s === "true") return true;
  if (s === "false") return false;
  if (/^-?\d+(\.\d+)?$/.test(s)) return Number(s);
  if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) {
    return s.slice(1, -1).replaceAll('\\"', '"');
  }
  return s;
}

/* ---------- Clean Markdown-to-HTML Renderer ---------- */
function renderMarkdown(md) {
  const lines = md.replace(/\r\n/g, "\n").split("\n");
  const out = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) {
      i++;
      continue;
    }

    // Headings
    const heading = line.match(/^(#{1,4})\s+(.+)$/);
    if (heading) {
      const level = heading[1].length;
      out.push(`<h${level}>${renderInline(heading[2].trim())}</h${level}>`);
      i++;
      continue;
    }

    // Horizontal rule
    if (/^---+$/.test(line.trim())) {
      out.push("<hr>");
      i++;
      continue;
    }

    // Blockquote
    if (line.trim().startsWith(">")) {
      const quoteLines = [];
      while (i < lines.length && lines[i].trim().startsWith(">")) {
        quoteLines.push(lines[i].trim().replace(/^>\s?/, ""));
        i++;
      }
      out.push(`<blockquote><p>${renderInline(quoteLines.join(" "))}</p></blockquote>`);
      continue;
    }

    // Markdown Table
    if (line.includes("|") && i + 1 < lines.length && /^\s*\|?[\s:-]+\|[\s|:-]+$/.test(lines[i + 1])) {
      const headers = splitTableRow(line);
      i += 2; // skip header & separator
      const rows = [];
      while (i < lines.length && lines[i].includes("|") && lines[i].trim() !== "") {
        rows.push(splitTableRow(lines[i]));
        i++;
      }
      const thead = `<thead><tr>${headers.map((h) => `<th>${renderInline(h)}</th>`).join("")}</tr></thead>`;
      const tbody = `<tbody>${rows
        .map((r) => `<tr>${r.map((c) => `<td>${renderInline(c)}</td>`).join("")}</tr>`)
        .join("")}</tbody>`;
      out.push(`<div class="table-wrap"><table>${thead}${tbody}</table></div>`);
      continue;
    }

    // Unordered list
    if (/^\s*[-*]\s+/.test(line)) {
      const items = [];
      while (i < lines.length && /^\s*[-*]\s+/.test(lines[i])) {
        items.push(lines[i].replace(/^\s*[-*]\s+/, "").trim());
        i++;
      }
      out.push(`<ul>${items.map((item) => `<li>${renderInline(item)}</li>`).join("")}</ul>`);
      continue;
    }

    // Ordered list
    if (/^\s*\d+\.\s+/.test(line)) {
      const items = [];
      while (i < lines.length && /^\s*\d+\.\s+/.test(lines[i])) {
        items.push(lines[i].replace(/^\s*\d+\.\s+/, "").trim());
        i++;
      }
      out.push(`<ol>${items.map((item) => `<li>${renderInline(item)}</li>`).join("")}</ol>`);
      continue;
    }

    // Paragraph
    const paraLines = [];
    while (
      i < lines.length &&
      lines[i].trim() !== "" &&
      !/^(#{1,4}\s|>\s?|[-*]\s+|\d+\.\s+|---+$)/.test(lines[i].trim())
    ) {
      paraLines.push(lines[i].trim());
      i++;
    }
    out.push(`<p>${renderInline(paraLines.join(" "))}</p>`);
  }

  return out.join("\n");
}

function splitTableRow(row) {
  return row
    .trim()
    .replace(/^\|/, "")
    .replace(/\|$/, "")
    .split("|")
    .map((cell) => cell.trim());
}

function renderInline(text) {
  let s = escapeHtml(text);
  // Inline code
  s = s.replace(/`([^`]+)`/g, "<code>$1</code>");
  // Links [label](href)
  s = s.replace(/\[([^\]]+)\]\(([^)]+)\)/g, (_, label, href) => {
    const cleanHref = href.trim();
    const isExternal = /^https?:\/\//i.test(cleanHref);
    const resolved = isExternal ? cleanHref : urlPath(cleanHref);
    const attrs = isExternal ? ' target="_blank" rel="noopener noreferrer"' : "";
    return `<a href="${resolved}"${attrs}>${label}</a>`;
  });
  // Bold
  s = s.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
  // Italic
  s = s.replace(/\*([^*]+)\*/g, "<em>$1</em>");
  return s;
}

/* ---------- Load & Validate Content ---------- */
function loadMarkdownDir(dirPath, defaultType) {
  if (!fs.existsSync(dirPath)) return [];
  const files = fs.readdirSync(dirPath).filter((f) => f.endsWith(".md"));
  const entries = [];

  for (const file of files) {
    const raw = fs.readFileSync(path.join(dirPath, file), "utf8");
    const { data, body } = parseFrontmatter(raw);

    // Journalistic Ethics Safety Gate: Never publish unverified AI drafts
    if (data.status !== "published" || data.verifiedByHuman !== true) {
      console.log(`[SKIP DRAFT] ${file} (status=${data.status}, verifiedByHuman=${data.verifiedByHuman})`);
      continue;
    }

    const slug = data.slug || file.replace(/\.md$/, "");
    const type = data.type || defaultType;
    const permalink = type === "guide" ? `/guides/${slug}/` : `/news/${slug}/`;

    entries.push({
      ...data,
      slug,
      type,
      permalink,
      bodyMarkdown: body,
      bodyHtml: renderMarkdown(body),
      sources: Array.isArray(data.sources) ? data.sources : [],
      keywords: Array.isArray(data.keywords) ? data.keywords : [],
      affiliateProducts: Array.isArray(data.affiliateProducts) ? data.affiliateProducts : [],
    });
  }

  return entries.sort((a, b) => new Date(b.publishedAt) - new Date(a.publishedAt));
}

/* ---------- Shared HTML Templates ---------- */
function renderAdSlot(slotKey, label = "Advertisement") {
  const pubId = siteConfig.monetization.adsensePublisherId;
  const slotId = siteConfig.monetization.adsenseSlots?.[slotKey];
  if (pubId && slotId) {
    return `
      <aside class="ad-slot" aria-label="${escapeHtml(label)}">
        <div class="ad-slot__label">${escapeHtml(label)}</div>
        <ins class="adsbygoogle"
             style="display:block"
             data-ad-client="${escapeHtml(pubId)}"
             data-ad-slot="${escapeHtml(slotId)}"
             data-ad-format="auto"
             data-full-width-responsive="true"></ins>
        <script>(adsbygoogle = window.adsbygoogle || []).push({});</script>
      </aside>
    `;
  }
  return "";
}

function renderAffiliateCards(productIds) {
  const matched = productIds.map((id) => affiliateMap.get(id)).filter(Boolean);
  if (!matched.length) return "";

  return `
    <section class="affiliate-section" aria-labelledby="related-gear-heading">
      <div class="affiliate-section__head">
        <h2 class="affiliate-section__title" id="related-gear-heading">Related Backup Power Gear</h2>
        <a href="${urlPath("/affiliate-disclosure/")}" style="font-family:var(--font-mono);font-size:0.76rem;">How we choose &amp; disclose links</a>
      </div>
      <p class="affiliate-disclosure-inline">${escapeHtml(siteConfig.monetization.affiliateDisclosureShort)}</p>
      <div class="affiliate-grid">
        ${matched
          .map(
            (p) => `
          <div class="affiliate-card">
            <div>
              <div class="affiliate-card__brand">${escapeHtml(p.brand)} · ${escapeHtml(p.batteryChemistry)}</div>
              <h3 class="affiliate-card__name">${escapeHtml(p.name)}</h3>
              <div class="affiliate-card__specs">${p.capacityWh.toLocaleString()} Wh · ${p.outputWatts.toLocaleString()}W AC (${p.surgeWatts.toLocaleString()}W surge)</div>
              <p class="affiliate-card__best"><strong>Best for:</strong> ${escapeHtml(p.bestFor)}</p>
              <ul class="affiliate-card__list">
                ${p.highlights.map((h) => `<li>${escapeHtml(h)}</li>`).join("")}
              </ul>
            </div>
            <div class="affiliate-card__footer">
              <span class="affiliate-card__price">Est. ${escapeHtml(p.priceEstimate)}</span>
              <a class="btn btn--affiliate" href="${escapeHtml(p.affiliateUrl)}" target="_blank" rel="sponsored nofollow noopener">${escapeHtml(p.merchantLabel)}</a>
            </div>
          </div>
        `
          )
          .join("")}
      </div>
    </section>
  `;
}

function renderLayout({ title, description, canonicalPath, activeNav = "", jsonLd = [], headExtra = "", content }) {
  const fullTitle = title === siteConfig.name ? `${siteConfig.name} — ${siteConfig.tagline}` : `${title} | ${siteConfig.name}`;
  const canonicalUrl = absoluteUrl(canonicalPath);
  const pubId = siteConfig.monetization.adsensePublisherId;
  const adsenseHead = pubId
    ? `<script async src="https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js?client=${escapeHtml(pubId)}" crossorigin="anonymous"></script>`
    : "";

  const ldScripts = jsonLd
    .map((obj) => `<script type="application/ld+json">${JSON.stringify(obj)}</script>`)
    .join("\n  ");

  const todayLabel = new Intl.DateTimeFormat("en-US", {
    weekday: "long",
    month: "long",
    day: "numeric",
    year: "numeric",
    timeZone: "UTC",
  }).format(new Date());

  return `<!DOCTYPE html>
<html lang="${escapeHtml(siteConfig.language)}">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${escapeHtml(fullTitle)}</title>
  <meta name="description" content="${escapeHtml(description)}">
  <link rel="canonical" href="${escapeHtml(canonicalUrl)}">
  <link rel="alternate" type="application/rss+xml" title="${escapeHtml(siteConfig.name)} RSS Feed" href="${urlPath("/rss.xml")}">
  <meta property="og:site_name" content="${escapeHtml(siteConfig.name)}">
  <meta property="og:title" content="${escapeHtml(title)}">
  <meta property="og:description" content="${escapeHtml(description)}">
  <meta property="og:url" content="${escapeHtml(canonicalUrl)}">
  <meta name="twitter:card" content="summary_large_image">
  <link rel="preconnect" href="https://fonts.googleapis.com">
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
  <link href="https://fonts.googleapis.com/css2?family=IBM+Plex+Mono:wght@400;500;600&family=Inter:wght@400;500;600;700&family=Newsreader:ital,opsz,wght@0,6..72,500;0,6..72,700;1,6..72,500&display=swap" rel="stylesheet">
  <link rel="stylesheet" href="${urlPath("/assets/css/style.css")}">
  ${adsenseHead}
  ${ldScripts}
  ${headExtra}
</head>
<body>
  <a class="skip-link" href="#main-content">Skip to main content</a>
  <div class="utility-bar">
    <div class="container utility-bar__inner">
      <span>U.S. EDITION · ${escapeHtml(todayLabel)} · HUMAN-VERIFIED REPORTING</span>
      <div class="utility-bar__links">
        <a href="${urlPath("/editorial-policy/")}">Editorial Ethics</a>
        <a href="${urlPath("/affiliate-disclosure/")}">Affiliate Disclosure</a>
        <a href="${urlPath("/rss.xml")}">RSS</a>
      </div>
    </div>
  </div>
  <header class="site-header">
    <div class="container masthead">
      <a class="brand" href="${urlPath("/")}">
        <span class="brand__title">Grid<span class="brand__mark">Ready</span></span>
        <span class="brand__sub">Backup Power · Solar Storage · Grid Resilience</span>
      </a>
      <button id="mobile-nav-toggle" class="nav-toggle" type="button" aria-expanded="false" aria-controls="primary-nav">Menu</button>
      <nav id="primary-nav" class="main-nav" aria-label="Primary Navigation">
        <a href="${urlPath("/category/grid-outages/")}" ${activeNav === "grid-outages" ? 'aria-current="page"' : ""}>Grid &amp; Outages</a>
        <a href="${urlPath("/category/solar-policy/")}" ${activeNav === "solar-policy" ? 'aria-current="page"' : ""}>Solar &amp; Policy</a>
        <a href="${urlPath("/category/gear-releases/")}" ${activeNav === "gear-releases" ? 'aria-current="page"' : ""}>Gear &amp; Releases</a>
        <a href="${urlPath("/guides/")}" ${activeNav === "guides" ? 'aria-current="page"' : ""}>Buying Guides</a>
        <a class="nav-cta" href="${urlPath("/calculator/")}" ${activeNav === "calculator" ? 'aria-current="page"' : ""}>Wattage Calculator</a>
      </nav>
    </div>
  </header>

  <main id="main-content">
    ${content}
  </main>

  <footer class="site-footer">
    <div class="container">
      <div class="footer-grid">
        <div>
          <p class="footer-brand">GridReady</p>
          <p class="footer-desc">${escapeHtml(siteConfig.description)}</p>
          <p class="footer-desc" style="font-size:0.78rem;color:#9e9a90;">${escapeHtml(siteConfig.monetization.affiliateDisclosureShort)}</p>
        </div>
        <div>
          <h2 class="footer-heading">Sections</h2>
          <ul class="footer-links">
            ${siteConfig.categories
              .map((cat) => `<li><a href="${urlPath(`/category/${cat.slug}/`)}">${escapeHtml(cat.name)}</a></li>`)
              .join("")}
            <li><a href="${urlPath("/guides/")}">Buying Guides</a></li>
            <li><a href="${urlPath("/calculator/")}">Backup Wattage Calculator</a></li>
          </ul>
        </div>
        <div>
          <h2 class="footer-heading">Standards &amp; Trust</h2>
          <ul class="footer-links">
            <li><a href="${urlPath("/about/")}">About GridReady</a></li>
            <li><a href="${urlPath("/editorial-policy/")}">Editorial &amp; AI Policy</a></li>
            <li><a href="${urlPath("/corrections/")}">Corrections Policy</a></li>
            <li><a href="${urlPath(`/authors/${siteConfig.defaultAuthor.slug}/`)}">Editorial Team</a></li>
          </ul>
        </div>
        <div>
          <h2 class="footer-heading">Legal &amp; Feeds</h2>
          <ul class="footer-links">
            <li><a href="${urlPath("/affiliate-disclosure/")}">Affiliate Disclosure</a></li>
            <li><a href="${urlPath("/privacy-policy/")}">Privacy Policy</a></li>
            <li><a href="${urlPath("/contact/")}">Contact Newsroom</a></li>
            <li><a href="${urlPath("/news-sitemap.xml")}">Google News Sitemap</a></li>
            <li><a href="${urlPath("/rss.xml")}">RSS Feed</a></li>
          </ul>
        </div>
      </div>
      <div class="footer-bottom">
        <span>&copy; ${new Date().getUTCFullYear()} ${escapeHtml(siteConfig.publisher.name)}. All rights reserved.</span>
        <span>Primary-source 5W1H reporting · Human-reviewed before publication</span>
      </div>
    </div>
  </footer>
  <script src="${urlPath("/assets/js/main.js")}" defer></script>
</body>
</html>`;
}

function writeHtml(relativePath, html) {
  const target = path.join(DIST, relativePath);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, html, "utf8");
}

function getCategoryName(slug) {
  const found = siteConfig.categories.find((c) => c.slug === slug);
  if (found) return found.name;
  if (slug === "guides") return "Buying Guide";
  return slug;
}

/* ---------- Page Generators ---------- */
function buildHomepage(articles, guides) {
  const lead = articles[0];
  const secondary = articles.slice(1, 5);
  const orgSchema = {
    "@context": "https://schema.org",
    "@type": "NewsMediaOrganization",
    name: siteConfig.name,
    url: SITE_URL,
    publishingPrinciples: absoluteUrl("/editorial-policy/"),
    correctionsPolicy: absoluteUrl("/corrections/"),
  };

  const leadHtml = lead
    ? `
      <article class="lead-story">
        <a class="lead-story__media" href="${urlPath(lead.permalink)}">
          <img src="${urlPath(lead.heroImage)}" alt="${escapeHtml(lead.heroAlt || lead.title)}" width="1200" height="675">
        </a>
        <a class="kicker" href="${urlPath(`/category/${lead.category}/`)}">${escapeHtml(getCategoryName(lead.category))}</a>
        <h1 class="lead-story__title"><a href="${urlPath(lead.permalink)}">${escapeHtml(lead.title)}</a></h1>
        <p class="lead-story__summary">${escapeHtml(lead.summary)}</p>
        <div class="byline-meta">
          <span>By <a href="${urlPath(`/authors/${siteConfig.defaultAuthor.slug}/`)}">${escapeHtml(lead.author)}</a></span>
          <time datetime="${escapeHtml(lead.publishedAt)}">${formatDate(lead.publishedAt)}</time>
          <span class="verified-tag">Primary-Source Verified</span>
        </div>
      </article>
    `
    : `<p>No published articles yet.</p>`;

  const secondaryHtml = secondary
    .map(
      (item) => `
      <article class="story-card">
        <a class="story-card__thumb" href="${urlPath(item.permalink)}">
          <img src="${urlPath(item.heroImage)}" alt="${escapeHtml(item.heroAlt || item.title)}" loading="lazy" width="600" height="338">
        </a>
        <a class="kicker" style="margin-top:0;" href="${urlPath(`/category/${item.category}/`)}">${escapeHtml(getCategoryName(item.category))}</a>
        <h2 class="story-card__title"><a href="${urlPath(item.permalink)}">${escapeHtml(item.title)}</a></h2>
        <p class="story-card__summary">${escapeHtml(item.summary)}</p>
        <div class="byline-meta">
          <time datetime="${escapeHtml(item.publishedAt)}">${formatDate(item.publishedAt)}</time>
          <span>${item.sources.length} official source${item.sources.length === 1 ? "" : "s"}</span>
        </div>
      </article>
    `
    )
    .join("");

  const guidesHtml = guides
    .map(
      (g) => `
      <article class="story-card">
        <a class="story-card__thumb" href="${urlPath(g.permalink)}">
          <img src="${urlPath(g.heroImage)}" alt="${escapeHtml(g.heroAlt || g.title)}" loading="lazy" width="600" height="338">
        </a>
        <span class="kicker" style="margin-top:0;">Evergreen Buying Guide</span>
        <h3 class="story-card__title"><a href="${urlPath(g.permalink)}">${escapeHtml(g.title)}</a></h3>
        <p class="story-card__summary">${escapeHtml(g.summary)}</p>
        <div class="byline-meta">
          <span>Updated ${formatDate(g.updatedAt || g.publishedAt)}</span>
        </div>
      </article>
    `
    )
    .join("");

  const content = `
    <div class="container frontpage">
      <div class="section-rule">
        <h2 class="section-rule__title">Latest Energy &amp; Backup Power Reporting</h2>
        <span class="section-rule__more">5W1H · Cited Primary Sources</span>
      </div>

      <section class="lead-grid" aria-label="Featured Reporting">
        ${leadHtml}
        <div class="dispatch-column">
          ${secondaryHtml}
          <div class="sidebar-box">
            <h3 class="sidebar-box__title">Editorial Standards</h3>
            <p style="font-size:0.88rem;color:var(--ink-secondary);margin:0 0 0.75rem;">
              Every GridReady dispatch is grounded in primary releases from U.S. agencies (EIA, DOE, SEIA) or manufacturer advisories, structured with 5W1H, and reviewed by a human editor before publication.
            </p>
            <a href="${urlPath("/editorial-policy/")}" style="font-family:var(--font-mono);font-size:0.78rem;">Read Editorial &amp; AI Policy &rarr;</a>
          </div>
        </div>
      </section>

      ${renderAdSlot("inArticle")}

      <section class="tool-callout" aria-labelledby="calc-cta-heading">
        <div>
          <div class="tool-callout__label">Interactive Sizing Tool</div>
          <h2 class="tool-callout__title" id="calc-cta-heading">Calculate Your Home Backup Battery Needs in 30 Seconds</h2>
          <p class="tool-callout__desc">Check off your refrigerator, Wi-Fi router, CPAP machine, or furnace blower to estimate real usable watt-hours (with 85% inverter efficiency) and startup surge headroom.</p>
        </div>
        <a class="btn btn--primary" href="${urlPath("/calculator/")}">Launch Wattage Calculator &rarr;</a>
      </section>

      <div class="section-rule">
        <h2 class="section-rule__title">Backup Power Buying Guides</h2>
        <a class="section-rule__more" href="${urlPath("/guides/")}">All Guides &rarr;</a>
      </div>

      <section class="card-grid" aria-label="Buying Guides">
        ${guidesHtml}
      </section>
    </div>
  `;

  writeHtml(
    "index.html",
    renderLayout({
      title: siteConfig.name,
      description: siteConfig.description,
      canonicalPath: "/",
      jsonLd: [orgSchema],
      content,
    })
  );
}

function buildEntryPage(entry, allArticles) {
  const isGuide = entry.type === "guide";
  const schemaType = isGuide ? "Article" : "NewsArticle";
  const articleSchema = {
    "@context": "https://schema.org",
    "@type": schemaType,
    headline: entry.title,
    description: entry.summary,
    image: [absoluteUrl(entry.heroImage)],
    datePublished: entry.publishedAt,
    dateModified: entry.updatedAt || entry.publishedAt,
    author: {
      "@type": "Person",
      name: entry.author || siteConfig.defaultAuthor.name,
      url: absoluteUrl(`/authors/${siteConfig.defaultAuthor.slug}/`),
    },
    publisher: {
      "@type": "Organization",
      name: siteConfig.publisher.name,
      logo: {
        "@type": "ImageObject",
        url: absoluteUrl(siteConfig.publisher.logo),
      },
    },
    mainEntityOfPage: {
      "@type": "WebPage",
      "@id": absoluteUrl(entry.permalink),
    },
  };

  const recentSidebar = allArticles
    .filter((a) => a.slug !== entry.slug)
    .slice(0, 5)
    .map(
      (a) => `
      <li>
        <a href="${urlPath(a.permalink)}">${escapeHtml(a.title)}</a>
        <time datetime="${escapeHtml(a.publishedAt)}">${formatDate(a.publishedAt)}</time>
      </li>
    `
    )
    .join("");

  const sourcesHtml = entry.sources.length
    ? `
      <section class="sources-box" aria-labelledby="sources-heading">
        <h2 class="sources-box__title" id="sources-heading">Primary Sources &amp; Verification</h2>
        <ul>
          ${entry.sources
            .map(
              (s) =>
                `<li><a href="${escapeHtml(s.url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(s.title)}</a></li>`
            )
            .join("")}
        </ul>
        <p class="sources-box__note">
          ${entry.aiAssisted ? "Drafting assistance: AI tools were used to organize facts from the cited primary sources above. " : ""}A human editor verified all dates, figures, and attributions prior to publication. Spot an error? <a href="${urlPath("/corrections/")}">Request a correction</a>.
        </p>
      </section>
    `
    : "";

  const content = `
    <div class="container article-layout">
      <article>
        <header class="article-header">
          <nav class="breadcrumb" aria-label="Breadcrumb">
            <a href="${urlPath("/")}">Home</a> /
            <a href="${urlPath(isGuide ? "/guides/" : `/category/${entry.category}/`)}">${escapeHtml(getCategoryName(entry.category))}</a>
          </nav>
          <h1 class="article-title">${escapeHtml(entry.title)}</h1>
          <p class="article-dek">${escapeHtml(entry.summary)}</p>
          <div class="article-meta-bar">
            <span>By <a href="${urlPath(`/authors/${siteConfig.defaultAuthor.slug}/`)}">${escapeHtml(entry.author)}</a></span>
            <span>Published <time datetime="${escapeHtml(entry.publishedAt)}">${formatDate(entry.publishedAt)}</time>${
    entry.updatedAt ? ` · Updated ${formatDate(entry.updatedAt)}` : ""
  }</span>
            <span class="verified-tag">Fact-Checked</span>
          </div>
        </header>

        <figure class="article-figure">
          <img src="${urlPath(entry.heroImage)}" alt="${escapeHtml(entry.heroAlt || entry.title)}" width="1200" height="675">
          ${entry.heroCaption ? `<figcaption>${escapeHtml(entry.heroCaption)}</figcaption>` : ""}
        </figure>

        <div class="prose">
          ${entry.bodyHtml}
        </div>

        ${renderAdSlot("inArticle")}
        ${sourcesHtml}
        ${renderAffiliateCards(entry.affiliateProducts)}
      </article>

      <aside class="sidebar" aria-label="Related Stories and Tools">
        <div class="sidebar-box">
          <h2 class="sidebar-box__title">Wattage Sizing Tool</h2>
          <p style="font-size:0.88rem;color:var(--ink-secondary);margin:0 0 0.85rem;">
            Estimate exact watt-hours for your refrigerator, router, CPAP, or furnace blower before buying a backup battery.
          </p>
          <a class="btn btn--primary" style="width:100%;" href="${urlPath("/calculator/")}">Open Calculator &rarr;</a>
        </div>

        ${renderAdSlot("sidebar")}

        <div class="sidebar-box">
          <h2 class="sidebar-box__title">Recent Dispatches</h2>
          <ul class="sidebar-list">${recentSidebar}</ul>
        </div>
      </aside>
    </div>
  `;

  const relFile = isGuide ? `guides/${entry.slug}/index.html` : `news/${entry.slug}/index.html`;
  writeHtml(
    relFile,
    renderLayout({
      title: entry.title,
      description: entry.summary,
      canonicalPath: entry.permalink,
      activeNav: isGuide ? "guides" : entry.category,
      jsonLd: [articleSchema],
      content,
    })
  );
}

function buildCategoryPages(articles, guides) {
  for (const cat of siteConfig.categories) {
    const items = articles.filter((a) => a.category === cat.slug);
    const cardsHtml = items.length
      ? items
          .map(
            (item) => `
          <article class="story-card">
            <a class="story-card__thumb" href="${urlPath(item.permalink)}">
              <img src="${urlPath(item.heroImage)}" alt="${escapeHtml(item.heroAlt || item.title)}" loading="lazy" width="600" height="338">
            </a>
            <h2 class="story-card__title"><a href="${urlPath(item.permalink)}">${escapeHtml(item.title)}</a></h2>
            <p class="story-card__summary">${escapeHtml(item.summary)}</p>
            <div class="byline-meta">
              <time datetime="${escapeHtml(item.publishedAt)}">${formatDate(item.publishedAt)}</time>
            </div>
          </article>
        `
          )
          .join("")
      : `<p style="color:var(--ink-secondary);">New verified dispatches in <strong>${escapeHtml(cat.name)}</strong> are reviewed daily through our editorial workflow.</p>`;

    const content = `
      <div class="container frontpage">
        <div class="section-rule">
          <h1 class="section-rule__title">${escapeHtml(cat.name)}</h1>
          <span class="section-rule__more">${items.length} article${items.length === 1 ? "" : "s"}</span>
        </div>
        <p style="max-width:65ch;color:var(--ink-secondary);margin:0 0 1.75rem;">${escapeHtml(cat.description)}</p>
        <section class="card-grid">${cardsHtml}</section>
      </div>
    `;

    writeHtml(
      `category/${cat.slug}/index.html`,
      renderLayout({
        title: cat.name,
        description: cat.description,
        canonicalPath: `/category/${cat.slug}/`,
        activeNav: cat.slug,
        content,
      })
    );
  }

  // Guides index
  const guidesHtml = guides
    .map(
      (g) => `
      <article class="story-card">
        <a class="story-card__thumb" href="${urlPath(g.permalink)}">
          <img src="${urlPath(g.heroImage)}" alt="${escapeHtml(g.heroAlt || g.title)}" loading="lazy" width="600" height="338">
        </a>
        <h2 class="story-card__title"><a href="${urlPath(g.permalink)}">${escapeHtml(g.title)}</a></h2>
        <p class="story-card__summary">${escapeHtml(g.summary)}</p>
        <div class="byline-meta"><span>Updated ${formatDate(g.updatedAt || g.publishedAt)}</span></div>
      </article>
    `
    )
    .join("");

  writeHtml(
    "guides/index.html",
    renderLayout({
      title: "Home Backup Power Buying Guides",
      description: "Practical sizing math, LiFePO4 battery comparisons, and solar generator guides for U.S. homeowners.",
      canonicalPath: "/guides/",
      activeNav: "guides",
      content: `
        <div class="container frontpage">
          <div class="section-rule">
            <h1 class="section-rule__title">Backup Power &amp; Solar Buying Guides</h1>
            <span class="section-rule__more">${guides.length} guide${guides.length === 1 ? "" : "s"}</span>
          </div>
          <p style="max-width:65ch;color:var(--ink-secondary);margin:0 0 1.75rem;">
            Independent technical sizing guides and product comparisons. All commercial affiliate links are clearly disclosed.
          </p>
          <section class="card-grid">${guidesHtml}</section>
        </div>
      `,
    })
  );
}

function buildCalculatorPage() {
  const appliances = [
    { id: "fridge", name: "Modern Refrigerator (compressor cycles ~35%)", watts: 180, duty: 0.35, surge: 900, checked: true },
    { id: "wifi", name: "Wi-Fi Router + Fiber/Cable Modem", watts: 20, duty: 1.0, surge: 20, checked: true },
    { id: "laptop", name: "Laptop + 2 Smartphones (intermittent charging)", watts: 65, duty: 0.25, surge: 65, checked: true },
    { id: "cpap", name: "CPAP Machine (with humidifier, overnight ~33%)", watts: 65, duty: 0.33, surge: 65, checked: false },
    { id: "lights", name: "LED Room Lamps (3 bulbs, evening ~40%)", watts: 30, duty: 0.4, surge: 30, checked: true },
    { id: "freezer", name: "Chest Deep Freezer (cycles ~30%)", watts: 150, duty: 0.3, surge: 800, checked: false },
    { id: "furnace", name: "Gas Furnace Blower Fan (winter cycles ~35%)", watts: 600, duty: 0.35, surge: 1400, checked: false },
    { id: "sump", name: "1/3 HP Sump Pump (periodic storm cycles ~15%)", watts: 800, duty: 0.15, surge: 1800, checked: false },
    { id: "tv", name: "55-inch LED TV (4–6 hours/day ~25%)", watts: 110, duty: 0.25, surge: 110, checked: false },
  ];

  const content = `
    <div class="container frontpage">
      <div class="section-rule">
        <h1 class="section-rule__title">Home Backup Wattage &amp; Runtime Calculator</h1>
        <span class="section-rule__more">Includes 85% AC Inverter Efficiency</span>
      </div>
      <p style="max-width:68ch;color:var(--ink-secondary);margin:0 0 1.5rem;">
        Select the essential appliances you need to keep running during a power outage and choose your target backup duration. We calculate total watt-hours, required battery rating, and peak startup surge.
      </p>

      <div class="calc-layout">
        <form id="backup-calculator-form" class="calc-panel" onsubmit="return false;">
          <div class="calc-controls">
            <label for="outage-hours" style="font-weight:600;font-size:0.95rem;">Target Outage Duration</label>
            <div class="calc-range-wrap">
              <input id="outage-hours" type="range" min="4" max="72" step="2" value="24">
              <strong id="outage-hours-val" style="font-family:var(--font-mono);min-width:78px;text-align:right;">24 hours</strong>
            </div>
          </div>
          <div class="appliance-list">
            ${appliances
              .map(
                (a) => `
              <label class="appliance-row" for="app-${a.id}">
                <span class="appliance-row__left">
                  <input id="app-${a.id}" type="checkbox" name="appliance" data-watts="${a.watts}" data-duty="${a.duty}" data-surge="${a.surge}" ${
                  a.checked ? "checked" : ""
                }>
                  <span>
                    <span class="appliance-row__name">${escapeHtml(a.name)}</span><br>
                    <span class="appliance-row__sub">${a.watts}W running · ${a.surge}W surge</span>
                  </span>
                </span>
                <span class="appliance-row__sub">~${Math.round(a.watts * a.duty)} Wh/hr</span>
              </label>
            `
              )
              .join("")}
          </div>
        </form>

        <div class="calc-results">
          <div class="calc-panel" style="margin-bottom:1.25rem;">
            <h2 class="sidebar-box__title">Estimated Power Requirements</h2>
            <div class="metric-grid">
              <div class="metric-box">
                <div class="metric-box__label">Appliance Demand</div>
                <div class="metric-box__val" id="calc-total-wh">0 Wh</div>
              </div>
              <div class="metric-box">
                <div class="metric-box__label">Battery Size (÷ 0.85)</div>
                <div class="metric-box__val" id="calc-rec-wh" style="color:var(--accent-amber);">0 Wh</div>
              </div>
              <div class="metric-box">
                <div class="metric-box__label">Running Load</div>
                <div class="metric-box__val" id="calc-running-watts">0 W</div>
              </div>
              <div class="metric-box">
                <div class="metric-box__label">Peak Startup Surge</div>
                <div class="metric-box__val" id="calc-surge-watts">0 W</div>
              </div>
            </div>
            <div id="calc-recommendation-card" class="affiliate-card" style="box-shadow:none;"></div>
          </div>
        </div>
      </div>
    </div>
    <script>window.__GRIDREADY_AFFILIATES__ = ${JSON.stringify(affiliates)};</script>
  `;

  writeHtml(
    "calculator/index.html",
    renderLayout({
      title: "Home Backup Power Wattage & Runtime Calculator",
      description: "Free interactive calculator to size a LiFePO4 portable power station or solar generator for refrigerators, Wi-Fi, CPAPs, and home outages.",
      canonicalPath: "/calculator/",
      activeNav: "calculator",
      content,
    })
  );
}

function buildTrustPages(articles) {
  const author = siteConfig.defaultAuthor;

  const pages = [
    {
      path: "about/index.html",
      canonical: "/about/",
      title: `About ${siteConfig.name}`,
      description: `Learn about ${siteConfig.name}, our mission, editorial standards, and U.S. home backup power and solar coverage.`,
      body: `
        <p><strong>${escapeHtml(siteConfig.name)}</strong> is an independent U.S. digital publication covering residential backup power, home battery storage, solar energy policy, and electric grid reliability.</p>
        <h2>What We Cover</h2>
        <ul>
          <li><strong>Grid &amp; Outages:</strong> Federal grid demand outlooks (EIA), utility rate changes, and storm preparedness.</li>
          <li><strong>Solar &amp; Policy:</strong> Official U.S. DOE, NREL, and SEIA capacity milestones, net-metering rules, and energy rebates.</li>
          <li><strong>Gear &amp; Buying Guides:</strong> Transparent technical breakdowns of LiFePO4 power stations, solar panels, and home transfer switches.</li>
        </ul>
        <h2>Ownership &amp; Location</h2>
        <p>Published by <strong>${escapeHtml(siteConfig.publisher.name)}</strong> (${escapeHtml(siteConfig.location)}). For editorial tips, press releases, or corrections, reach us at <a href="mailto:${escapeHtml(siteConfig.contactEmail)}">${escapeHtml(siteConfig.contactEmail)}</a>.</p>
      `,
    },
    {
      path: "editorial-policy/index.html",
      canonical: "/editorial-policy/",
      title: "Editorial Ethics & AI Transparency Policy",
      description: "How GridReady sources, verifies, and edits every 5W1H news story and uses AI tools transparently.",
      body: `
        <p>${escapeHtml(siteConfig.name)} adheres to strict journalistic verification standards modeled on the Society of Professional Journalists (SPJ) Code of Ethics.</p>
        <h2>1. Primary-Source Grounding (5W1H)</h2>
        <p>Every news dispatch answers <strong>Who, What, When, Where, Why, and How</strong> using verifiable primary sources—such as U.S. EIA statistical releases, U.S. DOE announcements, SEIA market reports, utility filings, and official manufacturer advisories. Every article links directly to its primary sources.</p>
        <h2>2. Human-in-the-Loop AI Disclosure</h2>
        <p>We use AI-assisted research and drafting tools to monitor official RSS feeds and organize verified facts into structured drafts. <strong>We never auto-publish unreviewed AI articles.</strong> Every article is blocked from publication until a human editor manually verifies every figure, date, name, quote, and source link.</p>
        <h2>3. Editorial Independence</h2>
        <p>News coverage is strictly separated from commercial monetization. Affiliate partnerships and display advertising never dictate our news reporting, safety warnings, or product sizing advice.</p>
      `,
    },
    {
      path: "corrections/index.html",
      canonical: "/corrections/",
      title: "Corrections Policy",
      description: "How GridReady handles factual corrections and article updates transparently.",
      body: `
        <p>Accuracy is foundational to trustworthy energy journalism. If ${escapeHtml(siteConfig.name)} publishes a factual error—such as an incorrect megawatt figure, rebate deadline, or battery specification—we correct it promptly and note the update date at the top of the article.</p>
        <h2>How to Report an Error</h2>
        <p>Email <a href="mailto:${escapeHtml(siteConfig.contactEmail)}">${escapeHtml(siteConfig.contactEmail)}</a> with the article URL, the specific statement in question, and a link to the authoritative primary source.</p>
      `,
    },
    {
      path: "affiliate-disclosure/index.html",
      canonical: "/affiliate-disclosure/",
      title: "Affiliate & Advertising Disclosure",
      description: "Full FTC-compliant disclosure of GridReady's affiliate links and display advertising.",
      body: `
        <p>${escapeHtml(siteConfig.monetization.affiliateDisclosureShort)}</p>
        <h2>FTC Compliance</h2>
        <p>In accordance with U.S. Federal Trade Commission (FTC) guidelines, commercial product links inside our <em>Related Backup Power Gear</em> modules, <em>Buying Guides</em>, and <em>Wattage Calculator</em> are affiliate links marked with <code>rel="sponsored nofollow"</code>. We participate in partner programs including EcoFlow, Anker SOLIX, BLUETTI, Jackery, and Amazon Associates.</p>
        <h2>Display Advertising</h2>
        <p>We display clearly labeled advertisements (such as Google AdSense) to support free access to our reporting. Advertisers do not review or approve our editorial content.</p>
      `,
    },
    {
      path: "privacy-policy/index.html",
      canonical: "/privacy-policy/",
      title: "Privacy Policy",
      description: "How GridReady handles cookies, analytics, and Google AdSense advertising preferences.",
      body: `
        <p>Effective Date: December 2026.</p>
        <p>${escapeHtml(siteConfig.name)} respects visitor privacy. We do not sell personal information.</p>
        <h2>Advertising &amp; Cookies (Google AdSense)</h2>
        <p>Third-party vendors, including Google, may use cookies to serve ads based on a user's prior visits to this website or other websites. Users may opt out of personalized advertising by visiting <a href="https://www.google.com/settings/ads" target="_blank" rel="noopener noreferrer">Google Ads Settings</a>.</p>
        <h2>Affiliate Links</h2>
        <p>When you click an outbound affiliate link to a retailer, that retailer may place a referral cookie on your browser to attribute the commission according to their privacy policy.</p>
        <h2>Contact</h2>
        <p>Privacy questions may be sent to <a href="mailto:${escapeHtml(siteConfig.contactEmail)}">${escapeHtml(siteConfig.contactEmail)}</a>.</p>
      `,
    },
    {
      path: "contact/index.html",
      canonical: "/contact/",
      title: "Contact the Newsroom",
      description: "Contact GridReady for news tips, press releases, corrections, or commercial inquiries.",
      body: `
        <p>Have a grid outage tip, solar policy update, press release, or factual correction?</p>
        <ul>
          <li><strong>Editorial Desk &amp; Corrections:</strong> <a href="mailto:${escapeHtml(siteConfig.contactEmail)}">${escapeHtml(siteConfig.contactEmail)}</a></li>
          <li><strong>Publisher:</strong> ${escapeHtml(siteConfig.publisher.name)}</li>
          <li><strong>Location:</strong> ${escapeHtml(siteConfig.location)}</li>
        </ul>
      `,
    },
    {
      path: `authors/${author.slug}/index.html`,
      canonical: `/authors/${author.slug}/`,
      title: `${author.name} — ${author.role}`,
      description: author.bio,
      body: `
        <p style="font-family:var(--font-mono);font-size:0.84rem;color:var(--accent-amber);">${escapeHtml(author.role)}</p>
        <p>${escapeHtml(author.bio)}</p>
        <p>Contact: <a href="mailto:${escapeHtml(author.email)}">${escapeHtml(author.email)}</a></p>
        <h2>Recent Verified Articles</h2>
        <ul>
          ${articles
            .map((a) => `<li><a href="${urlPath(a.permalink)}">${escapeHtml(a.title)}</a> (${formatDate(a.publishedAt)})</li>`)
            .join("")}
        </ul>
      `,
    },
  ];

  for (const p of pages) {
    writeHtml(
      p.path,
      renderLayout({
        title: p.title,
        description: p.description,
        canonicalPath: p.canonical,
        content: `<div class="container page-shell"><h1>${escapeHtml(p.title)}</h1><div class="prose">${p.body}</div></div>`,
      })
    );
  }

  // 404 page
  writeHtml(
    "404.html",
    renderLayout({
      title: "Page Not Found",
      description: "The requested page could not be found.",
      canonicalPath: "/404.html",
      content: `
        <div class="container page-shell">
          <h1>Page Not Found (404)</h1>
          <p class="prose">The article or page you are looking for may have moved. Browse the latest verified backup power coverage on the <a href="${urlPath("/")}">GridReady front page</a>.</p>
        </div>
      `,
    })
  );
}

/* ---------- Sitemaps, Google News Sitemap, RSS, Robots ---------- */
function buildFeedsAndSitemaps(articles, guides) {
  const staticPaths = [
    "/",
    "/guides/",
    "/calculator/",
    "/about/",
    "/editorial-policy/",
    "/corrections/",
    "/affiliate-disclosure/",
    "/privacy-policy/",
    "/contact/",
    `/authors/${siteConfig.defaultAuthor.slug}/`,
    ...siteConfig.categories.map((c) => `/category/${c.slug}/`),
  ];

  const allUrls = [
    ...staticPaths.map((p) => ({ loc: absoluteUrl(p), lastmod: new Date().toISOString() })),
    ...articles.map((a) => ({ loc: absoluteUrl(a.permalink), lastmod: a.updatedAt || a.publishedAt })),
    ...guides.map((g) => ({ loc: absoluteUrl(g.permalink), lastmod: g.updatedAt || g.publishedAt })),
  ];

  const sitemapXml = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${allUrls
  .map(
    (u) => `  <url>
    <loc>${escapeXml(u.loc)}</loc>
    <lastmod>${escapeXml(u.lastmod)}</lastmod>
  </url>`
  )
  .join("\n")}
</urlset>
`;
  fs.writeFileSync(path.join(DIST, "sitemap.xml"), sitemapXml, "utf8");

  // Google News Sitemap (strict news-sitemap 0.9 schema)
  const newsSitemapXml = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"
        xmlns:news="http://www.google.com/schemas/sitemap-news/0.9">
${articles
  .slice(0, 100)
  .map(
    (a) => `  <url>
    <loc>${escapeXml(absoluteUrl(a.permalink))}</loc>
    <news:news>
      <news:publication>
        <news:name>${escapeXml(siteConfig.name)}</news:name>
        <news:language>en</news:language>
      </news:publication>
      <news:publication_date>${escapeXml(a.publishedAt)}</news:publication_date>
      <news:title>${escapeXml(a.title)}</news:title>
    </news:news>
  </url>`
  )
  .join("\n")}
</urlset>
`;
  fs.writeFileSync(path.join(DIST, "news-sitemap.xml"), newsSitemapXml, "utf8");

  // RSS 2.0 Feed
  const rssItems = [...articles, ...guides]
    .sort((a, b) => new Date(b.publishedAt) - new Date(a.publishedAt))
    .slice(0, 30)
    .map(
      (item) => `    <item>
      <title>${escapeXml(item.title)}</title>
      <link>${escapeXml(absoluteUrl(item.permalink))}</link>
      <guid>${escapeXml(absoluteUrl(item.permalink))}</guid>
      <pubDate>${new Date(item.publishedAt).toUTCString()}</pubDate>
      <description>${escapeXml(item.summary)}</description>
    </item>`
    )
    .join("\n");

  const rssXml = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom">
  <channel>
    <title>${escapeXml(siteConfig.name)}</title>
    <link>${escapeXml(SITE_URL)}</link>
    <description>${escapeXml(siteConfig.description)}</description>
    <language>en-us</language>
    <atom:link href="${escapeXml(absoluteUrl("/rss.xml"))}" rel="self" type="application/rss+xml"/>
${rssItems}
  </channel>
</rss>
`;
  fs.writeFileSync(path.join(DIST, "rss.xml"), rssXml, "utf8");

  // robots.txt
  const robotsTxt = `User-agent: *
Allow: /
Disallow: /admin/

Sitemap: ${absoluteUrl("/sitemap.xml")}
Sitemap: ${absoluteUrl("/news-sitemap.xml")}
`;
  fs.writeFileSync(path.join(DIST, "robots.txt"), robotsTxt, "utf8");

  // Disable GitHub Pages Jekyll processing
  fs.writeFileSync(path.join(DIST, ".nojekyll"), "", "utf8");
}

function copyDir(src, dest) {
  if (!fs.existsSync(src)) return;
  fs.mkdirSync(dest, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const srcPath = path.join(src, entry.name);
    const destPath = path.join(dest, entry.name);
    if (entry.isDirectory()) {
      copyDir(srcPath, destPath);
    } else if (entry.name !== "CNAME.example") {
      fs.copyFileSync(srcPath, destPath);
    }
  }
}

/* ---------- Main Build Runner ---------- */
function build() {
  const start = Date.now();
  fs.rmSync(DIST, { recursive: true, force: true });
  fs.mkdirSync(DIST, { recursive: true });

  copyDir(path.join(ROOT, "public"), DIST);

  const articles = loadMarkdownDir(path.join(ROOT, "content/articles"), "article");
  const guides = loadMarkdownDir(path.join(ROOT, "content/guides"), "guide");

  buildHomepage(articles, guides);
  for (const article of articles) buildEntryPage(article, articles);
  for (const guide of guides) buildEntryPage(guide, articles);
  buildCategoryPages(articles, guides);
  buildCalculatorPage();
  buildTrustPages(articles);
  buildFeedsAndSitemaps(articles, guides);

  const ms = Date.now() - start;
  console.log(`Built GridReady (${articles.length} articles, ${guides.length} guides) in ${ms}ms -> dist/`);
}

build();
