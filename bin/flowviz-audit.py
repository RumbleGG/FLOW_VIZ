#!/usr/bin/env python3
"""flowviz audit — measure a report or a drawing against the standard. Exit 1 on any OVER or FAIL.

    flowviz audit <file>.html [--browser] [--json]

Every cap that can be read from the file is measured here, with no browser: the report caps from the
markup, the drawing caps from each spec. Then the author checks — unfilled slots (compared against the
templates' own words), paste safety of every command block, fragile verdict regexes, and the drawing
spec's ids, references, vocabulary and grid. Layout caps (screens at rest, crossings, labels shrunk to
fit), the two gestures (every peek whole, every box's click opening its drawer) and every connection
label readable with Labels or Timings on need a browser: --browser runs headless Chrome on ?audit=1
and reads the panel back.
"""
import argparse
import html
import html.parser
import json
import os
import re
import shutil
import signal
import subprocess
import sys
import tempfile
import time

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
TEMPLATE = os.path.join(ROOT, 'template')
VOID = {'area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'param', 'source',
        'track', 'wbr'}

# ── a small DOM ──────────────────────────────────────────────────────────────


class El:
    def __init__(self, tag, attrs, parent):
        self.tag, self.attrs, self.parent, self.kids = tag, dict(attrs), parent, []

    @property
    def cls(self):
        return (self.attrs.get('class') or '').split()

    def has(self, c):
        return c in self.cls

    def walk(self):
        for k in self.kids:
            if isinstance(k, El):
                yield k
                yield from k.walk()

    def find(self, pred):
        return [e for e in self.walk() if pred(e)]

    def first(self, pred):
        for e in self.walk():
            if pred(e):
                return e
        return None

    def text(self):
        parts = []

        def go(n):
            for k in n.kids:
                if isinstance(k, str):
                    parts.append(k)
                elif k.tag not in ('script', 'style', 'template'):
                    parts.append(' ')
                    go(k)
                    parts.append(' ')
        go(self)
        return ' '.join(''.join(parts).split())

    def raw(self):
        return ''.join(k if isinstance(k, str) else k.raw() for k in self.kids)

    def inside(self, pred):
        p = self.parent
        while p is not None:
            if pred(p):
                return True
            p = p.parent
        return False


class Tree(html.parser.HTMLParser):
    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.root = El('#root', {}, None)
        self.cur = self.root

    def handle_starttag(self, tag, attrs):
        el = El(tag, attrs, self.cur)
        self.cur.kids.append(el)
        if tag not in VOID:
            self.cur = el

    def handle_startendtag(self, tag, attrs):
        self.cur.kids.append(El(tag, attrs, self.cur))

    def handle_endtag(self, tag):
        n = self.cur
        while n is not None and n.tag != tag:
            n = n.parent
        if n is not None and n.parent is not None:
            self.cur = n.parent

    def handle_data(self, data):
        self.cur.kids.append(data)


def parse(text):
    t = Tree()
    t.feed(text)
    t.close()
    return t.root


def cls(*names):
    return lambda e: all(e.has(n) for n in names)


def words(s):
    return len((s or '').split())


def sentences_over_one(s):
    s = (s or '').strip()
    s = re.sub(r'[.!?]$', '', s)
    return bool(re.search(r'[.!?]\s', s))


# ── the verb heuristic ───────────────────────────────────────────────────────
VERBS = set('''
accept add allow answer apply arrive ask audit avoid become begin block break bring build call carry cause
change check choose clear close collect come commit compare complete confirm connect contain continue cost
create cut decide define delete deliver depend deploy describe draw drop enable end ensure explain expose fail
fall fetch fill find finish fit fix flow follow force get give go grow handle happen hit hold hide improve
include increase keep know land last lead leave let lift limit list live load lock lose make matter mean meet
merge miss move need open own pass pay place point prevent print prove publish pull push put reach read
receive reduce refuse release remove render repeat replace report require reset resolve respond rest restore
return reuse rewrite route run save say scale scaffold see send serve set settle show shrink sit skip slow sort
split stamp start stay stop store survive swap sync take talk tell test think throw time touch track travel
trigger trust try turn understand update use validate verify wait walk want warn win work wrap write
die hang crash stall leak lag spike reject deny cross succeed recover retry restart rotate expire rise
climb double halve beat cover ship roll speak drain queue land time-out break-even outgrow undo redo
stick drift slip overflow underflow corrupt duplicate deliver bounce
'''.split())
AUX = set('''
is are was were be been being am has have had do does did can could will would shall should may might must
isn't aren't wasn't weren't don't doesn't didn't can't won't cannot shouldn't wouldn't couldn't
'''.split())
IRREGULAR = set('''
ran went got took made found broke built sent held kept left lost met paid read said set shut sold spent
stood told thought won wrote came gave knew became began brought bought caught chose fell fought grew hit led
let rose saw shook shot shrank sat split spread stuck struck threw woke rebuilt overwrote undid
'''.split())


def has_verb(title):
    for raw in (title or '').split():
        w = raw.strip('.,:;!?()[]"\'`')
        # identifiers and acronyms are names, not verbs: FLOW_VIZ, STO, JWT, v0.6
        if not w or '_' in w or any(c.isdigit() for c in w) or (w.isupper() and len(w) > 1):
            continue
        w = w.lower()
        if not re.match(r"^[a-z][a-z'-]*$", w):
            continue
        if w in AUX or w in VERBS or w in IRREGULAR:
            return True
        stems = [w[:-1] if w.endswith('s') else None, w[:-2] if w.endswith('es') else None,
                 w[:-3] + 'y' if w.endswith('ies') else None, w[:-2] if w.endswith('ed') else None,
                 w[:-1] if w.endswith('ed') else None, w[:-3] if w.endswith('ing') else None,
                 w[:-3] + 'e' if w.endswith('ing') else None,
                 w[:-3] if re.search(r'(.)\1ed$', w) else None]
        if any(s in VERBS for s in stems if s):
            return True
    return False


# ── the report ───────────────────────────────────────────────────────────────
class Audit:
    def __init__(self):
        self.rows = []      # (section, label, actual, cap, status)

    def cap(self, section, label, actual, cap, ok):
        self.rows.append((section, label, str(actual), cap, 'ok' if ok else 'OVER'))

    def check(self, section, label, problems):
        self.rows.append((section, label, str(len(problems)), '0', 'ok' if not problems else 'FAIL'))
        for p in problems[:8]:
            self.rows.append((section, '  ' + p, '', '', 'why'))
        if len(problems) > 8:
            self.rows.append((section, '  … %d more' % (len(problems) - 8), '', '', 'why'))

    def unmeasured(self, section, label, how):
        self.rows.append((section, label, '', how, '--'))

    def note(self, section, label, detail):
        self.rows.append((section, label, detail, '', 'note'))

    def failed(self):
        return any(r[4] in ('OVER', 'FAIL') for r in self.rows)


def report_caps(a, doc):
    S = 'report'
    card = doc.first(cls('card'))
    h1 = card.first(lambda e: e.tag == 'h1') if card else None
    title = h1.text() if h1 else ''
    a.cap(S, 'title chars', len(title), '≤ 70', 0 < len(title) <= 70)
    a.cap(S, 'title contains a verb', 'yes' if has_verb(title) else 'no', 'a claim', has_verb(title))

    def slot(name):
        e = doc.first(lambda e: e.attrs.get('data-slot') == name)
        return e.text() if e else ''
    a.cap(S, 'verdict words', words(slot('verdict')), '≤ 50', words(slot('verdict')) <= 50)
    a.cap(S, 'so-what words', words(slot('sowhat')), '≤ 30', words(slot('sowhat')) <= 30)
    vit = doc.first(cls('vitals'))
    tiles = [k for k in vit.kids if isinstance(k, El)] if vit else []
    a.cap(S, 'vital tiles', len(tiles), '≤ 5', len(tiles) <= 5)
    nxt = card.first(cls('next')) if card else None
    items = nxt.find(lambda e: e.tag == 'li') if nxt else []
    a.cap(S, 'next items', len(items), '≤ 4', len(items) <= 4)
    longest = max([words(i.text()) for i in items] or [0])
    a.cap(S, 'longest next item (words)', longest, '≤ 14', longest <= 14)
    untagged = [i for i in items if not i.first(cls('badge'))]
    a.cap(S, 'untagged next items', len(untagged), '0', not untagged)

    spine = doc.first(cls('spine'))
    dias = spine.find(lambda e: e.has('dia') or e.has('mermaid') or e.has('fv-drawing')) if spine else []
    a.cap(S, 'diagrams in the spine', len(dias), '= 1', len(dias) == 1)
    detail_checks(a, doc, spine)

    rows = doc.find(lambda e: e.tag == 'details' and e.has('row'))
    a.cap(S, 'rows', len(rows), '≤ 6', len(rows) <= 6)
    summ = [r.first(lambda e: e.tag == 'summary') for r in rows]
    cl = [s.first(cls('cl')) for s in summ if s]
    longest = max([words(c.text()) for c in cl if c] or [0])
    a.cap(S, 'longest row summary (words)', longest, '≤ 14', longest <= 14)
    opened = [r for r in rows if 'open' in r.attrs]
    a.cap(S, 'rows open at load', len(opened), '≤ 1', len(opened) <= 1)
    secs = doc.find(lambda e: e.tag == 'h2' and e.has('sec'))
    a.cap(S, 'section headers', len(secs), '≤ 3', len(secs) <= 3)
    longest = max([words(h.text()) for h in secs] or [0])
    a.cap(S, 'longest section header (words)', longest, '≤ 4', longest <= 4)
    order = {id(e): i for i, e in enumerate(doc.walk())}
    first = order[id(secs[0])] if secs else None
    before = [r for r in rows if first is None or order[id(r)] < first]
    a.cap(S, 'rows before the first header', len(before), '0', not before)
    nokind = [r for r in rows if r.attrs.get('data-kind') not in ROW_KINDS]
    a.cap(S, 'rows with no kind', len(nokind), '0', not nokind)

    steps = doc.find(lambda e: e.tag == 'li' and e.has('step'))
    ds = [s.first(cls('ds')) for s in steps]
    longest = max([words(d.text()) for d in ds if d] or [0])
    a.cap(S, 'longest step sentence (words)', longest, '≤ 20', longest <= 20)
    multi = [s.attrs.get('data-step') for s, d in zip(steps, ds) if d and sentences_over_one(d.text())]
    a.cap(S, 'multi-sentence steps', len(multi), '0', not multi)
    norisk = [s for s in steps if s.attrs.get('data-risk') not in ('ro', 'w')]
    a.cap(S, 'steps with no risk tag', len(norisk), '0', not norisk)
    nogate = [s for s in steps if s.attrs.get('data-risk') == 'w' and not s.first(cls('ack'))]
    a.cap(S, 'write steps with no gate', len(nogate), '0', not nogate)

    rest = (words(card.text() if card else '') + sum(words(s.text()) for s in summ if s)
            + sum(words(h.text()) for h in secs))
    a.cap(S, 'words at rest', rest, '≤ 350', rest <= 350)
    a.unmeasured(S, 'screens at rest', 'needs layout: --browser')



