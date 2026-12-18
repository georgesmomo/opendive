"""Plain text window used as the input target on the Windows / macOS runners (the xterm of the Linux
sandbox). Whatever is typed into it is mirrored, UTF-8, into the file given with --out, so the
harness can compare it byte for byte with what the app was asked to type.

  python target_window.py --title "OpenDive E2E target" --out typed.txt --geometry 600x400+40+200
"""
import argparse
import tkinter as tk

ap = argparse.ArgumentParser()
ap.add_argument("--title", required=True)
ap.add_argument("--out", required=True)
ap.add_argument("--geometry", default="600x400+40+200")
a = ap.parse_args()

root = tk.Tk()
root.title(a.title)
root.geometry(a.geometry)
text = tk.Text(root, font=("Courier", 16), wrap="word")
text.pack(fill="both", expand=True)
last = [None]


def mirror() -> None:
    v = text.get("1.0", "end-1c")
    if v != last[0]:
        with open(a.out, "w", encoding="utf-8", newline="\n") as f:
            f.write(v)
        last[0] = v
    root.after(150, mirror)


def raise_once() -> None:
    root.lift()
    root.attributes("-topmost", True)
    root.after(300, lambda: root.attributes("-topmost", False))
    root.focus_force()
    text.focus_set()


root.after(200, raise_once)
root.after(150, mirror)
root.mainloop()
