#!/usr/bin/env python3
"""flowviz-pull — land state the agent obtained some other way beside the page, as the sidecar
<doc>.flow.json, so `flowviz captures` and every other reader of the sidecar work unchanged
(SPEC.md §6). The usual source is a claude.ai artifact: the page keeps its state in the doc
flowviz/<doc> of the artifact's store, which the agent reads with db_get. A pasted
**Copy captures for agent** block works too. stdlib only.

Usage: flowviz-pull.py <page>.html <state.json | -> [--dry-run]

The input may be:
  · a state object, the sidecar's own shape (what db_get returns for flowviz/<doc>);
  · db_get's whole answer, pasted: its summary line is skipped, the document's lines are read;
  · a Copy captures for agent block, with or without its ```json fence.

The merge is the page's own: a union at key level, the newer savedAt (a block's `at`) winning
where both hold a key, so nothing already on disk is lost. A doc id that is not the page's is
refused, and so is state older than the last `flowviz relabel`, which still has the old ids. The
sidecar is backed up to .flowviz/state-backup/ before it is replaced.
"""
import argparse
import importlib.util
import json
import os
import shutil
import sys
import tempfile
from datetime import datetime, timezone

BIN = os.path.dirname(os.path.abspath(__file__))
MERGED = ('ui', 'vars', 'checks', 'open', 'steps', 'captures', 'notes', 'emits', 'added', 'todos')
# keys that say an object is a page's state, or a copy block, rather than something inside one
STATEISH = {'checks', 'vars', 'captures', 'notes', 'steps', 'done', 'added', 'todos', 'ui', 'open', 'schema', 'savedAt'}


def captures_module():
    """The captures reader, imported, so the two can never disagree about a page's doc id."""
    sys.dont_write_bytecode = True
    spec = importlib.util.spec_from_file_location('fvcaptures', os.path.join(BIN, 'flowviz-captures.py'))
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def die(msg, code=2):
    print('flowviz-pull: ' + msg, file=sys.stderr)
    sys.exit(code)


def json_objects(text):
    """Every top-level JSON object in the text, in order: a bare object, a fenced block, or
    db_get's answer (a summary, then the document's lines inside a tag, then a reminder)."""
    dec = json.JSONDecoder()
    out, i, n = [], 0, len(text)
    while i < n:
        j = text.find('{', i)
        if j < 0:
            break
        try:
            obj, end = dec.raw_decode(text, j)
        except ValueError:
            i = j + 1
            continue
        if isinstance(obj, dict):
            out.append(obj)
        i = end
    return out


def read_input(src):
    try:
        text = sys.stdin.read() if src == '-' else open(src, encoding='utf-8').read()
    except OSError as e:
        die('cannot read %s (%s)' % (src, e))
    objs = json_objects(text)
    # db_get's summary ({exists, version, updatedAt, ...}) is not the document
    parts = [o for o in objs if STATEISH & set(o) or ('doc' in o and 'exists' not in o)]
    if not parts:
        summary = next((o for o in objs if 'exists' in o), None)
        if summary is not None and summary.get('exists') is False:
            die('%s says the document does not exist: nothing was saved to the store yet, or the artifact '
                'does not declare db' % src)
        die('no state in %s: expected a state object, db_get\'s answer, or a Copy captures for agent block' % src)
    data = {}
    for p in parts:                       # a document that came in parts: its top-level keys, in order
        data.update(p)
    return data


def is_block(d):
    """A Copy captures for agent block: `at` and a `done` list, no savedAt and no schema."""
    return 'schema' not in d and 'savedAt' not in d and ('at' in d or isinstance(d.get('done'), list))


IMG_TYPE = {'png': 'image/png', 'jpg': 'image/jpeg', 'jpeg': 'image/jpeg', 'gif': 'image/gif', 'webp': 'image/webp'}


