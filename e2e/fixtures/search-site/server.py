#!/usr/bin/env python3
"""Tiny offline "search engine" for the multi-page agent scenarios (no external service).

    python3 -I e2e/fixtures/search-site/server.py --port 18960 --log out/site.jsonl \
        [--mode paginated|infinite|consent] [--target example-target.test] [--page 4 --rank 3] [--absent]

- `/` : home page with a search box (GET /search?q=...).
- `/search?q=...&page=N` : 10 results per page, 8 pages, "Next page" / "Previous page" links and
  page numbers at the bottom. Every result shows its title (a link), its address as text (like
  real engines do) and a snippet. The target domain is result `rank` of page `page`
  (overall position (page-1)*10+rank) unless `--absent`.
- mode `infinite`: the results page has no pagination; scrolling to the bottom appends the next 10
  results (fetched from /more?page=N) until all 80 are shown.
- mode `consent`: a full-window "Before you continue" overlay with "Reject all" / "Accept all"
  covers the results until one is clicked (stored in a cookie).
- Every request is appended to `--log` as one JSON line: {"path", "page", "q", "at"}; the scenario
  uses it to check which pages the agent really opened.
"""
import argparse
import html
import json
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, quote_plus, urlparse

PER_PAGE = 10
PAGES = 8
WORDS = [
    "trail", "lake", "summit", "forest", "valley", "river", "guide", "map", "weather", "camp",
    "family", "loop", "ridge", "meadow", "spring", "autumn", "views", "parking", "difficulty", "route",
]
DOMAINS = [
    "alpine-notes", "trailhub", "outdoor-wiki", "hikers-daily", "mountain-mag", "lakeside-blog",
    "walk-planner", "nature-portal", "summit-reports", "green-paths", "terrain-info", "valley-news",
]


def args():
    p = argparse.ArgumentParser()
    p.add_argument("--port", type=int, default=18960)
    p.add_argument("--log", default="")
    p.add_argument("--mode", default="paginated", choices=["paginated", "infinite", "consent"])
    p.add_argument("--target", default="example-target.test")
    p.add_argument("--page", type=int, default=4)
    p.add_argument("--rank", type=int, default=3)
    p.add_argument("--absent", action="store_true")
    return p.parse_args()


A = args()
TARGET_POS = None if A.absent else (A.page - 1) * PER_PAGE + A.rank


def result(pos, q):
    """(title, address, snippet) of the result at overall position pos (1-based), deterministic."""
    if pos == TARGET_POS:
        return (
            f"{q.title()} - complete guide and photos",
            f"https://www.{A.target}/guides/{quote_plus(q)}",
            f"Everything about {q}: itineraries, difficulty and the best season, by {A.target}.",
        )
    d = DOMAINS[(pos * 7) % len(DOMAINS)]
    w1, w2, w3 = WORDS[pos % 20], WORDS[(pos * 3) % 20], WORDS[(pos * 11) % 20]
    return (
        f"{q.title()}: {w1} and {w2} ({pos})",
        f"https://{d}.example/{w1}/{w3}-{pos}",
        f"A page about {q} with notes on the {w1}, the {w2} and the {w3}. Updated recently.",
    )


STYLE = """
body{font-family:sans-serif;margin:0;background:#fff;color:#202124}
header{padding:18px 40px;border-bottom:1px solid #ddd;display:flex;gap:16px;align-items:center}
header b{font-size:22px;color:#1a55c4}
input[type=text]{font-size:18px;padding:8px 12px;width:480px}
main{padding:10px 40px 40px 180px;max-width:760px}
.r{margin:26px 0 34px}
.r cite{display:block;color:#3c6e3c;font-style:normal;font-size:14px}
.r a{font-size:20px;color:#1a0dab;text-decoration:none}
.r p{margin:6px 0;color:#4d5156;font-size:14px;line-height:1.5}
nav{margin:40px 0;font-size:18px;display:flex;gap:18px}
nav a{color:#1a0dab}
#consent{position:fixed;inset:0;background:rgba(0,0,0,.55);display:flex;align-items:center;justify-content:center}
#consent div{background:#fff;padding:30px 40px;max-width:520px;border-radius:8px}
#consent button{font-size:18px;margin:16px 12px 0 0;padding:8px 18px}
"""


def page_html(title, body, extra=""):
    return (
        "<!doctype html><html lang=en><head><meta charset=utf-8>"
        f"<title>{html.escape(title)}</title><style>{STYLE}</style></head><body>{body}{extra}</body></html>"
    )


