#!/usr/bin/env python3
"""Download Ozon card images listed in images.txt into <data>/<sku>/.

images.txt lines (from ozx.imagesTxt):  <sku> d0=<path after ir.ozone.ru/s3/> g0=<...> ...
(g = gallery, d = images from the rich description).
Usage:  python3 -I tools/fetch_images.py "<search folder>/data" [--size 1200] [--only d]
The Ozon CDN resizes on the fly: /s3/<bucket>/wc<size>/<file>.  Identical images (same bytes)
are kept once per SKU. Bad lines are skipped and reported.
"""
import hashlib, os, re, sys, urllib.request, concurrent.futures as cf

data = sys.argv[1]
arg = lambda k, d: sys.argv[sys.argv.index(k) + 1] if k in sys.argv else d
size, only = arg('--size', '1200'), arg('--only', 'gd')
SKU, NAME, PATH = re.compile(r'^\d{3,15}$'), re.compile(r'^[gd]\d{1,3}$'), re.compile(r'^[\w.-]+(/[\w.-]+)+\.(jpe?g|png|webp)$', re.I)

jobs, bad = [], []
for n, line in enumerate(open(os.path.join(data, 'images.txt'), encoding='utf-8'), 1):
    parts = line.split()
    if not parts:
        continue
    if not SKU.match(parts[0]):
        bad.append(f'line {n}: bad sku'); continue
    sku = parts[0]
    for p in parts[1:]:
        name, _, path = p.partition('=')
        if not (NAME.match(name) and PATH.match(path)) or name[0] not in only:
            if not (NAME.match(name) and PATH.match(path)):
                bad.append(f'line {n}: bad item {p[:40]}')
            continue
        bucket, fname = path.rsplit('/', 1)
        jobs.append((sku, f'https://ir.ozone.ru/s3/{bucket}/wc{size}/{fname}', os.path.join(data, sku, name + '.jpg')))


def get(job):
    sku, url, dest = job
    if os.path.exists(dest):
        return sku, dest, 'skip'
    os.makedirs(os.path.dirname(dest), exist_ok=True)
    try:
        req = urllib.request.Request(url, headers={'User-Agent': 'Mozilla/5.0'})
        with urllib.request.urlopen(req, timeout=30) as r:
            if not r.headers.get('Content-Type', '').startswith('image/'):
                return sku, dest, 'ERR not an image ' + url
            body = r.read()
        tmp = dest + '.part'
        with open(tmp, 'wb') as f:
            f.write(body)
        os.replace(tmp, dest)  # atomic: no half-written files survive a crash
        return sku, dest, 'ok'
    except Exception as e:
        return sku, dest, f'ERR {url} {e}'


with cf.ThreadPoolExecutor(6) as ex:
    res = list(ex.map(get, jobs))

seen, dups = {}, 0  # drop byte-identical duplicates within a SKU
for sku, dest, st in res:
    if st.startswith('ERR') or not os.path.exists(dest):
        continue
    h = (sku, hashlib.md5(open(dest, 'rb').read()).hexdigest())
    if h in seen:
        os.remove(dest); dups += 1
    else:
        seen[h] = dest

errs = [st for _, _, st in res if st.startswith('ERR')]
print(f'{len(jobs)} files, {dups} duplicates removed, {len(errs)} errors, {len(bad)} bad items')
for e in (errs + bad)[:8]:
    print(e)