def from_block(b):
    """The block's keys, back in the state's shape. What the block never carries (superseded runs,
    open rows, view state, unticked boxes) is simply absent, so the merge keeps what disk has."""
    st = {'doc': b.get('doc'), 'savedAt': b.get('at')}
    if b.get('flowviz'):
        st['flowviz'] = b['flowviz']
    for k in ('vars', 'checks', 'notes', 'emits', 'added', 'todos'):
        if isinstance(b.get(k), dict):
            st[k] = b[k]
    caps = {}
    for cid, c in (b.get('captures') or {}).items():
        if not isinstance(c, dict):
            continue
        r = {k: c[k] for k in ('text', 'exit', 'verdict', 'at', 'note') if k in c}
        if isinstance(c.get('override'), dict):
            r['override'] = {k: v for k, v in c['override'].items() if k != 'stale'}
        if isinstance(c.get('images'), list):
            ims = []
            for im in c['images']:
                if not isinstance(im, dict):
                    continue
                rec = {k: im[k] for k in ('sha256', 'file', 'w', 'h', 'bytes', 'caption') if k in im}
                ext = os.path.splitext(im.get('file') or '')[1].lstrip('.').lower()
                if ext in IMG_TYPE:
                    rec['type'] = IMG_TYPE[ext]
                if im.get('compressedFrom'):
                    rec['src'] = im['compressedFrom']
                if im.get('onlyInThisBrowser'):
                    rec['local'] = True
                ims.append(rec)
            r['images'] = ims
        caps[cid] = r
    if caps:
        st['captures'] = caps
    if isinstance(b.get('done'), list):
        st['steps'] = {s: {'done': True} for s in b['done'] if isinstance(s, str)}
    return st


def merge(disk, inc, block):
    """The page's merge (flow.js merge(), caiAbsorb()): a union at key level; where both hold a key
    the newer savedAt wins. A block's capture keeps disk's superseded runs, and a block's done
    keeps disk's acked."""
    has_disk = bool(disk)
    newer = not has_disk or str(inc.get('savedAt') or '') > str(disk.get('savedAt') or '')
    out = json.loads(json.dumps(disk)) if has_disk else {
        'schema': 6, 'doc': inc.get('doc'), 'flowviz': inc.get('flowviz') or '', 'savedAt': None,
        'ui': {'theme': 'auto'}, 'vars': {}, 'checks': {}, 'open': {}, 'steps': {}, 'captures': {},
        'notes': {}, 'emits': {}, 'added': {}, 'todos': {}}
    for k in MERGED:
        src = inc.get(k)
        if not isinstance(src, dict):
            continue
        dst = out.setdefault(k, {})
        if not isinstance(dst, dict):
            dst = out[k] = {}
        for key, val in src.items():
            if key in dst and not newer:
                continue
            if block and k == 'captures' and isinstance(dst.get(key), dict) and isinstance(val, dict):
                if dst[key].get('at') and dst[key].get('at') == val.get('at'):
                    continue                   # the same capture: disk's copy is the whole one
                val = dict(dst[key], **val)    # runs, textHash and the rest stay
            if block and k == 'steps' and isinstance(dst.get(key), dict):
                val = dict(dst[key], **val)
            dst[key] = val
    for k, v in inc.items():                   # a key this tool does not know is kept, as the page keeps it
        if k in MERGED or k in ('savedAt', 'leftOut') or v is None:
            continue
        if k not in out or (newer and k not in ('doc', 'relabel')):
            out[k] = v
    if newer and inc.get('savedAt'):
        out['savedAt'] = inc['savedAt']
    return out, newer


def counts(d):
    def live(m):
        return [k for k, v in (m or {}).items() if not (isinstance(v, dict) and v.get('gone'))]
    caps = [k for k, c in (d.get('captures') or {}).items()
            if isinstance(c, dict) and ((c.get('text') or '').strip() or c.get('images') or c.get('override'))]
    return {'captures': len(caps),
            'ticks': sum(1 for v in (d.get('checks') or {}).values() if v is True),
            'done': sum(1 for v in (d.get('steps') or {}).values() if isinstance(v, dict) and v.get('done')),
            'notes': sum(1 for v in (d.get('notes') or {}).values()
                         if (v if isinstance(v, str) else (v or {}).get('text') or '').strip()),
            'vars': sum(1 for v in (d.get('vars') or {}).values() if v),
            'added': len(live(d.get('added'))), 'todos': len(live(d.get('todos')))}


def say(c):
    return ' · '.join('%d %s' % (v, k) for k, v in c.items() if v) or 'nothing entered'


