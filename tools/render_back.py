"""Render the back-display (160x80) elements of frames.json from tools/sim.mjs (dev aid, approximate text)."""
import json, sys
from PIL import Image, ImageDraw, ImageFont

S = 5
frames = json.load(open(sys.argv[1]))
font = ImageFont.load_default(size=7)
big = ImageFont.load_default(size=13)
W, H = 160 * S, 80 * S
cols = 2
rows = (len(frames) + cols - 1) // cols
sheet = Image.new("RGB", (cols * (W + 16), rows * (H + 28)), (30, 30, 30))
sd = ImageDraw.Draw(sheet)

def rgba(c):
    c = c.lstrip("#")
    return tuple(int(c[i:i+2], 16) for i in (0, 2, 4, 6))

for n, f in enumerate(frames):
    img = Image.new("RGB", (W, H), (0, 0, 0))
    d = ImageDraw.Draw(img, "RGBA")
    for e in f["elements"]:
        if e.get("display") != "back":
            continue
        if e["type"] == "rectangle":
            x, y, w, h = e["x"] * S, e["y"] * S, e["width"] * S, e["height"] * S
            if e.get("fill") == "solid":
                d.rectangle([x, y, x + w - 1, y + h - 1], fill=rgba(e["fill_colors"][0]))
            if e.get("border_width"):
                d.rectangle([x, y, x + w - 1, y + h - 1], outline=rgba(e["border_color"]), width=e["border_width"] * S)
        else:
            fnt = big if e.get("font") == "large" else font
            x, y = e["x"] * S, (e["y"] + 1) * S
            w = d.textlength(e["text"], font=fnt)
            if e.get("align") == "top_right": x -= w
            d.text((x, y), e["text"], font=fnt, fill=rgba(e["color"]))
    ox, oy = (n % cols) * (W + 16) + 8, (n // cols) * (H + 28) + 18
    sheet.paste(img, (ox, oy))
    sd.text((ox, oy - 14), f"t={f['t']/1000:.2f}s", fill=(200, 200, 200))
sheet.save(sys.argv[2])
