"""Prepare bouquet photos for the cards.

Usage:  python3 tools/prep_photos.py fog=path/to/photo1.jpg peach=path/to/photo2.jpg ...
Ids: fog (Лиловый туман), peach (Персиковый вечер), midnight (Розовая полночь),
     rain (Сад после дождя), tender (Тихая нежность), fireflies (Светлячки).
Each photo is centre-cropped to 4:5, resized to 1000x1250 and saved as assets/photos/<id>.jpg.
Then run: node tools/build.mjs
"""
import os, sys
from PIL import Image, ImageOps

IDS = {"fog", "peach", "midnight", "rain", "tender", "fireflies"}
OUT = os.path.join(os.path.dirname(__file__), "..", "assets", "photos")
os.makedirs(OUT, exist_ok=True)
for arg in sys.argv[1:]:
    pid, _, path = arg.partition("=")
    if pid not in IDS or not path:
        sys.exit(f"bad argument {arg!r}; expected one of {sorted(IDS)}=<file>")
    im = ImageOps.exif_transpose(Image.open(path)).convert("RGB")
    im = ImageOps.fit(im, (1000, 1250), Image.LANCZOS, centering=(0.5, 0.45))
    dst = os.path.join(OUT, f"{pid}.jpg")
    im.save(dst, quality=84, optimize=True, progressive=True)
    print(pid, "->", dst, os.path.getsize(dst) // 1024, "KB")