def is_detail(e):
    """The detail slot: a div.detail that is a child of <body>, like the spine (SPEC §1.2c)."""
    return e.tag == 'div' and e.has('detail') and e.parent is not None and e.parent.tag == 'body'


def detail_checks(a, doc, spine):
    """Optional. Where a detail slot exists it holds exactly one drawing and sits directly under the
    spine; a report without one audits exactly as before."""
    dets = doc.find(is_detail)
    if not dets:
        return
    S = 'report'
    a.cap(S, 'detail slots', len(dets), '≤ 1', len(dets) <= 1)
    figs = dets[0].find(lambda e: e.tag == 'figure' and e.has('fv-drawing'))
    other = dets[0].find(lambda e: e.has('dia') or e.has('mermaid'))
    a.cap(S, 'drawings in the detail', len(figs), '= 1', len(figs) == 1 and not other)
    sib = None
    if spine is not None and spine.parent is not None:
        kids = [k for k in spine.parent.kids if isinstance(k, El)]
        i = kids.index(spine)
        sib = kids[i + 1] if i + 1 < len(kids) else None
    under = sib is dets[0]
    a.cap(S, 'detail directly under the spine', 'yes' if under else 'no', 'yes', under)


def results_checks(a, doc):
    """A Results section, once the human has run the playbook: first on the page, an outcome,
    a claim, a summary, one drawing that marks where it passed or failed, next actions, and one
    gated step that archives the finished work."""
    res = doc.find(lambda e: e.tag == 'section' and e.has('results'))
    if not res:
        return
    S = 'results'
    if len(res) > 1:
        a.check(S, 'one Results section', ['this report has %d; keep one and edit it' % len(res)])
    r = res[0]
    order = {id(e): i for i, e in enumerate(doc.walk())}
    card = doc.first(cls('card'))
    ahead = card is None or order[id(r)] < order[id(card)]
    a.cap(S, 'results come before the card', 'yes' if ahead else 'no', 'first', ahead)
    outcome = r.attrs.get('data-outcome')
    a.cap(S, 'outcome', outcome or 'none', 'pass|fail|blocked|inconclusive', outcome in OUTCOMES)
    chip = r.first(cls('chip'))
    a.cap(S, 'outcome chip', 'yes' if chip else 'no', 'present', chip is not None)
    h2 = r.first(lambda e: e.tag == 'h2')
    title = h2.text() if h2 else ''
    a.cap(S, 'claim chars', len(title), '≤ 70', 0 < len(title) <= 70)
    a.cap(S, 'claim contains a verb', 'yes' if has_verb(title) else 'no', 'a claim', has_verb(title))
    summ = r.first(lambda e: e.attrs.get('data-slot') == 'summary')
    a.cap(S, 'summary words', words(summ.text() if summ else ''), '≤ 50', 0 < words(summ.text() if summ else '') <= 50)
    figs = r.find(lambda e: e.tag == 'figure' and e.has('fv-drawing'))
    a.cap(S, 'diagrams', len(figs), '= 1', len(figs) == 1)
    marks = []
    if figs:
        sc = figs[0].first(lambda e: e.tag == 'script' and e.attrs.get('type') == 'application/json')
        try:
            spec = json.loads(sc.raw() if sc else '')
            things = (spec.get('nodes') or []) + (spec.get('edges') or []) + \
                [st for f in spec.get('flows') or [] for st in f.get('steps') or []]
            marks = [x.get('result') for x in things if x.get('result') or x.get('fail')]
            marks = ['fail' if m is True else m for m in marks]
        except (json.JSONDecodeError, TypeError, AttributeError):
            marks = []
    a.cap(S, 'diagram marks a result', len(marks), '≥ 1', len(marks) >= 1)
    fits = {'pass': 'fail' not in marks and 'error' not in marks, 'fail': 'fail' in marks,
            'blocked': 'error' in marks, 'inconclusive': True}.get(outcome, True)
    a.cap(S, 'diagram agrees with the outcome', 'yes' if fits else 'no', 'yes', fits)
    nxt = r.first(cls('next'))
    items = nxt.find(lambda e: e.tag == 'li') if nxt else []
    a.cap(S, 'next items', len(items), '1 to 4', 1 <= len(items) <= 4)
    longest = max([words(i.text()) for i in items] or [0])
    a.cap(S, 'longest next item (words)', longest, '≤ 14', longest <= 14)
    untagged = [i for i in items if not i.first(cls('badge'))]
    a.cap(S, 'untagged next items', len(untagged), '0', not untagged)
    arch = r.find(lambda e: e.tag == 'li' and e.has('step') and 'data-archive' in e.attrs)
    gated = [x for x in arch if x.attrs.get('data-risk') == 'w' and x.first(cls('ack'))]
    a.cap(S, 'archive step, gated', len(gated), '= 1', len(arch) == 1 and len(gated) == 1)
    top = r.first(cls('top'))
    ds = [x.first(cls('ds')) for x in arch]
    rest = (words(top.text() if top else '') + words(title) + words(summ.text() if summ else '')
            + sum(words(i.text()) for i in items) + sum(words(d.text()) for d in ds if d))
    a.cap(S, 'words at rest', rest, '≤ 150', rest <= 150)
    a.unmeasured(S, 'results screens', 'needs layout: --browser')

# ── drawings ─────────────────────────────────────────────────────────────────
KINDS = {'client', 'edge', 'service', 'data', 'stream', 'external', 'threat'}
RESULTS = {'pass', 'fail', 'error'}
OUTCOMES = {'pass', 'fail', 'blocked', 'inconclusive'}
ROW_READ = {'context', 'finding', 'record'}
ROW_ACT = {'investigation', 'test', 'change', 'rollback'}
ROW_KINDS = ROW_READ | ROW_ACT | {'decision'}
MODES = {'sync', 'async'}
TONES = {'neutral', 'sync', 'async', 'ext', 'data', 'svc'}
TAGS = {'tl', 'tr', 'bl', 'br'}
ROUTES = {'h', 'v', 'hvh', 'vhv'}
STATUSES = ('new', 'changed', 'removed')
SHAPES = ('person', 'doc', 'gate', 'store')          # SHAPE in template/draw.js: change both
BOX_FIELDS = {'id', 'label', 'kind', 'icon', 'at', 'tech', 'peek', 'facts', 'segment', 'ghost', 'status', 'result',
              'type', 'shape', 'holds'}
ID = re.compile(r'^[a-z0-9][a-z0-9-]*$')
# The cap tiers (SPEC §2.2): every canvas, a report's spine (and Results) drawing, and a report's detail
# drawing. template/draw.js holds the same numbers in TIER: change both.
TIERS = {
    'page': {'boxes': 12, 'flows': 3, 'steps': 9},
    'spine': {'boxes': 9, 'flows': 3, 'steps': 9},
    'detail': {'boxes': 20, 'flows': 2, 'steps': 20},
}
# a marker typed into a label to say "this changed": what "status" replaced in 3.5.0
TYPED_MARK = re.compile(r'^[*+~]+\s|\s[*+~]+$|\*$|^[✱✳✶†‡•●◆◇★☆Δ±]|[✱✳✶†‡•●◆◇★☆Δ±]$'
                        r'|[(\[](?:new|changed|modified|added|removed|deleted|updated)[)\]]', re.I)
BOX_W, BOX_H = 0.36, 0.21        # half a box, in cells — the runtime's 172×56 on a 240×132 grid


def icon_names():
    path = os.path.join(TEMPLATE, 'icons.svg')
    if not os.path.exists(path):
        return None
    return set(re.findall(r'<symbol[^>]*\bid="i-([a-z0-9-]+)"', open(path, encoding='utf-8').read()))


