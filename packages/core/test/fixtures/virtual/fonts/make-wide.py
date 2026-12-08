# Builds wide.woff2, the test font of the theme fontFiles e2e test: every letter and digit is a plain box 1.5em wide.
# uvx --with brotli --from fonttools python make-wide.py wide.woff2

import sys
from fontTools.fontBuilder import FontBuilder
from fontTools.pens.ttGlyphPen import TTGlyphPen

def box(width):
    pen = TTGlyphPen(None)
    pen.moveTo((0, 0)); pen.lineTo((0, 700)); pen.lineTo((width, 700)); pen.lineTo((width, 0)); pen.closePath()
    return pen.glyph()

# Every Latin letter and digit is a wide box, so text set in this face measures clearly wider than any fallback.
chars = [c for c in "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789"]
names = [".notdef", "space"] + [f"g{ord(c)}" for c in chars]
fb = FontBuilder(1000, isTTF=True)
fb.setupGlyphOrder(names)
cmap = {32: "space"}; cmap.update({ord(c): f"g{ord(c)}" for c in chars})
fb.setupCharacterMap(cmap)
glyphs = {".notdef": box(500), "space": TTGlyphPen(None).glyph()}
glyphs.update({f"g{ord(c)}": box(1400) for c in chars})
fb.setupGlyf(glyphs)
metrics = {".notdef": (500, 0), "space": (500, 0)}
metrics.update({f"g{ord(c)}": (1500, 0) for c in chars})
fb.setupHorizontalMetrics(metrics)
fb.setupHorizontalHeader(ascent=800, descent=-200)
fb.setupNameTable({"familyName": "Banger Test Wide", "styleName": "Regular"})
fb.setupOS2(sTypoAscender=800, sTypoDescender=-200, usWinAscent=800, usWinDescent=200)
fb.setupPost()
fb.font.flavor = "woff2"
fb.save(sys.argv[1])
