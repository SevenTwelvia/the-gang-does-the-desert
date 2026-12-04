#!/usr/bin/env python3
"""Crop rendered artboards out of emulator page screenshots. Usage: crop.py <run_dir> <out_dir> [title ...]"""
import json, os, sys, html
from PIL import Image
run, outdir = sys.argv[1], sys.argv[2]
want = set(sys.argv[3:])
idx = json.load(open(os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'mockups', 'canvas.json')))
proj = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'mockups')
title_of = {}
for f in idx['boards']:
    s = open(os.path.join(proj, f), encoding='utf-8').read()
    i = s.find('<title>'); j = s.find('</title>')
    title_of[html.unescape(s[i + 7:j])] = f
os.makedirs(outdir, exist_ok=True)
for p in json.load(open(os.path.join(run, 'boxes.json'))):
    im = Image.open(p['shot']).convert('RGB')
    for bd in p['boards']:
        f = title_of.get(bd['title'])
        if not f or (want and f not in want and bd['title'] not in want):
            continue
        b = bd['b']
        c = im.crop((max(0, int(b['x'])), max(0, int(b['y'])), min(im.width, int(b['x'] + b['width'])), min(im.height, int(b['y'] + b['height']))))
        w = idx['boards'][f]['w']
        if abs(c.width - w) > 3:
            c = c.resize((w, round(c.height * w / c.width)), Image.LANCZOS)
        c.save(os.path.join(outdir, f.replace('.dc.html', '.png')))
        sh = bd['sh']
        print(f, c.size, 'OVERFLOW' if sh[0] > sh[2] + 2 else '')