def header(q=""):
    return (
        '<header><b>FindIt</b><form action="/search" method="get" role="search">'
        f'<input type="text" name="q" aria-label="Search" value="{html.escape(q)}" autofocus> '
        '<button type="submit">Search</button></form></header>'
    )


def results_block(q, first, count):
    out = []
    for pos in range(first, first + count):
        if pos > PER_PAGE * PAGES:
            break
        t, url, snip = result(pos, q)
        out.append(
            f'<div class="r"><cite>{html.escape(url)}</cite>'
            f'<a href="{html.escape(url)}">{html.escape(t)}</a><p>{html.escape(snip)}</p></div>'
        )
    return "".join(out)


def search_page(q, page, mode, consented):
    if mode == "infinite":
        body = header(q) + f'<main><p>About {PER_PAGE * PAGES} results</p><div id="list">{results_block(q, 1, PER_PAGE)}</div>'
        body += '<p id="more">Loading more results...</p></main>'
        script = (
            "<script>let next=2,busy=false;const q=" + json.dumps(q) + ";"
            "addEventListener('scroll',async()=>{if(busy||next>" + str(PAGES) + ")return;"
            "if(innerHeight+scrollY<document.body.scrollHeight-300)return;busy=true;"
            "const r=await fetch('/more?page='+next+'&q='+encodeURIComponent(q));"
            "document.getElementById('list').insertAdjacentHTML('beforeend',await r.text());next++;busy=false;"
            "if(next>" + str(PAGES) + ")document.getElementById('more').textContent='No more results.';});</script>"
        )
        return page_html(f"{q} - FindIt", body, script)
    first = (page - 1) * PER_PAGE + 1
    nav = ['<nav aria-label="Pages">']
    if page > 1:
        nav.append(f'<a href="/search?q={quote_plus(q)}&page={page - 1}">Previous page</a>')
    for n in range(1, PAGES + 1):
        nav.append(f"<span>{n}</span>" if n == page else f'<a href="/search?q={quote_plus(q)}&page={n}">{n}</a>')
    if page < PAGES:
        nav.append(f'<a href="/search?q={quote_plus(q)}&page={page + 1}">Next page</a>')
    nav.append("</nav>")
    body = header(q) + f"<main><p>Page {page} of about {PER_PAGE * PAGES} results</p>"
    body += results_block(q, first, PER_PAGE) + "".join(nav) + "</main>"
    extra = ""
    if mode == "consent" and not consented:
        extra = (
            '<div id="consent" role="dialog" aria-label="Before you continue"><div><h2>Before you continue</h2>'
            "<p>We use cookies to remember your settings. Choose an option to continue to the results.</p>"
            '<button onclick="ok()">Reject all</button><button onclick="ok()">Accept all</button></div></div>'
            "<script>function ok(){document.cookie='consent=1;path=/';document.getElementById('consent').remove();}</script>"
        )
    return page_html(f"{q} - FindIt (page {page})", body, extra)


class H(BaseHTTPRequestHandler):
    def log_message(self, *a):  # quiet
        pass

    def send(self, code, text, ctype="text/html; charset=utf-8"):
        b = text.encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(b)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(b)

    def do_GET(self):
        u = urlparse(self.path)
        qs = parse_qs(u.query)
        q = (qs.get("q") or [""])[0].strip()
        try:
            page = max(1, min(PAGES, int((qs.get("page") or ["1"])[0])))
        except ValueError:
            page = 1
        if A.log and u.path != "/favicon.ico":
            with open(A.log, "a", encoding="utf-8") as f:
                f.write(json.dumps({"path": u.path, "page": page, "q": q, "at": time.time()}) + "\n")
        if u.path == "/":
            return self.send(200, page_html("FindIt", header() + "<main><p>Type a query and press Enter.</p></main>"))
        if u.path == "/search":
            if not q:
                return self.send(200, page_html("FindIt", header() + "<main><p>Empty query.</p></main>"))
            consented = "consent=1" in (self.headers.get("Cookie") or "")
            return self.send(200, search_page(q, page, A.mode, consented))
        if u.path == "/more":
            return self.send(200, results_block(q, (page - 1) * PER_PAGE + 1, PER_PAGE))
        if u.path == "/answer":  # for the test harness: the expected answer
            return self.send(200, json.dumps({"position": TARGET_POS, "page": None if A.absent else A.page, "rank": None if A.absent else A.rank}), "application/json")
        return self.send(404, "not found", "text/plain")


if __name__ == "__main__":
    srv = ThreadingHTTPServer(("127.0.0.1", A.port), H)
    print(f"search site on http://127.0.0.1:{A.port}/ mode={A.mode} target={'absent' if A.absent else TARGET_POS}", flush=True)
    srv.serve_forever()
