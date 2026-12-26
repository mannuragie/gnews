#!/usr/bin/env python3
"""
GridReady — AI-Assisted 5W1H Newsroom Draft Pipeline (Python Stdlib Only)

Workflow:
1. Fetches live U.S. Google Trends RSS to detect trending search spikes.
2. Fetches official primary-source RSS feeds configured in config/sources.json
   (U.S. EIA, SEIA, DOE, NREL, etc.).
3. Ranks stories by niche relevance + Google Trends overlap and deduplicates
   against existing articles in content/articles/.
4. Generates a grounded 5W1H Markdown DRAFT using Gemini (GEMINI_API_KEY)
   or OpenAI (OPENAI_API_KEY) strictly constrained to verified primary facts.
5. Saves the file with status: "draft" and verifiedByHuman: false so a human
   editor MUST fact-check and approve it via Pull Request before it can go live.
"""

from __future__ import annotations

import argparse
import datetime as dt
import html
import json
import os
import re
import sys
import urllib.error
import urllib.request
import xml.etree.ElementTree as ET
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parent.parent
CONFIG_DIR = ROOT / "config"
ARTICLES_DIR = ROOT / "content" / "articles"
AFFILIATES_PATH = ROOT / "data" / "affiliates.json"
PR_BODY_PATH = ROOT / ".draft_pr_body.md"

USER_AGENT = "GridReadyNewsroomBot/1.0 (+https://github.com/gridready-news; ethical primary-source reader)"


def fetch_url(url: str, timeout: int = 20) -> str:
    req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return resp.read().decode("utf-8", errors="replace")


def strip_html(raw: str) -> str:
    text = html.unescape(raw or "")
    text = re.sub(r"<script[\s\S]*?</script>", " ", text, flags=re.IGNORECASE)
    text = re.sub(r"<style[\s\S]*?</style>", " ", text, flags=re.IGNORECASE)
    text = re.sub(r"<[^>]+>", " ", text)
    return re.sub(r"\s+", " ", text).strip()


def slugify(text: str) -> str:
    slug = re.sub(r"[^a-z0-9]+", "-", text.lower()).strip("-")
    return slug[:72].rstrip("-") or "untitled-story"


def parse_rss_or_atom(xml_text: str) -> list[dict[str, str]]:
    items: list[dict[str, str]] = []
    try:
        root = ET.fromstring(xml_text)
    except ET.ParseError:
        return items

    # RSS 2.0 <item>
    for item in root.findall(".//item"):
        title = (item.findtext("title") or "").strip()
        link = (item.findtext("link") or "").strip()
        desc = strip_html(item.findtext("description") or "")
        pub_date = (item.findtext("pubDate") or "").strip()
        if title and link:
            items.append({"title": title, "link": link, "description": desc, "pubDate": pub_date})

    # Atom <entry>
    if not items:
        ns = {"atom": "http://www.w3.org/2005/Atom"}
        for entry in root.findall(".//atom:entry", ns):
            title = (entry.findtext("atom:title", namespaces=ns) or "").strip()
            link_el = entry.find("atom:link", ns)
            link = (link_el.attrib.get("href", "") if link_el is not None else "").strip()
            desc = strip_html(
                entry.findtext("atom:summary", namespaces=ns)
                or entry.findtext("atom:content", namespaces=ns)
                or ""
            )
            pub_date = (
                entry.findtext("atom:updated", namespaces=ns)
                or entry.findtext("atom:published", namespaces=ns)
                or ""
            ).strip()
            if title and link:
                items.append({"title": title, "link": link, "description": desc, "pubDate": pub_date})

    return items


def fetch_google_trends(url: str) -> list[str]:
    try:
        xml_text = fetch_url(url)
        root = ET.fromstring(xml_text)
        return [
            (item.findtext("title") or "").strip()
            for item in root.findall(".//item")
            if (item.findtext("title") or "").strip()
        ]
    except Exception as exc:
        print(f"[WARN] Could not fetch Google Trends RSS ({exc}). Continuing with primary feeds.", file=sys.stderr)
        return []


def existing_urls_and_slugs() -> tuple[set[str], set[str]]:
    urls: set[str] = set()
    slugs: set[str] = set()
    if not ARTICLES_DIR.exists():
        return urls, slugs
    for md_file in ARTICLES_DIR.glob("*.md"):
        slugs.add(md_file.stem)
        text = md_file.read_text(encoding="utf-8", errors="replace")
        for match in re.findall(r"https?://[^\s\"')>]+", text):
            urls.add(match.rstrip("/"))
    return urls, slugs


