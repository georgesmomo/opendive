"""Print the visible windows whose title contains a text, and save a screenshot (CI evidence).

  python e2e/cross-os/snap.py <title text> <screenshot.png>
"""
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import desk  # noqa: E402

wins = desk.windows(sys.argv[1])
print("windows:", [w.title for w in wins])
print("screenshot:", desk.screenshot(sys.argv[2]), desk.image_stats(sys.argv[2]))
sys.exit(0 if wins else 1)
