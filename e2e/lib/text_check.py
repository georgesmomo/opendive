"""Tolerant transcript checks for the voice scenarios.

usage: python3 -I text_check.py "<text>" <alternatives> [<alternatives> ...]
Each argument after the text is a group of `|`-separated alternatives ("douze|12"); every group
must match (case, accents and punctuation ignored, whole words or digits). Exit 1 when a group is
missing or when the text contains Hangul / kana / CJK ideographs (the "Korean transcript" bug).
Prints the reason on failure.
"""
import re
import sys
import unicodedata

text = sys.argv[1]
groups = sys.argv[2:]

if re.search("[ᄀ-ᇿ぀-ヿ㄰-㆏㐀-鿿가-힯]", text):
    print("contains Hangul/kana/CJK characters")
    sys.exit(1)


def fold(s):
    s = unicodedata.normalize("NFKD", s.lower())
    s = "".join(c for c in s if not unicodedata.combining(c))
    return " " + re.sub(r"[^a-z0-9]+", " ", s).strip() + " "


t = fold(text)
for g in groups:
    alts = [fold(a).strip() for a in g.split("|") if a.strip()]
    if not any((" %s " % a) in t for a in alts):
        print("missing one of: %s" % g)
        sys.exit(1)
sys.exit(0)