def score_candidate(item: dict[str, Any], niche_keywords: list[str], trends: list[str]) -> tuple[int, list[str]]:
    haystack = f"{item['title']} {item['description']}".lower()
    matched: list[str] = []
    score = 0

    for kw in niche_keywords:
        if kw.lower() in haystack:
            score += 3
            matched.append(kw)

    for trend in trends:
        t_low = trend.lower()
        if len(t_low) >= 4 and t_low in haystack:
            score += 10
            matched.append(f"TREND:{trend}")

    return score, matched


def discover_gemini_flash_models(api_key: str) -> list[str]:
    """Query the Gemini API for active Flash models supporting generateContent."""
    try:
        req = urllib.request.Request(
            "https://generativelanguage.googleapis.com/v1beta/models",
            headers={"x-goog-api-key": api_key},
        )
        with urllib.request.urlopen(req, timeout=20) as resp:
            data = json.loads(resp.read().decode("utf-8"))
        found: list[str] = []
        for m in data.get("models", []):
            name = m.get("name", "").removeprefix("models/")
            methods = m.get("supportedGenerationMethods", [])
            if "generateContent" in methods and "flash" in name.lower() and "tts" not in name.lower() and "live" not in name.lower() and "image" not in name.lower():
                found.append(name)
        return sorted(found, reverse=True)
    except Exception:
        return []


def extract_json_object(raw_text: str) -> dict[str, Any]:
    cleaned = raw_text.strip()
    cleaned = re.sub(r"^```(?:json)?\s*", "", cleaned)
    cleaned = re.sub(r"\s*```$", "", cleaned)
    return json.loads(cleaned)


def call_gemini(prompt: str, api_key: str) -> dict[str, Any]:
    preferred = os.environ.get("GEMINI_MODEL", "").strip()
    candidates = [preferred] if preferred else [
        "gemini-3.5-flash-lite",
        "gemini-3.6-flash",
        "gemini-3.8-flash",
    ]
    payload = {
        "contents": [{"parts": [{"text": prompt}]}],
        "generationConfig": {
            "responseMimeType": "application/json",
        },
    }
    body_bytes = json.dumps(payload).encode("utf-8")

    tried: list[str] = []
    last_err: Exception | None = None

    def try_models(model_list: list[str]) -> dict[str, Any] | None:
        nonlocal last_err
        for model in model_list:
            if not model or model in tried:
                continue
            tried.append(model)
            endpoint = f"https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent"
            req = urllib.request.Request(
                endpoint,
                data=body_bytes,
                headers={
                    "Content-Type": "application/json",
                    "x-goog-api-key": api_key,
                },
                method="POST",
            )
            try:
                print(f"Calling Gemini model: {model}")
                with urllib.request.urlopen(req, timeout=60) as resp:
                    data = json.loads(resp.read().decode("utf-8"))
                parts = data["candidates"][0]["content"]["parts"]
                text_parts = [p.get("text", "") for p in parts if not p.get("thought") and p.get("text")]
                raw_text = "\n".join(text_parts) if text_parts else parts[-1]["text"]
                return extract_json_object(raw_text)
            except urllib.error.HTTPError as exc:
                err_body = exc.read().decode("utf-8", errors="replace")
                print(f"[WARN] Gemini model {model} failed (HTTP {exc.code}): {err_body[:400]}", file=sys.stderr)
                last_err = exc
                if exc.code in (400, 404):
                    continue
                raise
        return None

    result = try_models(candidates)
    if result is not None:
        return result

    discovered = discover_gemini_flash_models(api_key)
    if discovered:
        print(f"Auto-discovered Gemini models: {', '.join(discovered[:5])}")
        result = try_models(discovered[:5])
        if result is not None:
            return result

    raise RuntimeError(f"All Gemini models failed ({', '.join(tried)}): {last_err}")

def call_openai(prompt: str, api_key: str) -> dict[str, Any]:
    model = os.environ.get("OPENAI_MODEL", "gpt-4o-mini")
    payload = {
        "model": model,
        "temperature": 0.2,
        "response_format": {"type": "json_object"},
        "messages": [
            {
                "role": "system",
                "content": "You are an ethical U.S. energy journalist. Return valid JSON only.",
            },
            {"role": "user", "content": prompt},
        ],
    }
    req = urllib.request.Request(
        "https://api.openai.com/v1/chat/completions",
        data=json.dumps(payload).encode("utf-8"),
        headers={
            "Content-Type": "application/json",
            "Authorization": f"Bearer {api_key}",
        },
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=60) as resp:
        data = json.loads(resp.read().decode("utf-8"))
    return json.loads(data["choices"][0]["message"]["content"])


