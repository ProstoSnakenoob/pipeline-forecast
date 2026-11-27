"""Render frames.json from tools/sim.mjs into a contact sheet (dev aid, approximate text)."""
import json, sys
from PIL import Image, ImageDraw, ImageFont

S = 8
frames = json.load(open(sys.argv[1]))
font = ImageFont.load_default(size=7)
cols = 2
rows = (len(frames) + cols - 1) // cols
W, H = 72 * S, 16 * S
sheet = Image.new("RGB", (cols * (W + 16), rows * (H + 28)), (30, 30, 30))
sd = ImageDraw.Draw(sheet)

def rgba(c):
    c = c.lstrip("#")
    return tuple(int(c[i:i+2], 16) for i in (0, 2, 4, 6))

for n, f in enumerate(frames):
    img = Image.new("RGB", (72, 16), (0, 0, 0))
    d = ImageDraw.Draw(img, "RGBA")
    texts = []
    for e in sorted(f["elements"], key=lambda e: e["id"]):
        if e["type"] == "rectangle":
            w, h = e["width"], e["height"]; x, y = e["x"], e["y"]
            if e.get("align") == "top_right": x = x - w + 1
            if e.get("fill") == "solid":
                d.rectangle([x, y, x + w - 1, y + h - 1], fill=rgba(e["fill_colors"][0]))
            bw = e.get("border_width", 0)
            if bw:
                d.rectangle([x, y, x + w - 1, y + h - 1], outline=rgba(e["border_color"]), width=bw)
        else:
            texts.append(e)
    big = img.resize((W, H), Image.NEAREST)
    bd = ImageDraw.Draw(big)
    for e in texts:
        x, y = e["x"] * S, (e["y"] + 1) * S  # small font: capitals start ~2 rows below y
        t = e["text"]
        w = bd.textlength(t, font=font)
        if e.get("align") == "top_right": x -= w
        bd.text((x, y), t, font=font, fill=rgba(e["color"]))
    ox, oy = (n % cols) * (W + 16) + 8, (n // cols) * (H + 28) + 18
    sheet.paste(big, (ox, oy))
    sd.text((ox, oy - 14), f"t={f['t']/1000:.2f}s", fill=(200, 200, 200))
sheet.save(sys.argv[2])