def polyline(a, b, route):
    (ca, ra), (cb, rb) = a['at'], b['at']
    dc, dr = cb - ca, rb - ra
    kind = route or ('h' if dr == 0 else 'v' if dc == 0 else 'hvh' if abs(dc) >= abs(dr) else 'vhv')
    if kind in ('h', 'hvh'):
        s = 1 if dc > 0 else -1
        p0, p3 = (ca + s * BOX_W, ra), (cb - s * BOX_W, rb)
        if kind == 'h':
            return [p0, p3]
        mx = (p0[0] + p3[0]) / 2
        return [p0, (mx, ra), (mx, rb), p3]
    s = 1 if dr > 0 else -1
    p0, p3 = (ca, ra + s * BOX_H), (cb, rb - s * BOX_H)
    if kind == 'v':
        return [p0, p3]
    my = (p0[1] + p3[1]) / 2
    return [p0, (ca, my), (cb, my), p3]


def hits_box(pts, box):
    cx, cy = box['at']
    for (x1, y1), (x2, y2) in zip(pts, pts[1:]):
        if abs(y1 - y2) < 1e-9 and cy - BOX_H < y1 < cy + BOX_H:
            if min(x1, x2) < cx + BOX_W and max(x1, x2) > cx - BOX_W:
                return True
        if abs(x1 - x2) < 1e-9 and cx - BOX_W < x1 < cx + BOX_W:
            if min(y1, y2) < cy + BOX_H and max(y1, y2) > cy - BOX_H:
                return True
    return False


def placeholders():
    """Every string a template spec or template page carries, as matchers. A string that ends in a
    number ("Box 1") matches its whole family ("Box 7"); {{TOKENS}} match anything."""
    exact, fams, page = set(), [], []
    for name in ('report.src.html', 'drawing.src.html', 'pr.src.html'):
        path = os.path.join(TEMPLATE, name)
        if not os.path.exists(path):
            continue
        text = open(path, encoding='utf-8').read()
        for m in re.finditer(r'<script type="application/json">\n(.*?)\n</script>', text, re.S):
            for s in spec_strings(json.loads(m.group(1))):
                if '{{' in s:
                    continue
                f = re.match(r'^(.*\D)\d+$', s)
                if f:
                    fams.append(re.compile('^' + re.escape(f.group(1)) + r'\d+$'))
                else:
                    exact.add(s)
        doc = parse(text)
        # a PR helper's three section headers are the recipe's own words, kept on purpose
        doc.skip = {'section header'} if name == 'pr.src.html' else set()
        page.append(doc)
    rpath = os.path.join(TEMPLATE, 'results.src.html')
    if os.path.exists(rpath):
        rtext = open(rpath, encoding='utf-8').read()
        m = re.search(r'<!-- results-spec\n(.*?)\n-->', rtext, re.S)
        if m:
            ph = json.loads(m.group(1))
            exact.update([ph['title'], ph['lede']] + spec_strings(ph['fallback']))
        rdoc = parse(rtext)
        # the archive step ships filled in (real paths), so its words are not placeholders
        for e in rdoc.find(cls('archive')):
            e.kids = []
        page.append(rdoc)
    return exact, fams, page


def held(n):
    """What a box says it holds; anything but a list of words is spec: vocabulary's to report."""
    h = n.get('holds')
    return [x for x in h if isinstance(x, str)] if isinstance(h, list) else []


def spec_strings(spec, paths=False):
    out = []

    def add(path, v):
        if isinstance(v, str) and v.strip():
            out.append((path, v) if paths else v)
    for k in ('name', 'title', 'lede'):
        add(k, spec.get(k))
    for z in spec.get('zones') or []:
        add('zone %s label' % z.get('id'), z.get('label'))
    for n in spec.get('nodes') or []:
        for k in ('label', 'tech', 'peek'):
            add('box %s %s' % (n.get('id'), k), n.get(k))
        for f in n.get('facts') or []:
            add('box %s fact' % n.get('id'), f)
        add('box %s type' % n.get('id'), n.get('type'))
        for x in held(n):
            add('box %s holds' % n.get('id'), x)
    for e in spec.get('edges') or []:
        for k in ('label', 'ms', 'peek'):
            add('connection %s %s' % (e.get('id'), k), e.get(k))
    for fl in spec.get('flows') or []:
        for k in ('label', 'summary'):
            add('flow %s %s' % (fl.get('id'), k), fl.get(k))
        for st in fl.get('steps') or []:
            for k in ('msg', 'say'):
                add('step %s %s' % (st.get('id'), k), st.get(k))
    return out


