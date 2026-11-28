#!/usr/bin/env python3
"""Contact sheet of first photos to spot OEM twins (same device, different brand/price).

tiles.txt lines (from ozx.tilesTxt): <sku> <price> <delivery> <reviews> <far 0|1> <path after ir.ozone.ru/s3/>
  price is a plain integer, delivery has spaces replaced by '_'. Old 5-field lines (no far flag) still work.
  far = 1 when delivery reads 'С <date>' (long route, usually a seller abroad): shown in red.
Usage (needs Pillow from user site-packages, so no -I/-s): python3 tools/contact_sheet.py "<search>/data/tiles.txt" out.jpg [cols]
Each cell is labelled: index, sku, price, delivery. Read the sheet, then map index -> sku.
Single-SKU mode (read infographics before handing them to an agent):
  python3 tools/contact_sheet.py --sku "<search>/data/<sku>" out.jpg [cols=2]  -> big cells, ~900 px each.
"""
import io, sys, urllib.request, concurrent.futures as cf
from PIL import Image, ImageDraw, ImageFont

if sys.argv[1] == '--sku':
    import glob, os
    folder, out = sys.argv[2], sys.argv[3]
    cols = int(sys.argv[4]) if len(sys.argv) > 4 else 2
    files = sorted(glob.glob(os.path.join(folder, 'd*.jpg'))) or sorted(glob.glob(os.path.join(folder, 'g*.jpg')))
    CW = 900
    ims = [Image.open(f).convert('RGB') for f in files]
    for im in ims: im.thumbnail((CW, CW * 2))
    rh = [max(im.height for im in ims[i:i + cols]) for i in range(0, len(ims), cols)]
    sheet = Image.new('RGB', (cols * CW, sum(rh)), 'white'); y = 0
    for ri, i in enumerate(range(0, len(ims), cols)):
        for c, im in enumerate(ims[i:i + cols]): sheet.paste(im, (c * CW, y))
        y += rh[ri]
    sheet.save(out, quality=82); print(out, len(ims), 'images'); sys.exit()
src, out = sys.argv[1], sys.argv[2]
cols = int(sys.argv[3]) if len(sys.argv) > 3 else 8
rows = [l.split() for l in open(src, encoding='utf-8') if l.strip()]
rows = [r[:4] + ['0'] + r[4:] if len(r) == 5 else r for r in rows]  # old format without the far flag
W, H, LBL = 220, 260, 34

def thumb(r):
    bucket, f = r[5].rsplit('/', 1)
    url = f'https://ir.ozone.ru/s3/{bucket}/wc250/{f}'
    try:
        data = urllib.request.urlopen(urllib.request.Request(url, headers={'User-Agent': 'Mozilla/5.0'}), timeout=30).read()
        im = Image.open(io.BytesIO(data)).convert('RGB'); im.thumbnail((W, H - LBL)); return im
    except Exception:
        return Image.new('RGB', (W, H - LBL), 'grey')

with cf.ThreadPoolExecutor(8) as ex:
    ims = list(ex.map(thumb, rows))
n = len(rows); nr = (n + cols - 1) // cols
sheet = Image.new('RGB', (cols * W, nr * H), 'white'); d = ImageDraw.Draw(sheet)
try:
    font = ImageFont.truetype('/System/Library/Fonts/Supplemental/Arial.ttf', 13)
except Exception:
    font = ImageFont.load_default()
for i, (r, im) in enumerate(zip(rows, ims)):
    x, y = (i % cols) * W, (i // cols) * H
    sheet.paste(im, (x + (W - im.width) // 2, y))
    d.text((x + 3, y + H - LBL + 2), f'#{i} {r[0]}', fill='black', font=font)
    d.text((x + 3, y + H - LBL + 17), f'{r[1]} RUB  {r[2].replace("_", " ")}', fill='red' if r[4] == '1' else 'black', font=font)
sheet.save(out, quality=80)
print(out, n, 'cells')
