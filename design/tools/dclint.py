#!/usr/bin/env python3
"""Static checker for Design Component artboards (.dc.html) in the Desert Gang canvas.

Usage: python3 dclint.py FILE [FILE ...]
Prints ERROR / WARN lines per file and exits 1 if any ERROR was found.
It cannot render anything; it catches the silent-failure mistakes of the format.
"""
import html
import json
import os
import re
import sys
from html.parser import HTMLParser

CANVAS = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'mockups', 'canvas.json')
VOID = {'area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'source', 'track', 'wbr'}
HOLE_OK = re.compile(r"^\s*(\$?[A-Za-z_][\w$]*(\.[\w$]+)*|true|false|null|-?\d+(\.\d+)?)\s*$")
EMOJI = re.compile('[\U0001F300-\U0001FAFF☀-➿\U0001F000-\U0001F2FF]')
ALLOWED_HTTP = ('https://fonts.googleapis.com', 'https://fonts.gstatic.com', 'http://www.w3.org/2000/svg')


def load_boards():
    try:
        return json.load(open(CANVAS))['boards']
    except Exception:
        return {}


class TagChecker(HTMLParser):
    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.stack = []
        self.errors = []
        self.buttons = []
        self.cur_btn = None

    def handle_starttag(self, tag, attrs):
        a = dict(attrs)
        if tag in ('button', 'a'):
            self.cur_btn = {'tag': tag, 'label': a.get('aria-label'), 'text': '', 'line': self.getpos()[0], 'depth': len(self.stack)}
            self.buttons.append(self.cur_btn)
        if tag == 'img' and 'alt' not in a:
            self.errors.append(('WARN', self.getpos()[0], '<img> without alt (use alt="" for decoration)'))
        if tag == 'button' and 'type' not in a:
            self.errors.append(('WARN', self.getpos()[0], '<button> without type="button"'))
        if tag not in VOID:
            self.stack.append((tag, self.getpos()[0]))

    def handle_startendtag(self, tag, attrs):
        if tag not in VOID:
            self.errors.append(('ERROR', self.getpos()[0], f'self-closing <{tag} .../> — write <{tag}></{tag}>'))
        self.handle_starttag(tag, attrs)
        if tag not in VOID and self.stack and self.stack[-1][0] == tag:
            self.stack.pop()

    def handle_endtag(self, tag):
        if tag in VOID:
            return
        if not self.stack:
            self.errors.append(('ERROR', self.getpos()[0], f'stray </{tag}>'))
            return
        if self.stack[-1][0] == tag:
            self.stack.pop()
        else:
            names = [t for t, _ in self.stack]
            if tag in names:
                while self.stack and self.stack[-1][0] != tag:
                    t, ln = self.stack.pop()
                    self.errors.append(('ERROR', ln, f'<{t}> opened here is never closed (closed by </{tag}> at line {self.getpos()[0]})'))
                self.stack.pop()
            else:
                self.errors.append(('ERROR', self.getpos()[0], f'</{tag}> does not match open <{self.stack[-1][0]}>'))
        if self.cur_btn and tag == self.cur_btn['tag'] and len(self.stack) == self.cur_btn['depth']:
            self.cur_btn = None

    def handle_data(self, data):
        if self.cur_btn is not None:
            self.cur_btn['text'] += data


def lint(path, boards):
    out = []
    src = open(path, encoding='utf-8').read()
    name = os.path.basename(path)

    def E(msg, line=0):
        out.append(('ERROR', line, msg))

    def W(msg, line=0):
        out.append(('WARN', line, msg))

    if '<script src="./support.js"></script>' not in src:
        E('missing the exact head line <script src="./support.js"></script>')
    if src.count('<x-dc>') != 1 or src.count('</x-dc>') != 1:
        E('need exactly one <x-dc> ... </x-dc>')
    if '<helmet>' not in src:
        W('no <helmet>')
    m = re.search(r"<script type=\"text/x-dc\" data-dc-script data-props='(.*?)'>(.*?)</script>", src, re.S)
    if not m:
        E('missing <script type="text/x-dc" data-dc-script data-props=\'...\'> block (single-quoted data-props)')
        props, script = {}, ''
    else:
        raw, script = m.group(1), m.group(2)
        try:
            props = json.loads(html.unescape(raw))
        except Exception as ex:
            E(f'data-props is not valid JSON after entity decoding: {ex}')
            props = {}
        if 'class Component extends DCLogic' not in script:
            E('script must define class Component extends DCLogic')
        for bad in ('innerHTML', 'appendChild', 'document.', 'import ', 'export ', 'keydown', 'fetch('):
            if bad in script:
                E(f'script uses forbidden "{bad}" (UI must be markup; no network; no global key handlers)')
        if 'renderVals' not in script:
            E('script has no renderVals()')
    pv = props.get('$preview') if isinstance(props, dict) else None
    fill = boards.get(name, {}).get('expand') == 'fill'
    if not pv:
        E('data-props lacks $preview {width,height}')
    elif fill:
        rm = re.search(r'<x-dc>.*?</helmet>\s*<div style="([^"]*)"', src, re.S)
        if rm and re.search(r'(?<![-\w])width:\s*\d+px', rm.group(1)):
            E('this board is a PAGE (expand: fill): the root must not have a px width')
    else:
        rm = re.search(r'<x-dc>.*?</helmet>\s*<div style="([^"]*)"', src, re.S)
        if rm:
            st = rm.group(1)
            wm = re.search(r'(?<![-\w])width:\s*(\d+)px', st)
            hm = re.search(r'(?<![-\w])height:\s*(\d+)px', st)
            if not wm or not hm:
                W('root <div> should have fixed px width and height equal to $preview')
            elif int(wm.group(1)) != pv.get('width') or int(hm.group(1)) != pv.get('height'):
                E(f'root size {wm.group(1)}x{hm.group(1)} != $preview {pv.get("width")}x{pv.get("height")}')
        else:
            W('could not find the root <div style=...> right after </helmet>')

    body = src.split('<x-dc>', 1)[-1].split('</x-dc>', 1)[0]
    for hm_ in re.finditer(r'\{\{(.*?)\}\}', body, re.S):
        inner = hm_.group(1)
        if not HOLE_OK.match(inner):
            ln = body[:hm_.start()].count('\n') + src.split('<x-dc>', 1)[0].count('\n') + 1
            E(f'hole is not a dotted lookup: {{{{{inner.strip()}}}}}', ln)
    script_names = set(re.findall(r'([A-Za-z_$][\w$]*)\s*[:,(]', script)) | set(re.findall(r'\b([A-Za-z_$][\w$]*)\s*\}', script))
    loop_vars = set(re.findall(r'<sc-for[^>]*\bas="([A-Za-z_$][\w$]*)"', body))
    for root in sorted(set(re.findall(r'\{\{\s*([A-Za-z_$][\w$]*)', body))):
        if root in ('true', 'false', 'null', '$index') or root in loop_vars:
            continue
        if root not in script_names and root not in script:
            W(f'hole root "{root}" never appears in the script — is it returned by renderVals()?')
    for tag in re.finditer(r'<sc-for\b([^>]*)>', body):
        a = tag.group(1)
        if 'list="{{' not in a or ' as="' not in a:
            E('<sc-for> needs list="{{ ... }}" and as="name"')
        if 'hint-placeholder-count=' not in a:
            E('<sc-for> missing hint-placeholder-count')
    for tag in re.finditer(r'<sc-if\b([^>]*)>', body):
        a = tag.group(1)
        if 'value="{{' not in a:
            E('<sc-if> needs value="{{ ... }}"')
        if 'hint-placeholder-val=' not in a:
            E('<sc-if> missing hint-placeholder-val')
    for um in re.finditer(r'\s([a-zA-Z][\w:-]*)=([^"\'\s>][^\s>]*)', body):
        ln = body[:um.start()].count('\n') + 1
        E(f'unquoted attribute {um.group(1)}={um.group(2)[:20]} (body line {ln})')
    if 'data:' in body and re.search(r'(src|href)="data:', body):
        E('data: URI used — upload images as assets and use /_blob/ urls')
    for st in re.finditer(r'style="([^"]*)"', body):
        if 'url(' in st.group(1):
            E('url(...) inside an inline style — put it in a <helmet><style> rule or use <img>')
    for u in re.finditer(r'https?://[^\s"\'<>)]+', src):
        if not u.group(0).startswith(ALLOWED_HTTP):
            W(f'external URL {u.group(0)[:60]} — only Google Fonts and /_blob/ assets load; links open a new tab')
    for lk in re.finditer(r'href="([^"#][^"]*)"', body):
        h = lk.group(1)
        if h.startswith(('https://', 'http://', 'mailto:', 'tel:', '{{')):
            continue
        if h.endswith('.dc.html'):
            if boards and h.lstrip('/') not in boards:
                E(f'link to {h} which is not an artboard in canvas.json')
        else:
            W(f'href="{h}" is neither an artboard link nor an external url')
    for bl in re.findall(r'/_blob/([0-9a-f]+)', body):
        if len(bl) != 32:
            E(f'/_blob/ id looks wrong: {bl}')
    emo = sorted(set(EMOJI.findall(body)))
    if emo:
        W('emoji present ' + ' '.join(emo) + ' — fine only as CONTENT (category emoji, chat reactions); never as UI icons')
    if re.search(r'\b9:41\b', body):
        W('"9:41" — do not draw a fake status bar')
    hl = re.search(r'<helmet>(.*?)</helmet>', src, re.S)
    if hl:
        lines = [l for l in hl.group(1).splitlines() if l.strip() and 'fonts.googleapis' not in l and 'url(' not in l]
        if len(lines) > 27:
            W(f'<helmet> has {len(lines)} lines; keep it under ~25 besides fonts')
    tc = TagChecker()
    try:
        tc.feed(body)
        tc.close()
    except Exception as ex:
        E(f'HTML parse failed: {ex}')
    out.extend(tc.errors)
    for t, ln in tc.stack:
        out.append(('ERROR', ln, f'<{t}> never closed'))
    for b in tc.buttons:
        if not (b['text'] or '').strip() and not b['label']:
            out.append(('ERROR', b['line'], f'icon-only <{b["tag"]}> without aria-label'))
    nested = re.findall(r'<a\b[^>]*>(?:(?!</a>).)*<button\b', body, re.S)
    if nested:
        E('a <button> inside an <a> swallows the link click — style the <a> as the button')
    # A hole renders as its own node: inside a flex container, "Pay {{ x }}" splits into two
    # flex items and the space between them collapses ("Pay$25"). Wrap the run in a <span>.
    for m in re.finditer(r'<(\w[\w-]*)\s[^>]*?style="([^"]*)"[^>]*>([^<]*)<', body):
        if not re.search(r'display:\s*(inline-)?flex', m.group(2)) or '{{' not in m.group(3):
            continue
        outside = re.sub(r'\{\{.*?\}\}', '\x00', m.group(3))
        if re.search(r'\S\s+\x00|\x00\s+\S', outside):
            E(f'text and a hole share a flex container, so the space between them collapses: {m.group(3).strip()[:60]!r} — wrap it in a <span>',
              body.count('\n', 0, m.start()) + 1)
    return out, (pv or {}), len(src)


def main():
    boards = load_boards()
    bad = False
    for p in sys.argv[1:]:
        res, pv, size = lint(p, boards)
        errs = [r for r in res if r[0] == 'ERROR']
        warns = [r for r in res if r[0] == 'WARN']
        bad = bad or bool(errs)
        print(f'== {os.path.basename(p)}  {pv.get("width")}x{pv.get("height")}  {size} chars  errors={len(errs)} warnings={len(warns)}')
        for lvl, ln, msg in sorted(res, key=lambda r: (r[0] != 'ERROR', r[1])):
            print(f'  {lvl}' + (f' (line {ln})' if ln else '') + f': {msg}')
    sys.exit(1 if bad else 0)


if __name__ == '__main__':
    main()
