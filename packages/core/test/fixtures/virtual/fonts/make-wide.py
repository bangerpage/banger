# Builds the box fonts of the e2e tests: every letter and digit is a plain box of one advance width.
# wide.woff2 (theme fontFiles, 1.5em):  uvx --with brotli --from fonttools python make-wide.py wide.woff2
# narrow.woff2 (roadmap labels, 0.2em): uvx --with brotli --from fonttools python make-wide.py narrow.woff2 200 "Banger Test Narrow"

import sys

from fontTools.fontBuilder import FontBuilder
from fontTools.pens.ttGlyphPen import TTGlyphPen

out = sys.argv[1]
advance = int(sys.argv[2]) if len(sys.argv) > 2 else 1500
family = sys.argv[3] if len(sys.argv) > 3 else "Banger Test Wide"

def box(width):
    pen = TTGlyphPen(None)
    pen.moveTo((0, 0)); pen.lineTo((0, 700)); pen.lineTo((width, 700)); pen.lineTo((width, 0)); pen.closePath()
    return pen.glyph()

# Every Latin letter and digit is a box of the same advance, so text set in this face measures clearly wider (or narrower) than any fallback.
chars = [c for c in "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789"]
names = [".notdef", "space"] + [f"g{ord(c)}" for c in chars]
fb = FontBuilder(1000, isTTF=True)
fb.setupGlyphOrder(names)
cmap = {32: "space"}; cmap.update({ord(c): f"g{ord(c)}" for c in chars})
fb.setupCharacterMap(cmap)
glyphs = {".notdef": box(500), "space": TTGlyphPen(None).glyph()}
glyphs.update({f"g{ord(c)}": box(advance - 100) for c in chars})
fb.setupGlyf(glyphs)
metrics = {".notdef": (500, 0), "space": (500, 0)}
metrics.update({f"g{ord(c)}": (advance, 0) for c in chars})
fb.setupHorizontalMetrics(metrics)
fb.setupHorizontalHeader(ascent=800, descent=-200)
fb.setupNameTable({"familyName": family, "styleName": "Regular"})
fb.setupOS2(sTypoAscender=800, sTypoDescender=-200, usWinAscent=800, usWinDescent=200)
fb.setupPost()
fb.font.flavor = "woff2"
fb.save(out)