def main(argv=None):
    ap = argparse.ArgumentParser(prog='flowviz pull', description=__doc__.split('\n\n')[0])
    ap.add_argument('page', help='the built .html the state belongs to')
    ap.add_argument('state', help="a file holding the state (db_get's answer, a state object or a copy block), or - for stdin")
    ap.add_argument('--dry-run', action='store_true', help='say what would be written, write nothing')
    args = ap.parse_args(argv)

    try:
        raw = open(args.page, encoding='utf-8', errors='replace').read()
    except OSError as e:
        die('cannot read %s (%s)' % (args.page, e))
    cap = captures_module()
    doc = cap.find_doc_id(raw, cap.parse_html(raw))
    if not doc:
        die('no doc id in %s (no window.FLOW and no <meta name="flowviz-doc">): refusing to guess' % args.page)

    inc = read_input(args.state)
    block = is_block(inc)
    if not inc.get('doc'):
        die('the state names no doc id: refusing to guess that it is %s\'s' % doc)
    if inc['doc'] != doc:
        die('the state is doc "%s", and %s is doc "%s": refusing to land it there' % (inc['doc'], args.page, doc))
    left = inc.get('leftOut') if isinstance(inc.get('leftOut'), list) else []
    if block:
        inc = from_block(inc)

    side = os.path.join(os.path.dirname(os.path.abspath(args.page)), doc + '.flow.json')
    disk = None
    if os.path.exists(side):
        try:
            disk = json.load(open(side, encoding='utf-8'))
        except (OSError, ValueError) as e:
            die('%s exists but is not readable JSON (%s): move it aside first' % (side, e))
        if not isinstance(disk, dict):
            die('%s does not hold a JSON object: move it aside first' % side)
    moved = str((disk or {}).get('relabel') or '')
    if moved and str(inc.get('relabel') or '') < moved:
        die('the state predates flowviz relabel %s, so it still has the old ids: open the rebuilt page '
            'once, so it moves them, and read it again' % moved)

    # a capture the store holds cut short (`cut`, at the capture's own `at`) never replaces the whole
    # one disk has from the same moment
    cut = {}
    for cid, ic in list((inc.get('captures') or {}).items()):
        if not (isinstance(ic, dict) and isinstance(ic.get('cut'), dict)):
            continue
        dc = ((disk or {}).get('captures') or {}).get(cid)
        if isinstance(dc, dict) and not dc.get('cut') and dc.get('at') and dc.get('at') == ic['cut'].get('at'):
            inc['captures'][cid] = dc
        else:
            cut[cid] = ic['cut']
    out, newer = merge(disk or {}, inc, block)
    out['doc'] = doc

    lines = []
    for cid, c in sorted(cut.items()):             # what the page could not fit in the store, and landed cut
        what = []
        if c.get('chars'):
            what.append('output cut to its first and last 2000 of %s characters' % c['chars'])
        if c.get('runs'):
            what.append('the output of superseded run%s %s' % ('' if len(c['runs']) == 1 else 's',
                                                                ', '.join(str(i + 1) for i in c['runs'])))
        if c.get('images'):
            what.append('%d picture%s (the record is kept)' % (c['images'], '' if c['images'] == 1 else 's'))
        lines.append('left out of the store  %s: %s' % (cid, '; '.join(what) or 'something'))
    if cut:
        lines.append('  the whole of each is only in the browser that took it')
    elif left:
        lines.append('left out of the store: %d, all whole on disk already' % len(left))
    if block and disk:
        gone = sorted(k for k, v in (disk.get('checks') or {}).items() if v is True and not (inc.get('checks') or {}).get(k))
        if gone:
            lines.append('ticked on disk, not in the block: %s. Left ticked: a block lists ticks only, so it cannot say '
                         'a box was unticked; ask if it matters' % ', '.join(gone))

    where = side.replace(os.path.expanduser('~'), '~', 1)
    what = 'a Copy captures for agent block' if block else 'a state object'
    base = ('the sidecar (newer: ' + ('the input' if newer else 'disk') + ', on the keys both hold)') if disk else 'nothing on disk'
    lines.insert(0, '%s %s  %s, merged with %s' % ('would write' if args.dry_run else 'wrote', where, what, base))
    lines.insert(1, '  %s' % say(counts(out)))
    if args.dry_run:
        print('\n'.join(lines))
        return 0

    tdir = os.path.dirname(side)
    if disk is not None:
        bdir = os.path.join(tdir, '.flowviz', 'state-backup')
        os.makedirs(bdir, exist_ok=True)
        shutil.copyfile(side, os.path.join(bdir, '%s.%s.json' % (doc, datetime.now(timezone.utc).strftime('%Y%m%dT%H%M%SZ'))))
    fd, tmp = tempfile.mkstemp(prefix='.%s.' % doc, suffix='.tmp', dir=tdir)
    with os.fdopen(fd, 'w', encoding='utf-8') as f:
        json.dump(out, f, indent=2, ensure_ascii=False)
        f.write('\n')
    os.chmod(tmp, 0o644)
    os.replace(tmp, side)
    lines.append('next: %s captures %s' % (os.path.join(BIN, 'flowviz').replace(os.path.expanduser('~'), '~', 1), args.page))
    print('\n'.join(lines))
    return 0


if __name__ == '__main__':
    sys.exit(main())