def canvas_checks(a, S, spec, root, tier, icons, unfilled, exact, fams):
    nodes, edges, flows, zones = (spec.get(k) or [] for k in ('nodes', 'edges', 'flows', 'zones'))
    grid = spec.get('grid') or {}
    cols, rows = grid.get('cols', 0), grid.get('rows', 0)
    title, lede = spec.get('title') or '', spec.get('lede') or ''
    a.cap(S, 'title chars', len(title), '≤ 70', 0 < len(title) <= 70)
    a.cap(S, 'title contains a verb', 'yes' if has_verb(title) else 'no', 'a claim', has_verb(title))
    a.cap(S, 'lede words', words(lede), '≤ 30', words(lede) <= 30)
    a.cap(S, 'boxes', len(nodes), '≤ %d' % tier['boxes'], len(nodes) <= tier['boxes'])
    a.cap(S, 'zones', len(zones), '≤ 4', len(zones) <= 4)
    a.cap(S, 'flows', len(flows), '0 to %d' % tier['flows'], len(flows) <= tier['flows'])
    most = max([len(f.get('steps') or []) for f in flows] or [0])
    a.cap(S, 'longest flow (steps)', most, '≤ %d' % tier['steps'], most <= tier['steps'])
    says = [s.get('say') or '' for f in flows for s in f.get('steps') or []]
    a.cap(S, 'longest step (words)', max([words(s) for s in says] or [0]), '≤ 20',
          all(words(s) <= 20 for s in says))
    multi = [s for s in says if sentences_over_one(s)]
    a.cap(S, 'multi-sentence steps', len(multi), '0', not multi)
    msgs = [s.get('msg') or '' for f in flows for s in f.get('steps') or []]
    a.cap(S, 'longest step msg (chars)', max([len(m) for m in msgs] or [0]), '≤ 24', all(len(m) <= 24 for m in msgs))
    labels = [n.get('label') or '' for n in nodes]
    a.cap(S, 'longest box label (chars)', max([len(l) for l in labels] or [0]), '≤ 16', all(len(l) <= 16 for l in labels))
    techs = [n.get('tech') or '' for n in nodes]
    a.cap(S, 'longest tech (chars)', max([len(t) for t in techs] or [0]), '≤ 24', all(len(t) <= 24 for t in techs))
    elab = [e.get('label') or '' for e in edges]
    a.cap(S, 'longest connection label (chars)', max([len(l) for l in elab] or [0]), '≤ 16', all(len(l) <= 16 for l in elab))
    ems = [e.get('ms') or '' for e in edges]
    a.cap(S, 'longest connection ms (chars)', max([len(m) for m in ems] or [0]), '≤ 20', all(len(m) <= 20 for m in ems))
    peeks = [x.get('peek') or '' for x in nodes + edges]
    a.cap(S, 'longest peek (words)', max([words(p) for p in peeks] or [0]), '≤ 25', all(words(p) <= 25 for p in peeks))
    facts = [n.get('facts') or [] for n in nodes]
    a.cap(S, 'most facts on a box', max([len(f) for f in facts] or [0]), '≤ 3', all(len(f) <= 3 for f in facts))
    longf = max([len(x) for f in facts for x in f] or [0])
    a.cap(S, 'longest fact (chars)', longf, '≤ 24', longf <= 24)
    types = [n['type'] for n in nodes if isinstance(n.get('type'), str)]
    if types:
        a.cap(S, 'longest box type (chars)', max(len(t) for t in types), '≤ 16', all(len(t) <= 16 for t in types))
    holds = [held(n) for n in nodes if held(n)]
    if holds:
        a.cap(S, 'most things a box holds', max(len(h) for h in holds), '≤ 12', all(len(h) <= 12 for h in holds))
        longh = max(len(x) for h in holds for x in h)
        a.cap(S, 'longest thing held (chars)', longh, '≤ 24', longh <= 24)
    zl = max([len(z.get('label') or '') for z in zones] or [0])
    a.cap(S, 'longest zone label (chars)', zl, '≤ 28', zl <= 28)
    canvas = sum(words(l) for l in labels) + sum(words(z.get('label')) for z in zones)
    a.cap(S, 'words on canvas at rest', canvas, '≤ 60', canvas <= 60)

    # author checks on the spec
    bad_ids, refs, vocab, gridp, through = [], [], [], [], []
    seen = {}
    for kind, items in (('box', nodes), ('connection', edges), ('flow', flows), ('zone', zones)):
        for x in items:
            i = x.get('id')
            if not isinstance(i, str) or not ID.match(i):
                bad_ids.append('%s id %r is not [a-z0-9-]' % (kind, i))
            elif (kind, i) in seen:
                bad_ids.append('duplicate %s id "%s"' % (kind, i))
            seen[(kind, i)] = 1
    step_ids = [s.get('id') for f in flows for s in f.get('steps') or []]
    for i in step_ids:
        if not isinstance(i, str) or not ID.match(i):
            bad_ids.append('step id %r is not [a-z0-9-]' % (i,))
    for i in set(x for x in step_ids if step_ids.count(x) > 1):
        bad_ids.append('duplicate step id "%s"' % i)

    byid = {n.get('id'): n for n in nodes}
    pairs = set()
    for e in edges:
        for end in ('from', 'to'):
            if e.get(end) not in byid:
                refs.append('connection %s: %s "%s" is not a box' % (e.get('id'), end, e.get(end)))
        pairs.add((e.get('from'), e.get('to')))
        if e.get('mode', 'sync') not in MODES:
            vocab.append('connection %s: mode "%s"' % (e.get('id'), e.get('mode')))
        if e.get('route') and e['route'] not in ROUTES:
            vocab.append('connection %s: route "%s"' % (e.get('id'), e.get('route')))
    for x in nodes + edges + [s for f in flows for s in f.get('steps') or []]:
        if x.get('result') is not None and x.get('result') not in RESULTS:
            vocab.append('%s: result "%s" is not pass, fail or error' % (x.get('id'), x.get('result')))
    walked = set()
    for f in flows:
        for s in f.get('steps') or []:
            path = s.get('path') or []
            if len(path) < 2:
                refs.append('step %s: a path needs two boxes or more' % s.get('id'))
            for x, y in zip(path, path[1:]):
                if x not in byid or y not in byid:
                    refs.append('step %s: "%s" is not a box' % (s.get('id'), x if x not in byid else y))
                elif (x, y) not in pairs and (y, x) not in pairs:
                    refs.append('step %s: no connection joins %s and %s' % (s.get('id'), x, y))
                walked.add((x, y))
                walked.add((y, x))
    for n in nodes:
        if n.get('kind') not in KINDS:
            vocab.append('box %s: kind "%s"' % (n.get('id'), n.get('kind')))
        if n.get('status') is not None and n.get('status') not in STATUSES:
            vocab.append('box %s: status "%s" is not new, changed or removed' % (n.get('id'), n.get('status')))
        if n.get('shape') is not None and n.get('shape') not in SHAPES:
            vocab.append('box %s: shape "%s" is not %s' % (n.get('id'), n.get('shape'), ', '.join(SHAPES)))
        if n.get('type') is not None and not (isinstance(n['type'], str) and n['type'].strip()):
            vocab.append('box %s: "type" must be a word or two' % n.get('id'))
        if n.get('holds') is not None and not (isinstance(n['holds'], list) and n['holds']
                                               and all(isinstance(x, str) and x.strip() for x in n['holds'])):
            vocab.append('box %s: "holds" must be a list of names' % n.get('id'))
        if icons is not None and n.get('icon') not in icons:
            vocab.append('box %s: icon "%s" is not in template/icons.svg' % (n.get('id'), n.get('icon')))
        at = n.get('at')
        if not (isinstance(at, list) and len(at) == 2 and all(isinstance(v, int) for v in at)):
            gridp.append('box %s: "at" must be [col, row]' % n.get('id'))
            continue
        if not (0 <= at[0] < cols and 0 <= at[1] < rows):
            gridp.append('box %s at %s is outside the %d×%d grid' % (n.get('id'), at, cols, rows))
        if n.get('segment') and (not root or n['segment'] not in (root.get('segments') or {})):
            refs.append('box %s: segment "%s" does not exist' % (n.get('id'), n.get('segment')))
        if n.get('ghost'):
            if root is None or spec is root:
                refs.append('box %s: ghosts belong inside segments' % n.get('id'))
            elif n['ghost'] not in {m.get('id') for m in root.get('nodes') or []}:
                refs.append('box %s: ghost "%s" is not a box of the parent drawing' % (n.get('id'), n['ghost']))
    cells = {}
    for n in nodes:
        at = tuple(n.get('at') or ())
        if at in cells:
            gridp.append('boxes %s and %s share cell %s' % (cells[at], n.get('id'), list(at)))
        cells[at] = n.get('id')
    for z in zones:
        if z.get('tone', 'neutral') not in TONES:
            vocab.append('zone %s: tone "%s"' % (z.get('id'), z.get('tone')))
        if z.get('tag', 'tl') not in TAGS:
            vocab.append('zone %s: tag "%s"' % (z.get('id'), z.get('tag')))
        c, r = z.get('cols') or [0, -1], z.get('rows') or [0, -1]
        if not (0 <= c[0] <= c[1] < cols and 0 <= r[0] <= r[1] < rows):
            gridp.append('zone %s spans outside the grid' % z.get('id'))
    if not refs and not gridp:
        for e in edges:
            a_, b_ = byid[e['from']], byid[e['to']]
            pts = polyline(a_, b_, e.get('route'))
            for n in nodes:
                if n is not a_ and n is not b_ and hits_box(pts, n):
                    through.append('connection %s runs through box %s' % (e.get('id'), n.get('id')))
    a.check(S, 'spec: ids', bad_ids)
    a.check(S, 'spec: references', refs)
    a.check(S, 'spec: vocabulary', vocab)
    a.check(S, 'spec: grid', gridp)
    a.check(S, 'spec: through a box', through)
    a.unmeasured(S, 'crossings, boxes hit, labels shrunk, crossed or covered, peeks, clicks', 'needs layout: --browser')
    unused = [e.get('id') for e in edges if (e.get('from'), e.get('to')) not in walked] if flows else []
    if unused:
        a.note(S, 'unused connection', ', '.join(unused) + ' — no flow walks it')
    real = [n for n in nodes if not n.get('ghost')]
    marked = {k: sum(1 for n in real if n.get('status') == k) for k in STATUSES}
    if any(marked.values()):
        a.note(S, 'boxes with a status', '%d of %d: %s' % (sum(marked.values()), len(real),
               ', '.join('%d %s' % (v, k) for k, v in marked.items() if v)))
    stray = ['%s: %s' % (n.get('id'), ', '.join(sorted(set(n) - BOX_FIELDS))) for n in nodes if set(n) - BOX_FIELDS]
    if stray:
        a.note(S, 'box field nothing reads', '; '.join(stray))
    typed = [n.get('id') for n in nodes if TYPED_MARK.search((n.get('label') or '').strip())]
    if typed:
        a.note(S, 'marker typed into a label', '%s — remove it and set "status": "new", "changed" or "removed"; '
               'no id changes' % ', '.join(typed))
    for path, s in spec_strings(spec, paths=True):
        if s in exact or any(f.match(s) for f in fams):
            unfilled.append('%s: %s' % (S, path))


def drawing_checks(a, doc, kind, exact, fams, unfilled, tpl_pages):
    icons = icon_names()
    # a depth section still holding a template's own words, whichever template it came from
    tpl_depth = {sec.text() for p in tpl_pages for d in p.find(cls('fv-depth'))
                 for sec in d.find(lambda e: e.tag == 'section') if sec.text()}
    figs = doc.find(lambda e: e.tag == 'figure' and e.has('fv-drawing'))
    ids = []
    for fig in figs:
        sc = fig.first(lambda e: e.tag == 'script' and e.attrs.get('type') == 'application/json')
        try:
            spec = json.loads(sc.raw() if sc else '')
        except (json.JSONDecodeError, TypeError) as err:
            a.check('drawing', 'spec: parses', ['a drawing spec does not parse: %s' % err])
            continue
        sid = spec.get('id', '?')
        ids.append(sid)
        detail = fig.inside(is_detail)
        S = '%s %s' % ('detail' if detail else 'drawing', sid)
        small = fig.inside(cls('spine')) or fig.inside(lambda p: p.tag == 'section' and p.has('results'))
        tier = TIERS['detail'] if detail else TIERS['spine'] if small else TIERS['page']
        canvas_checks(a, S, spec, spec, tier, icons, unfilled, exact, fams)
        for key, seg in (spec.get('segments') or {}).items():
            T = '%s › %s' % (S, key)
            if seg.get('parent') not in {n.get('id') for n in spec.get('nodes') or []}:
                a.check(T, 'spec: parent', ['segment %s: parent "%s" is not a box' % (key, seg.get('parent'))])
            canvas_checks(a, T, seg, spec, TIERS['page'], icons, unfilled, exact, fams)
        depth = fig.first(cls('fv-depth'))
        if depth:
            for sec in depth.find(lambda e: e.tag == 'section'):
                if sec.text() in tpl_depth:
                    unfilled.append('%s: depth for "%s"' % (S, sec.attrs.get('data-for')))
    dup = sorted(set(i for i in ids if ids.count(i) > 1))
    if dup:
        a.check('drawing', 'spec: ids', ['two drawings on one page share the id "%s"' % d for d in dup])
    if kind == 'drawing' and not figs:
        a.check('drawing', 'drawing present', ['a drawing page has no figure.fv-drawing'])
    return figs


# ── author checks on the page ────────────────────────────────────────────────
BOILERPLATE = '''
Get-Item : Cannot find path 'C:\\ops\\x.ps1' because it does not exist.
At line:1 char:1
+ CategoryInfo          : ObjectNotFound: (C:\\ops\\x.ps1:String) [Get-Item], ItemNotFoundException
+ FullyQualifiedErrorId : PathNotFound,Microsoft.PowerShell.Commands.GetItemCommand
The term 'Get-Foo' is not recognized as the name of a cmdlet, function, script file, or operable program.
ParserError: Unexpected token '}' in expression or statement.
Missing closing '}' in statement block or type definition.
The string is missing the terminator: '.
A positional parameter cannot be found that accepts argument 'x'.
+ CategoryInfo          : PermissionDenied: (:) [], UnauthorizedAccessException
+ FullyQualifiedErrorId : UnauthorizedAccess
Exception calling "Invoke" with "0" argument(s): "Access is denied."
InvalidOperation: You cannot call a method on a null-valued expression.
+ CategoryInfo          : InvalidArgument: (:) [Set-Item], ParameterBindingException
+ CategoryInfo          : NotSpecified: (:) [], RemoteException
File C:\\ops\\x.ps1 cannot be loaded because running scripts is disabled on this system.
bash: foo: command not found
zsh: command not found: foo
bash: syntax error near unexpected token `fi'
bash: line 3: unexpected EOF while looking for matching `"'
ls: cannot access '/x': No such file or directory
curl: (7) Failed to connect to localhost port 8787 after 0 ms: Connection refused
Traceback (most recent call last):
  File "<stdin>", line 1, in <module>
SyntaxError: invalid syntax
IndentationError: unexpected indent
ModuleNotFoundError: No module named 'foo'
NameError: name 'foo' is not defined
FileNotFoundError: [Errno 2] No such file or directory: 'x'
PermissionError: [Errno 13] Permission denied: 'x'
'''.strip().splitlines()


