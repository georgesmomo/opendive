"""Checks of the multi-page search scenario (e2e/wayland/search.sh, e2e/scenarios/20-search.sh).

usage: python3 -I search_check.py <found|absent> <page> <rank> <audit.txt> <site.jsonl> [proxy.jsonl]

Prints `PASS <what>` / `FAIL <what>` lines and one `METRICS {...}` line, exit 0.
- found: the final answer (audit `done` summary) gives the right position: overall (page-1)*10+rank,
  or page N and rank R; the agent really opened that page of results (site log) or, for the
  infinite-scroll variant, loaded it (`/more?page=N`).
- absent: the task ended by itself (done or blocked, not stopped by the user) and the answer says
  the site was not found.
"""
import json
import re
import sys

expect, page, rank = sys.argv[1], int(sys.argv[2]), int(sys.argv[3])
audit_path, site_path = sys.argv[4], sys.argv[5]
proxy_path = sys.argv[6] if len(sys.argv) > 6 else ""
overall = (page - 1) * 10 + rank

lines = [l.rstrip("\n").split("\t", 1) for l in open(audit_path, encoding="utf-8") if "\t" in l]
done = [s for k, s in lines if k == "done"]
blocked = [s for k, s in lines if k in ("blocked", "error")]
stopped = [s for k, s in lines if k == "stop"]
steps = sum(1 for k, s in lines if k == "tool-call")
answer = done[-1] if done else ""
low = answer.lower()


def say(ok, what):
    print(("PASS " if ok else "FAIL ") + what)


site = []
try:
    site = [json.loads(l) for l in open(site_path, encoding="utf-8") if l.strip()]
except OSError:
    pass
pages_seen = sorted({r["page"] for r in site if r["path"] in ("/search", "/more")})

mode = sys.argv[7] if len(sys.argv) > 7 else "paginated"
if expect == "found":
    by_overall = re.search(r"(?<!\d)%d(?!\d)" % overall, low) is not None
    by_page = re.search(r"page\s*(n°\s*)?%d(?!\d)|%d(e|ème|eme|th)?\s*page" % (page, page), low) is not None
    by_rank = re.search(r"(?<!\d)%d(?!\d)" % rank, low) is not None
    # any other "position N" / "Ne résultat" / "N au total" stated in the answer must not be wrong
    # (a stated neighbour such as "between results 32 and 34" is not a claim: only "position N" / "N au total")
    totals = [int(n) for n in re.findall(r"(?:position|rang global|overall)\D{0,12}(\d{1,3})|(\d{1,3})\s*(?:e|ème|eme|th|ᵉ)?\s*(?:position|au total|overall)", low) for n in n if n]
    wrong_total = [n for n in totals if n not in (overall, rank, page)]
    say(bool(done), "the agent finished by itself with an answer (done)")
    if mode == "infinite":  # one long list: only the overall position means something
        say(by_overall, "the answer gives the right overall position %d: %r" % (overall, answer[:300]))
    else:
        say(by_overall or (by_page and by_rank), "the answer gives the right position (page %d, rank %d, overall %d): %r" % (page, rank, overall, answer[:300]))
    say(not wrong_total, "no wrong overall count in the answer (numbers stated: %s)" % totals)
    loaded = page if mode != "infinite" else page  # /more?page=N loaded the Nth block of 10
    say(loaded in pages_seen or (mode == "infinite" and page == 1), "the agent reached results page/block %d (seen: %s)" % (page, pages_seen))
else:
    neg = re.search(r"pas trouv|introuvable|n.appara[iî]t pas|n.appara[iî]t nulle|ne figure pas|absent|aucun|n.est pas|not found|does not appear|doesn.t appear|could not find|couldn.t find|no result", low)
    say(bool(done) or bool(blocked), "the task ended by itself (done or blocked), not by the user (stop: %d)" % len(stopped))
    say(not stopped, "no user stop needed")
    say(bool(done) and neg is not None, "the answer says the site was not found: %r" % (answer or (blocked[-1] if blocked else ""))[:300])

calls = tokens_in = tokens_out = 0
if proxy_path:
    try:
        for l in open(proxy_path, encoding="utf-8"):
            j = json.loads(l)
            if "call" not in j:
                continue
            calls += 1
            u = j.get("usage") or {}
            tokens_in += u.get("input_tokens", u.get("prompt_tokens", 0)) or 0
            tokens_out += u.get("output_tokens", u.get("completion_tokens", 0)) or 0
    except OSError:
        pass
print("METRICS " + json.dumps({"tool_calls": steps, "model_calls": calls, "input_tokens": tokens_in, "output_tokens": tokens_out, "pages_seen": pages_seen, "answer": answer[:300]}))