def build_llm_prompt(candidate: dict[str, Any], affiliates: list[dict[str, Any]]) -> str:
    affiliate_ids = [
        f"- {a['id']}: {a['name']} ({a['bestFor']})" for a in affiliates
    ]
    return f"""
You are drafting a factual news article for GridReady, a U.S. Home Backup Power & Solar publication.

STRICT JOURNALISTIC ETHICS RULES:
1. ONLY report facts explicitly present in the PRIMARY SOURCE MATERIAL below.
2. NEVER invent quotes, statistics, dates, rebate amounts, or names. If a detail is missing from the source, explicitly omit it or list it in `factCheckItems` for the human editor to verify before publishing.
3. Use an inverted-pyramid 5W1H structure (Who, What, When, Where, Why, How).
4. Maintain a neutral, non-sensational journalistic tone (no clickbait, no hype).
5. Include at least one inline Markdown link to the primary source URL.
6. Select 1 or 2 relevant affiliate product IDs ONLY if home backup power is genuinely relevant to the story; otherwise return an empty array.

PRIMARY SOURCE MATERIAL:
- Source Organization: {candidate['sourceName']}
- Trust Level: {candidate['trustLevel']}
- Source URL: {candidate['link']}
- Published Date: {candidate['pubDate']}
- Source Headline: {candidate['title']}
- Source Excerpt: {candidate['description'][:2500]}
- Matched Topic/Trend Signals: {', '.join(candidate['matchedSignals'])}

AVAILABLE AFFILIATE PRODUCT IDS:
{chr(10).join(affiliate_ids)}

RETURN STRICT JSON with these exact keys:
{{
  "title": "Clear, factual AP-style headline (max 95 chars)",
  "summary": "1-2 sentence deck summarizing the core 5W1H takeaway (max 200 chars)",
  "category": "grid-outages" | "solar-policy" | "gear-releases",
  "keywords": ["3 to 5 concise U.S. SEO keywords"],
  "affiliateProducts": ["0 to 2 valid IDs from list above"],
  "bodyMarkdown": "350-550 word 5W1H Markdown article with ## subheadings, bullet points where helpful, and inline source link(s). Do NOT include an H1 title.",
  "factCheckItems": ["3 to 5 specific dates, figures, or claims the human editor MUST double-check against the source URL before setting verifiedByHuman: true"]
}}
""".strip()


def yaml_escape(val: str) -> str:
    return val.replace("\\", "\\\\").replace('"', '\\"').replace("\n", " ").strip()