def alternatives(pattern):
    out, depth, cur, esc, cls_ = [], 0, '', False, False
    for ch in pattern:
        if esc:
            cur += ch
            esc = False
            continue
        if ch == '\\':
            cur += ch
            esc = True
            continue
        if cls_:
            cls_ = ch != ']'
        elif ch == '[':
            cls_ = True
        elif ch == '(':
            depth += 1
        elif ch == ')':
            depth -= 1
        elif ch == '|' and depth == 0:
            out.append(cur)
            cur = ''
            continue
        cur += ch
    out.append(cur)
    return [x for x in out if x]


def fragile(pattern):
    """An alternative that can match inside a word of real error boilerplate: `Full` inside
    `FullyQualifiedErrorId`. That is the match that turns a crashed command into a pass."""
    hits = []
    for alt in alternatives(pattern):
        try:
            rx = re.compile(alt, re.I)
        except re.error:
            continue
        for line in BOILERPLATE:
            for m in rx.finditer(line):
                s, e = m.span()
                if s == e:
                    continue
                w = lambda i: 0 <= i < len(line) and (line[i].isalnum() or line[i] == '_')
                if (w(s - 1) and w(s)) or (w(e) and w(e - 1)):
                    word = re.search(r'[\w-]*%s[\w-]*' % re.escape(line[s:e]), line[max(0, s - 40):e + 40])
                    hits.append('"%s" matches inside "%s"' % (alt, word.group(0) if word else line.strip()))
                    break
            if hits and hits[-1].startswith('"%s"' % alt):
                break
    return hits


def page_checks(a, doc, tpl_pages, unfilled):
    S = 'author checks'
    # unfilled slots: the same selectors on the templates and on the deliverable
    SEL = [
        ('status chip', lambda e: e.has('chip') and e.inside(cls('card'))),
        ('meta line', lambda e: e.has('meta') and e.inside(cls('card'))),
        ('verdict', lambda e: e.attrs.get('data-slot') == 'verdict'),
        ('results claim', lambda e: e.tag == 'h2' and e.inside(lambda p: p.tag == 'section' and p.has('results'))),
        ('results summary', lambda e: e.attrs.get('data-slot') == 'summary'),
        ('so what', lambda e: e.attrs.get('data-slot') == 'sowhat'),
        ('vital label', lambda e: e.has('l') and e.inside(cls('vitals'))),
        ('next item', lambda e: e.tag == 'li' and e.inside(cls('next'))),
        ('section header', lambda e: e.tag == 'h2' and e.has('sec')),
        ('row summary', lambda e: e.has('cl') and e.inside(lambda p: p.tag == 'details' and p.has('row'))),
        ('row body', lambda e: e.tag == 'p' and e.parent is not None and e.parent.has('in')
            and e.parent.parent is not None and e.parent.parent.tag == 'details' and e.parent.parent.has('row')),
        ('playbook title', lambda e: e.has('t') and e.inside(cls('hd'))),
        ('step sentence', lambda e: e.has('ds')),
        ('command', lambda e: e.tag == 'code' and e.inside(lambda p: p.has('cmd') and not p.has('fig'))),
        ('pass/fail line', lambda e: e.has('expect')),
        ('write gate', lambda e: e.has('gate')),
        ('why this step', lambda e: e.tag == 'p' and e.inside(cls('more'))),
        ('disclosure', lambda e: e.tag == 'summary' and e.parent is not None and e.parent.has('more')
            and not e.inside(lambda p: p.tag == 'li' and p.has('step'))),
        ('table cell', lambda e: e.tag == 'td'),
        ('file sentence', lambda e: e.has('prf-s')),
        ('file note', lambda e: e.tag == 'li' and e.inside(cls('prf-notes'))),
    ]
    tpl = {}
    for p in tpl_pages:
        for name, pred in SEL:
            if name in getattr(p, 'skip', ()):
                continue
            for e in p.find(pred):
                t = e.text()
                if t:
                    tpl.setdefault(name, set()).add(t)
        for e in p.find(lambda e: e.tag == 'textarea'):
            for k in ('data-pass', 'data-fail'):
                if e.attrs.get(k):
                    tpl.setdefault('verdict regex', set()).add(e.attrs[k])

    def matches(name, text):
        for t in tpl.get(name, ()):
            if '{{' in t:
                rx = '^' + re.sub(r'\\\{\\\{[A-Z_]+\\\}\\\}', '.+?', re.escape(t)) + '$'
                if re.match(rx, text):
                    return True
            elif t == text:
                return True
        return False
    for name, pred in SEL:
        for e in doc.find(pred):
            if matches(name, e.text()):
                where = e.inside(lambda p: p.tag == 'li' and p.has('step'))
                unfilled.append(name)
    for e in doc.find(lambda e: e.tag == 'textarea'):
        for k in ('data-pass', 'data-fail'):
            if e.attrs.get(k) and matches('verdict regex', e.attrs[k]):
                unfilled.append('%s of step %s' % (k, e.attrs.get('data-cap')))

    counted = {}
    for u in unfilled:
        u = re.sub(r'^((?:drawing|detail) [^:]+: )(box|connection|flow|step|zone) \S+ ', r'\1\2 ', u)
        counted[u] = counted.get(u, 0) + 1
    a.check(S, 'unfilled slots', ['%s%s' % (k, ' ×%d' % v if v > 1 else '') for k, v in counted.items()])

    mismatch = []
    for r in doc.find(lambda e: e.tag == 'details' and e.has('row')):
        k, rid = r.attrs.get('data-kind'), r.attrs.get('data-row')
        steps = r.find(lambda e: e.tag == 'li' and e.has('step'))
        if k is not None and k not in ROW_KINDS:
            mismatch.append('row %s: "%s" is not a row kind' % (rid, k))
        elif k in ROW_ACT and not steps and not r.find(lambda e: e.tag == 'label' and e.has('chk')):
            mismatch.append('row %s says "action · %s" but holds nothing to run or tick' % (rid, k))
        elif k in ROW_READ and steps:
            mismatch.append('row %s says "%s" but holds %d step%s — use an action kind'
                            % (rid, k, len(steps), '' if len(steps) == 1 else 's'))
    a.check(S, 'row kind matches its content', mismatch)

    cmds = doc.find(lambda e: e.has('cmd') and not e.has('fig'))
    lead, nonascii, span, blank = [], [], [], []
    for c in cmds:
        pre = c.first(lambda e: e.tag == 'pre')
        if not pre:
            continue
        where = c.first(lambda e: False)
        li = c
        while li is not None and not (li.tag == 'li' and li.has('step')):
            li = li.parent
        name = 'step %s' % li.attrs.get('data-step') if li is not None else 'a command block'
        code = pre.raw()
        code = html.unescape(re.sub(r'<[^>]+>', '', code)) if '<' in code else code
        lines = code.replace('\r', '').split('\n')
        body = [l for l in lines if l.strip()]
        if body and re.match(r'^\s*(#|//|<#|rem\b)', body[0], re.I):
            lead.append(name)
        bad = sorted(set(ch for ch in code if ord(ch) > 0x7F))
        if bad:
            nonascii.append('%s: %s' % (name, ' '.join('U+%04X %s' % (ord(ch), ch) for ch in bad[:4])))
        for l in lines:
            if re.search(r"@['\"]\s*$", l) or re.search(r'<<-?\s*[\'"]?\w+[\'"]?\s*$', l) or re.search(r'[`\\]\s*$', l):
                span.append('%s: %s' % (name, l.strip()[:60]))
                break
        first = next((i for i, l in enumerate(lines) if l.strip()), 0)
        last = max([i for i, l in enumerate(lines) if l.strip()] or [0])
        if any(not l.strip() for l in lines[first:last + 1]):
            blank.append(name)
    a.check(S, 'cmd: leading comment', lead)
    a.check(S, 'cmd: non-ASCII', nonascii)
    a.check(S, 'cmd: spans a line break', span)
    a.check(S, 'cmd: blank line', blank)
    frag = []
    for e in doc.find(lambda e: e.tag == 'textarea' and e.attrs.get('data-cap')):
        for k in ('data-pass', 'data-fail'):
            for h in fragile(e.attrs.get(k) or ''):
                frag.append('step %s %s: %s' % (e.attrs.get('data-cap'), k, h))
    a.check(S, 'cmd: fragile verdict regex', frag)
    bad, dangling, order, paste = emit_checks(doc)
    if bad or dangling or doc.first(lambda e: 'data-emit' in e.attrs):   # silent on a report with no emits
        a.check(S, 'emit: regex', bad)
        a.check(S, 'emit: dangling reference', dangling)
    for x in order:
        a.note(S, 'emit: ordering', x)
    for x in paste:
        a.note(S, 'PASTE_ placeholder', x)
    if doc.first(lambda e: e.tag == 'details' and e.has('row')) or doc.first(lambda e: e.tag == 'li' and e.has('step')):
        naming = naming_checks(doc)
        a.check(S, 'section letters and step ids', naming)
        if naming:
            a.note(S, 'section letters and step ids', 'fix: flowviz relabel <NAME>.src.html moves every id, and what was pasted, onto the convention')
        late, down = order_checks(doc)
        for x in late:
            a.note(S, 'order: prepares after a write', x)
        for x in down:
            a.note(S, 'order: data-after points down', x)



# ── emits: a value printed by one step, resolved into a later step's command ──
EMIT_SPLIT = re.compile(r';\s*(?=[A-Z][A-Z0-9_]*=)')
EMIT_NAME = re.compile(r'^[A-Z][A-Z0-9_]*$')
TOKEN = re.compile(r'(?<!\$)\{\{([A-Za-z0-9][\w-]*)\.([A-Z][A-Z0-9_]*)\}\}')
NAMED_STEP = re.compile(r'^[a-z][0-9]+$')


def parse_emits(attr):
    """{NAME: compiled regex}, a list of problems, and every name declared (broken ones included),
    from NAME=<regex>[; NAME=<regex>…]."""
    pairs, errs, names = {}, [], set()
    for part in (EMIT_SPLIT.split(attr.strip()) if attr and attr.strip() else []):
        name, sep, src = part.partition('=')
        name = name.strip()
        if not sep or not EMIT_NAME.match(name):
            errs.append('"%s" is not NAME=<regex>' % part.strip()[:40])
            continue
        if name in names:
            errs.append('%s is declared twice' % name)
            continue
        names.add(name)
        try:
            rx = re.compile(src)
        except re.error as e:
            errs.append('%s: the regex does not compile (%s)' % (name, e))
            continue
        if rx.groups != 1:
            errs.append('%s: the regex has %d capture groups; it needs exactly one' % (name, rx.groups))
            continue
        pairs[name] = rx
    return pairs, errs, names


def emit_checks(doc):
    """(bad emits, dangling references, ordering warnings, placeholder warnings)."""
    steps = {li.attrs['data-step']: li for li in doc.find(
        lambda e: e.tag == 'li' and e.has('step') and 'data-step' in e.attrs)}
    emits, bad = {}, []
    for ta in doc.find(lambda e: e.tag == 'textarea' and 'data-emit' in e.attrs):
        _, errs, names = parse_emits(ta.attrs.get('data-emit') or '')
        bad += ['step %s: %s' % (ta.attrs.get('data-cap'), x) for x in errs]
        emits[ta.attrs.get('data-cap')] = names     # a broken regex is reported once, as a regex

    def before(sid):
        seen, cur = set(), steps.get(sid)
        while cur is not None and cur.attrs.get('data-after') and cur.attrs['data-after'] not in seen:
            seen.add(cur.attrs['data-after'])
            cur = steps.get(cur.attrs['data-after'])
        return seen
    dangling, order, paste = [], [], []
    for c in doc.find(lambda e: e.has('cmd')):
        pre = c.first(lambda e: e.tag == 'pre')
        if pre is None:
            continue
        text = pre.raw()
        li = c
        while li is not None and not (li.tag == 'li' and li.has('step')):
            li = li.parent
        who = 'step %s' % li.attrs.get('data-step') if li is not None else 'a command block'
        for m in TOKEN.finditer(text):
            sid, name = m.group(1), m.group(2)
            tok = '{{%s.%s}}' % (sid, name)
            if sid not in steps:
                dangling.append('%s: %s names no step %s' % (who, tok, sid))
            elif name not in emits.get(sid, {}):
                dangling.append('%s: %s — step %s declares no emit %s' % (who, tok, sid, name))
            elif li is not None and sid != li.attrs.get('data-step') and sid not in before(li.attrs.get('data-step')):
                order.append('%s uses %s but does not come after %s through data-after' % (who, tok, sid))
        if not c.has('fig'):
            for m in re.finditer(r'PASTE_[A-Z0-9_]+', text):
                paste.append('%s: %s — use an emit from the producing step instead' % (who, m.group(0)))
    uniq = lambda xs: list(dict.fromkeys(xs))
    return uniq(bad), uniq(dangling), uniq(order), uniq(paste)


INSERTED_ID = re.compile(r'^([a-z])([0-9]+)([a-z])$')


def naming_checks(doc):
    """Rows are lettered a, b, c… in order; a step is its row's letter plus its number: b1, b2…
    A step the human added in the page and `flowviz fold` brought in keeps the id it was given there:
    the step before it plus a letter, b3a, b3b…, between b3 and b4 (b0a before b1), so no number moves.
    Steps in a Results section are r1, r2…; a step anywhere else sits outside a section."""
    problems, placed = [], set()
    rows = doc.find(lambda e: e.tag == 'details' and e.has('row'))
    for i, r in enumerate(rows):
        want = chr(ord('a') + i)
        summ = r.first(lambda e: e.tag == 'summary')
        ordel = summ.first(cls('ord')) if summ else None
        if r.attrs.get('data-row') != want:
            problems.append('row %s should be lettered "%s" — rows are a, b, c… in order' % (r.attrs.get('data-row'), want))
        if ordel is None or ordel.text() != want:
            problems.append('row %s should show "%s" as its label' % (want, want))
        n, sub = 0, ''
        for li in r.find(lambda e: e.tag == 'li' and e.has('step')):
            placed.add(id(li))
            sid = li.attrs.get('data-step') or ''
            m = INSERTED_ID.match(sid)
            if m:
                expect = '%s%d%s' % (want, n, chr(ord(sub) + 1) if sub else 'a')
                if sid != expect:
                    problems.append('step "%s" in row %s should be "%s" — a step folded in from the page is the '
                                    'step before it plus the next letter' % (sid, want, expect))
                sub = expect[-1]
                continue
            n, sub = n + 1, ''
            if sid != '%s%d' % (want, n):
                problems.append('step "%s" in row %s should be "%s%d"' % (li.attrs.get('data-step'), want, want, n))
    for res in doc.find(lambda e: e.tag == 'section' and e.has('results')):
        for n, li in enumerate(res.find(lambda e: e.tag == 'li' and e.has('step')), 1):
            placed.add(id(li))
            if li.attrs.get('data-step') != 'r%d' % n:
                problems.append('Results step "%s" should be "r%d"' % (li.attrs.get('data-step'), n))
    for li in doc.find(lambda e: e.tag == 'li' and e.has('step')):
        if id(li) not in placed:
            problems.append('step "%s" sits outside a lettered row or the Results section' % li.attrs.get('data-step'))
    return problems


# ── order: the human runs a playbook once, top to bottom ─────────────────────
# A step that takes a restore point: snapshot, back up, checkpoint, or save the current state.
RESTORE = re.compile(
    r'^(?:snapshot|back\s?up|checkpoint)\b'
    r'|\b(?:take|takes|create|creates|make|makes|capture|captures)\s+(?:an?\s+|the\s+|one\s+)?(?:[\w-]+\s+){0,2}?'
    r'(?:snapshot|back-?up|checkpoint|restore point)s?\b'
    r'|\b(?:record|records|save|saves|export|exports)\s+(?:[\w-]+\s+){0,3}?(?:current|existing|installed|running|previous)\b',
    re.I)
BEFORE = re.compile(r'\b(?:before|prior to|ahead of)\b(.*)$', re.I)
ORDER_STOP = set('anything everything something nothing change changes changed this that these those '
                 'there their them they then with from into what when where which while your'.split())


def stems(s):
    out = set()
    for w in re.findall(r'[a-z][a-z0-9-]{3,}', s.lower()):
        if w not in ORDER_STOP:
            out.add(re.sub(r'(?:ations?|ments?|ings?|ion|ed|es|s)$', '', w) or w)
    return out


def order_checks(doc):
    """Reported, never blocking. A write's restore point or prerequisite written below the write, and a
    data-after naming a step below it: either one sends the human back over a change they already made."""
    steps = []
    for r in doc.find(lambda e: e.tag == 'details' and e.has('row')):
        for li in r.find(lambda e: e.tag == 'li' and e.has('step')):
            ds = li.first(cls('ds'))
            steps.append((li, r.attrs.get('data-kind'), ds.text() if ds else ''))
    pos = {li.attrs.get('data-step'): i for i, (li, _, _) in enumerate(steps)}
    late, down, writes = [], [], []      # writes: (id, stems) of the change steps seen so far
    for i, (li, kind, text) in enumerate(steps):
        sid, after = li.attrs.get('data-step'), li.attrs.get('data-after')
        if after in pos and pos[after] >= i:
            down.append('%s waits on %s, which comes %s it' % (sid, after, 'after' if pos[after] > i else 'as'))
        if kind == 'rollback':          # undoing comes after the change by design
            continue
        restore = RESTORE.search(text)
        if writes and restore:
            late.append('%s takes a restore point below %s, which already writes: move it above the first '
                        'write it protects' % (sid, writes[0][0]))
        elif writes:
            m = BEFORE.search(text)
            hit = next((w for w, st in writes if stems(m.group(1)) & st), None) if m else None
            if hit:
                late.append('%s says "%s", but %s above already does that: move it above %s'
                            % (sid, m.group(0).strip().rstrip('.')[:48], hit, hit))
        if li.attrs.get('data-risk') == 'w' and not restore:
            writes.append((sid, stems(text)))
    return late, down


# ── figures: pictures the author shows (SPEC §1.3e) ────────────────────────────
FIG_MAX, PAGE_MAX, CAPTION_MAX = 1 << 20, 6 << 20, 20
DATA_URI = re.compile(r'^data:(image/(?:png|jpeg|gif|webp));base64,(.*)$', re.S)


def kb(n):
    return '%.1f MB' % (n / 1048576) if n >= 1048576 else '%d KB' % max(1, round(n / 1024))