def write_draft_markdown(
    draft: dict[str, Any], candidate: dict[str, Any], default_author: str
) -> Path:
    now_iso = dt.datetime.now(dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    date_prefix = dt.datetime.now(dt.timezone.utc).strftime("%Y-%m-%d")
    slug = f"{slugify(draft['title'])}-{date_prefix}"
    category = draft.get("category", candidate["category"])
    if category not in {"grid-outages", "solar-policy", "gear-releases"}:
        category = candidate["category"]

    hero_map = {
        "grid-outages": "/assets/images/grid-demand-chart.svg",
        "solar-policy": "/assets/images/solar-home-battery.jpg",
        "gear-releases": "/assets/images/backup-sizing-diagram.svg",
    }
    hero_image = hero_map.get(category, "/assets/images/solar-home-battery.jpg")

    keywords_yaml = "\n".join(f'  - "{yaml_escape(k)}"' for k in draft.get("keywords", [])[:5])
    aff_yaml = "\n".join(f'  - "{yaml_escape(p)}"' for p in draft.get("affiliateProducts", [])[:2])
    aff_block = f"affiliateProducts:\n{aff_yaml}" if aff_yaml else "affiliateProducts:"

    md = f"""---
title: "{yaml_escape(draft['title'])}"
slug: "{slug}"
type: "article"
category: "{category}"
status: "draft"
verifiedByHuman: false
aiAssisted: true
publishedAt: "{now_iso}"
updatedAt: "{now_iso}"
author: "{yaml_escape(default_author)}"
summary: "{yaml_escape(draft['summary'])}"
heroImage: "{hero_image}"
heroAlt: "{yaml_escape(draft['title'])}"
heroCaption: "Editor: replace with a verified/licensed photo or chart caption before publishing."
keywords:
{keywords_yaml}
sources:
  - title: "{yaml_escape(candidate['sourceName'] + ' — ' + candidate['title'])}"
    url: "{candidate['link']}"
{aff_block}
---

{draft['bodyMarkdown'].strip()}
"""

    ARTICLES_DIR.mkdir(parents=True, exist_ok=True)
    out_path = ARTICLES_DIR / f"{slug}.md"
    out_path.write_text(md, encoding="utf-8")

    checklist = "\n".join(f"- [ ] Verify: {item}" for item in draft.get("factCheckItems", []))
    pr_body = f"""## Editorial Review Required (Human-in-the-Loop Gate)

This draft was generated from a verified primary source by `scripts/fetch_and_draft.py`.
**It will NOT publish to the live site until a human editor completes verification.**

### Primary Source
- **Organization:** {candidate['sourceName']} (`{candidate['trustLevel']}`)
- **Source URL:** {candidate['link']}
- **Matched Signals:** {', '.join(candidate['matchedSignals']) or 'Primary feed'}
- **Draft File:** `content/articles/{slug}.md`

### Fact-Check Checklist (Required Before Merging)
{checklist}
- [ ] Confirm all numbers, dates, and entity names match the primary source URL above
- [ ] Add at least 1–2 sentences of original homeowner context or analysis
- [ ] Verify hero image & caption rights
- [ ] Change frontmatter `status: "draft"` → `status: "published"` and `verifiedByHuman: false` → `verifiedByHuman: true`
"""
    PR_BODY_PATH.write_text(pr_body, encoding="utf-8")
    return out_path


def main() -> int:
    parser = argparse.ArgumentParser(description="GridReady 5W1H Primary-Source Draft Generator")
    parser.add_argument("--dry-run", action="store_true", help="Fetch & rank stories without calling LLM or writing files")
    parser.add_argument("--max-drafts", type=int, default=1, help="Maximum number of draft articles to generate per run")
    args = parser.parse_args()

    site_cfg = json.loads((CONFIG_DIR / "site.json").read_text(encoding="utf-8"))
    sources_cfg = json.loads((CONFIG_DIR / "sources.json").read_text(encoding="utf-8"))
    affiliates = json.loads(AFFILIATES_PATH.read_text(encoding="utf-8"))

    trends = fetch_google_trends(sources_cfg["googleTrendsRss"])
    print(f"Fetched {len(trends)} live U.S. Google Trends entries.")

    existing_urls, _ = existing_urls_and_slugs()
    candidates: list[dict[str, Any]] = []

    for feed in sources_cfg["primaryFeeds"]:
        try:
            xml_text = fetch_url(feed["url"])
            entries = parse_rss_or_atom(xml_text)
        except Exception as exc:
            print(f"[WARN] Feed failed ({feed['id']}): {exc}", file=sys.stderr)
            continue

        for entry in entries[:15]:
            clean_link = entry["link"].rstrip("/")
            if clean_link in existing_urls:
                continue
            score, matched = score_candidate(entry, sources_cfg["nicheKeywords"], trends)
            if score > 0:
                candidates.append(
                    {
                        **entry,
                        "sourceName": feed["name"],
                        "category": feed["category"],
                        "trustLevel": feed["trustLevel"],
                        "score": score,
                        "matchedSignals": matched,
                    }
                )

    candidates.sort(key=lambda c: c["score"], reverse=True)
    print(f"Found {len(candidates)} relevant new primary-source candidates.")

    if not candidates:
        print("No new matching stories found today.")
        return 0

    if args.dry_run:
        print("\nTop 5 Candidates (Dry Run):")
        for idx, c in enumerate(candidates[:5], start=1):
            print(f"  {idx}. [score={c['score']}] {c['title']}")
            print(f"     Source: {c['sourceName']} | {c['link']}")
            print(f"     Signals: {', '.join(c['matchedSignals'][:6])}")
        return 0

    gemini_key = os.environ.get("GEMINI_API_KEY", "").strip()
    openai_key = os.environ.get("OPENAI_API_KEY", "").strip()
    if not gemini_key and not openai_key:
        print("ERROR: Set GEMINI_API_KEY or OPENAI_API_KEY to generate drafts (or use --dry-run).", file=sys.stderr)
        return 1

    created = 0
    for candidate in candidates[: args.max_drafts]:
        prompt = build_llm_prompt(candidate, affiliates)
        print(f"Drafting 5W1H article from: {candidate['title']} ({candidate['sourceName']})")
        draft = call_gemini(prompt, gemini_key) if gemini_key else call_openai(prompt, openai_key)
        out_path = write_draft_markdown(draft, candidate, site_cfg["defaultAuthor"]["name"])
        print(f"Saved draft -> {out_path.relative_to(ROOT)}")
        created += 1

    print(f"Done. Generated {created} human-review draft(s).")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