def place_of(e):
    """Where an element sits, in the words the author uses: step b3, row b, depth order, the card…"""
    p = e.parent
    while p is not None:
        if p.tag == 'li' and p.has('step'):
            return 'step %s' % p.attrs.get('data-step')
        if p.tag == 'details' and p.has('row'):
            return 'row %s' % p.attrs.get('data-row')
        if p.tag == 'section' and 'data-for' in p.attrs:
            return 'depth %s' % p.attrs['data-for']
        if p.tag == 'section' and p.has('results'):
            return 'the Results section'
        if p.has('card'):
            return 'the card'
        if p.has('spine'):
            return 'the spine'
        if is_detail(p):
            return 'the detail'
        p = p.parent
    return 'the page'


def figure_checks(a, doc, kind, path):
    """A figure is <figure class="shot"><img><figcaption>: inlined by the build, captioned, and never on
    the card or the spine (or, on a drawing page, outside a depth section), where it would be read at
    rest. Bytes are measured because the page is one file; the caps are new in 3.4.0 and apply only
    where a figure exists, so an older page audits as it did."""
    S = 'figures'
    imgs = doc.find(lambda e: e.tag == 'img')
    figs = doc.find(lambda e: e.tag == 'figure' and e.has('shot'))
    if not imgs and not figs:
        return
    built = not path.endswith('.src.html')
    not_inlined, uncaptioned, stray, placed, outside, sizes, caps = [], [], [], [], [], [], []
    for im in imgs:
        fig = im.parent
        while fig is not None and not (fig.tag == 'figure' and fig.has('shot')):
            fig = fig.parent
        name = ('figure in %s' if fig is not None else 'an <img> in %s') % place_of(fig if fig is not None else im)
        src = im.attrs.get('src') or ''
        m = DATA_URI.match(src)
        if built and not m:
            not_inlined.append('%s: src is "%s" — flowviz build inlines a file beside the source; a URL never ships'
                               % (name, src[:60] or 'empty'))
        elif m:
            b64 = re.sub(r'\s+', '', m.group(2))
            sizes.append((name, len(b64) * 3 // 4 - b64.count('=', -2)))
        if fig is None:
            stray.append('%s: not inside <figure class="shot"> — it has no caption and does not open full size' % name)
        f = im.attrs.get('data-file') or ('' if built else src)
        if f.startswith(('/', '~', '..')):
            outside.append('%s: "%s" is outside the folder; a rebuild elsewhere will not find it — copy it into shots/'
                           % (name, f[:60]))
    for fig in figs:
        name = 'figure in %s' % place_of(fig)
        fc = fig.first(lambda e: e.tag == 'figcaption')
        text = fc.text() if fc else ''
        if not text:
            uncaptioned.append('%s: no figcaption — one sentence saying what to look at' % name)
        else:
            caps.append((name, words(text)))
        if not fig.first(lambda e: e.tag == 'img'):
            stray.append('%s: holds no <img>' % name)
        in_depth = fig.inside(cls('fv-depth'))
        if kind == 'drawing' and not in_depth:
            placed.append('%s: on a drawing page a figure lives in a depth section, where it is one click away' % name)
        elif kind != 'drawing' and not in_depth and (fig.inside(cls('card')) or fig.inside(cls('spine'))
                                                     or fig.inside(is_detail)):
            placed.append('%s: a figure goes in a row, a step or a depth section — never on the card, the spine '
                          'or the detail' % name)
    if sizes:
        big = max(sizes, key=lambda x: x[1])
        total = sum(b for _, b in sizes)
        a.cap(S, 'largest figure', kb(big[1]), '≤ 1 MB', big[1] <= FIG_MAX)
        a.cap(S, 'figure bytes', '%s (%d figure%s)' % (kb(total), len(sizes), '' if len(sizes) == 1 else 's'),
              '≤ 6 MB', total <= PAGE_MAX)
        for name, b in sizes:
            if b > FIG_MAX:
                a.note(S, 'figure: over 1 MB', '%s (%s): shoot a smaller --size, or sips -Z 1200 <file> --out <file>'
                       % (name, kb(b)))
    elif not built:
        a.unmeasured(S, 'figure bytes', 'measured on the built page')
    if caps:
        longest = max(caps, key=lambda x: x[1])
        a.cap(S, 'longest caption (words)', longest[1], '≤ 20', longest[1] <= CAPTION_MAX)
    a.check(S, 'figure: inlined', not_inlined)
    a.check(S, 'figure: captioned', uncaptioned)
    a.check(S, 'figure: image in a figure', stray)
    a.check(S, 'figure: placement', placed)
    for x in outside:
        a.note(S, 'figure: file outside the folder', x)


# ── a PR helper: one pull request, explained to its reviewer (SPEC §1.8) ─────
def pr_module():
    import importlib.util
    sys.dont_write_bytecode = True
    spec = importlib.util.spec_from_file_location('fvpr', os.path.join(ROOT, 'bin', 'flowviz-pr.py'))
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def code_text(el, numbered):
    """What a reader sees in a code block, line numbers left out."""
    pre = el.first(lambda e: e.tag == 'pre') or el
    code = pre.first(lambda e: e.tag == 'code') or pre
    parts = []

    def go(n):
        for k in n.kids:
            if isinstance(k, str):
                parts.append(k)
            elif not (numbered and k.has('ln')):
                go(k)
    go(code)
    return ''.join(parts)


def pr_checks(a, doc, text, path):
    """Only where <meta name="flowviz-pr"> exists. Read-only, pinned to one head commit, two diagrams,
    every changed file in GitHub's order with the diff's counts, every excerpt and hunk still verbatim, and
    every count on the card counted — read against the inputs the report names, beside it."""
    meta_el = doc.first(lambda e: e.tag == 'meta' and e.attrs.get('name') == 'flowviz-pr')
    if meta_el is None:
        return
    S = 'pr helper'
    try:
        meta = json.loads(meta_el.attrs.get('content') or '')
    except ValueError:
        a.check(S, 'pr: the flowviz-pr meta parses', ['<meta name="flowviz-pr"> is not JSON'])
        return
    prm = pr_module()
    pr, diff, checkout, probs = prm.inputs(path, meta)
    a.check(S, 'pr: inputs beside the report', probs)
    head = meta.get('head') or ''
    card = doc.first(cls('card'))
    line = card.first(cls('meta')) if card else None
    pin = []
    if not re.match(r'^[0-9a-f]{7,40}$', head):
        pin.append('the report names no head commit')
    elif line is None or head[:7] not in line.text():
        pin.append("the card's meta line does not show the head commit %s" % head[:7])
    if pr and pr.get('headRefOid') and head and pr['headRefOid'] != head:
        pin.append('pr.json is at %s and the report at %s: re-read the PR, then flowviz pr fill --repin'
                   % (pr['headRefOid'][:7], head[:7]))
    a.check(S, 'pr: pinned to one head commit', pin)
    ro = []
    steps = [li for li in doc.find(lambda e: e.tag == 'li' and e.has('step'))
             if not li.inside(lambda p: p.tag == 'section' and p.has('results'))]
    if steps:
        ro.append('%d playbook step%s: a PR helper is read-only' % (len(steps), '' if len(steps) == 1 else 's'))
    if card is not None and 'read-only' not in card.text().lower():
        ro.append('the card does not say the report is read-only')
    a.check(S, 'pr: read-only', ro)
    a.check(S, 'pr: two diagrams', [] if doc.find(is_detail) else
            ['no detail drawing: the spine draws the system, the detail draws the classes'])
    marks = []
    for m in prm.MARK.finditer(text):
        args = m.group(2).split()
        nxt = prm.MARK.search(text, m.end())
        close = text.find(prm.CLOSE, m.end())
        if set(args) & prm.UNWRITTEN:
            marks.append('<!-- pr:%s %s --> is still the template\'s: name the file and lines' % (m.group(1), ' '.join(args)))
        elif close < 0 or (nxt is not None and nxt.start() < close):
            marks.append('<!-- pr:%s %s --> is not filled: flowviz pr fill' % (m.group(1), ' '.join(args)))
    a.check(S, 'pr: markers filled', marks)
    if diff is None or pr is None:
        return
    rows, order = prm.expected_files(pr, diff)
    want = [r['path'] for r in rows]
    byp = {r['path']: r for r in rows}
    have = [(e.attrs.get('data-file'), e) for e in doc.find(lambda e: e.tag == 'details' and e.has('prf-file'))]
    names = [n for n, _ in have]
    files = list(order)
    if want and not have:
        files.append('no per-file list: put <!-- pr:files --> in a row and run flowviz pr fill')
    files += ['%s has no row' % p for p in want if p not in names]
    files += ['%s has a row but is not in the diff' % p for p in dict.fromkeys(names) if p not in byp]
    files += ['%s has %d rows' % (p, names.count(p)) for p in dict.fromkeys(names) if names.count(p) > 1]
    seen = [n for n in dict.fromkeys(names) if n in byp]
    ref = [p for p in want if p in seen]
    for i, (x, y) in enumerate(zip(seen, ref)):
        if x != y:
            files.append("out of GitHub's order: row %d is %s, where the Files changed tab lists %s" % (i + 1, x, y))
            break
    for n, e in have:
        r = byp.get(n)
        if r and (e.attrs.get('data-add'), e.attrs.get('data-del')) != (str(r['add']), str(r['del'])):
            files.append('%s reads +%s −%s; the diff says +%d −%d' % (n, e.attrs.get('data-add'), e.attrs.get('data-del'),
                                                                   r['add'], r['del']))
    a.check(S, 'pr: file rows match the diff', files)
    allf = {f['path']: f for f in diff}
    verb, unread = [], 0
    for e in doc.find(lambda e: 'data-pr-hunk' in e.attrs or 'data-pr-diff' in e.attrs or 'data-pr-src' in e.attrs):
        where = place_of(e)
        if 'data-pr-src' in e.attrs:
            p, rng = e.attrs['data-pr-src'], e.attrs.get('data-pr-lines') or ''
            src = prm.file_at(checkout, head, p) if checkout and os.path.isdir(checkout) else None
            if src is None:
                unread += 1
                continue
            lines = src.split('\n')
            m = re.match(r'^(\d+)-(\d+)$', rng)
            want_t = '\n'.join(lines[int(m.group(1)) - 1:int(m.group(2))]) if m else None
            if want_t is None or code_text(e, True).replace('\r', '') != want_t.replace('\r', ''):
                verb.append('%s: lines %s of %s differ from the checkout at %s' % (where, rng, p, head[:7]))
            continue
        p = e.attrs.get('data-pr-hunk') or e.attrs.get('data-pr-diff')
        f = allf.get(p)
        if f is None:
            verb.append('%s: %s is not in the diff' % (where, p))
            continue
        if 'data-pr-hunk' in e.attrs:
            k = int(e.attrs.get('data-pr-n') or 0)
            want_t = prm.hunk_text(f['hunks'][k - 1]) if 1 <= k <= len(f['hunks']) else None
        else:
            want_t = '\n'.join(l for h in f['hunks'] for l in h['lines'])
        if want_t is None or code_text(e, False).replace('\r', '') != want_t:
            verb.append('%s: the diff of %s is not the saved diff, verbatim' % (where, p))
    a.check(S, 'pr: code and diffs verbatim', verb)
    if unread:
        a.note(S, 'pr: excerpts not re-read', '%d — the checkout %s is not on this machine' % (unread, meta.get('checkout')))
    c = prm.counts(rows, pr)
    vit = ['%s reads %s; counted %s' % (e.attrs['data-pr'], e.text(), c[e.attrs['data-pr']])
           for e in doc.find(lambda e: e.attrs.get('data-pr') in c) if e.text() != c[e.attrs['data-pr']]]
    a.check(S, 'pr: card counts', vit)


def additions_notes(a, doc, path):
    """What the human added in the page and the source does not hold yet. Reported, never blocking:
    the agent decides what each becomes, and `flowviz fold` writes steps in under their own ids."""
    meta = doc.first(lambda e: e.tag == 'meta' and e.attrs.get('name') == 'flowviz-doc')
    if meta is None:
        return
    side = os.path.join(os.path.dirname(os.path.abspath(path)), (meta.attrs.get('content') or '') + '.flow.json')
    try:
        data = json.load(open(side, encoding='utf-8'))
    except (OSError, ValueError):
        return
    if not isinstance(data, dict):
        return
    have = {e.attrs.get('data-step') for e in doc.find(lambda e: e.tag == 'li' and e.has('step'))}
    live = lambda d: {k: v for k, v in (d or {}).items() if isinstance(v, dict) and not v.get('gone')}
    added = sorted(k for k in live(data.get('added')) if k not in have)
    todos = live(data.get('todos'))
    src = re.sub(r'\.html$', '', os.path.basename(path))
    src = src if src.endswith('.src') else src + '.src'
    if added:
        a.note('author checks', 'steps added in the page', '%s: not in the source yet — flowviz fold %s.html'
               % (', '.join(added), src))
    opened = sorted((k for k, v in todos.items() if not v.get('done')), key=lambda k: int(k[1:]) if k[1:].isdigit() else 0)
    if opened:
        a.note('author checks', 'open to-dos', '%s — read them with flowviz captures' % ', '.join(opened))
    word = lambda v: {'saved': 'no match', None: 'none'}.get(v, v)
    hand = ['%s %s (derived %s)' % (k, word(c['override'].get('verdict')), word(c['override'].get('was')))
            for k, c in sorted((data.get('captures') or {}).items())
            if isinstance(c, dict) and isinstance(c.get('override'), dict)]
    if hand:
        a.note('author checks', 'verdicts set by hand', '; '.join(hand) + ' — the reasons are in flowviz captures')


# ── the browser ──────────────────────────────────────────────────────────────
def chrome():
    for p in ('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
              '/Applications/Chromium.app/Contents/MacOS/Chromium'):
        if os.path.exists(p):
            return p
    return shutil.which('google-chrome') or shutil.which('chromium') or shutil.which('chromium-browser')


def browser_rows(a, path):
    S = 'measured in the browser'
    exe = chrome()
    if not exe:
        a.unmeasured(S, 'layout caps', 'no Chrome found: open the file with ?audit=1 and read the panel')
        return
    prof = tempfile.mkdtemp(prefix='flowviz-chrome-')
    url = 'file://' + os.path.abspath(path) + '?audit=1'
    cmd = [exe, '--headless=new', '--disable-gpu', '--hide-scrollbars', '--no-first-run',
           '--user-data-dir=' + prof, '--window-size=1440,900', '--virtual-time-budget=6000', '--dump-dom', url]
    # --dump-dom prints the page and then often never exits: read until </html>, then stop Chrome
    proc = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, start_new_session=True)
    os.set_blocking(proc.stdout.fileno(), False)
    out, deadline = b'', time.time() + 90
    try:
        while time.time() < deadline:
            chunk = proc.stdout.read(1 << 16)
            if chunk:
                out += chunk
                if b'</html>' in out[-4096:]:
                    break
            elif proc.poll() is not None:
                break
            else:
                time.sleep(0.05)
    finally:
        try:
            os.killpg(proc.pid, signal.SIGKILL)
        except OSError:
            pass
        proc.wait()
        shutil.rmtree(prof, ignore_errors=True)
    dom = parse(out.decode('utf-8', 'replace'))
    panel = dom.first(lambda e: e.attrs.get('id') == 'flowAudit')
    if not panel:
        a.check(S, 'the ?audit=1 panel rendered', ['Chrome loaded the page but no #flowAudit panel appeared'])
        return
    layout = re.compile(r'screens|cross|through box|shrunk|covered|peek|click|file panel|hotkey|picture', re.I)
    for tr in panel.find(lambda e: e.tag == 'tr' and 'data-k' in e.attrs):
        label = tr.attrs['data-k']
        if not layout.search(label):
            continue
        cells = [c.text() for c in tr.kids if isinstance(c, El) and c.tag == 'td']
        ok = tr.attrs.get('data-ok') == '1'
        a.cap(S, label, cells[1] if len(cells) > 1 else '', cells[2] if len(cells) > 2 else '', ok)


# ── main ─────────────────────────────────────────────────────────────────────
def main():
    ap = argparse.ArgumentParser(prog='flowviz audit', description=__doc__.split('\n')[0])
    ap.add_argument('file', help='the built .html (a .src.html works for the static checks)')
    ap.add_argument('--browser', action='store_true', help='also measure the layout caps in headless Chrome')
    ap.add_argument('--all', action='store_true', help='print every row, the ones that pass included')
    ap.add_argument('--json', action='store_true', help='machine-readable output: every row')
    o = ap.parse_args()
    if not os.path.exists(o.file):
        print('flowviz audit: no such file: %s' % o.file, file=sys.stderr)
        sys.exit(2)
    text = open(o.file, encoding='utf-8').read()
    doc = parse(text)
    km = re.search(r'<meta\s+name="flowviz-kind"\s+content="(\w+)"', text)
    kind = km.group(1) if km else 'report'
    version = open(os.path.join(ROOT, 'VERSION')).read().strip()

    a = Audit()
    exact, fams, tpl_pages = placeholders()
    unfilled = []
    if kind == 'report':
        report_caps(a, doc)
        results_checks(a, doc)
    drawing_checks(a, doc, kind, exact, fams, unfilled, tpl_pages)
    if kind == 'drawing':
        a.unmeasured('page', 'screens at rest', 'needs layout: --browser')
    page_checks(a, doc, tpl_pages, unfilled)
    figure_checks(a, doc, kind, o.file)
    if kind == 'report':
        pr_checks(a, doc, text, o.file)
        additions_notes(a, doc, o.file)
    if o.browser:
        a.rows = [r for r in a.rows if r[4] != '--']
        browser_rows(a, o.file)

    code = 1 if a.failed() else 0
    if o.json:
        print(json.dumps({'file': o.file, 'kind': kind, 'flowviz': version, 'exit': code,
                          'rows': [dict(zip(('section', 'label', 'actual', 'cap', 'status'), r)) for r in a.rows]},
                         indent=2, ensure_ascii=False))
        sys.exit(code)
    print('flowviz audit  %s  (%s · standard %s)' % (o.file, kind, version))
    # what passes is counted, never listed: an agent reads this on every rebuild
    shown = a.rows if o.all else [r for r in a.rows if r[4] not in ('ok', '--')]
    section = None
    for sec, label, actual, capt, status in shown:
        if sec != section:
            print('\n' + sec)
            section = sec
        if status == 'why':
            print('        %s' % label)
        elif status == 'note':
            print('  note  %-50s %s' % (label, actual))
        elif status == '--':
            print('  --    %-50s %s' % (label, capt))
        else:
            print('  %-5s %-50s %8s  %s' % (status, label, actual, capt))
    over = sum(1 for r in a.rows if r[4] == 'OVER')
    fail = sum(1 for r in a.rows if r[4] == 'FAIL')
    todo = sum(1 for r in a.rows if r[4] == '--')
    passed = sum(1 for r in a.rows if r[4] == 'ok')
    print('\nresult: %s' % ('clean' if not code else '%d over, %d failing check%s' % (over, fail, '' if fail == 1 else 's'))
          + ' · %d passed' % passed + ('' if o.all else ' (--all lists them)')
          + (' · %d unmeasured (run with --browser)' % todo if todo else '')
          + (' → exit 1' if code else ''))
    sys.exit(code)


if __name__ == '__main__':
    main()
