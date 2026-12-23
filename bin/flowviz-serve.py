#!/usr/bin/env python3
"""flowviz-serve — serve a FLOW_VIZ working folder on localhost so what the human
types in a report or drawing reaches disk (SPEC.md §6, §8). stdlib only, no network
beyond the local socket.

Usage: flowviz-serve.py <dir> [--port 8787] [--open [FILE]]
"""
import argparse
import hashlib
import http.server
import importlib.util
import json
import os
import re
import shutil
import sys
import tempfile
import threading
import urllib.parse
import webbrowser
from datetime import datetime, timezone

DOC_RE = re.compile(r'^[A-Za-z0-9][A-Za-z0-9._-]*$')
FLOW_MARKER = 'window.FLOW='
FLOW_BLOB_RE = re.compile(r'window\.FLOW\s*=\s*\{(.*?)\}', re.S)
TITLE_RE = re.compile(r'<title[^>]*>(.*?)</title>', re.S | re.I)
MAX_BODY = 4 * 1024 * 1024  # 4 MB
PUT_SUFFIX = '_flow/state/'
# the human pressing **send to agent**: POST <page dir>/_flow/send/<doc> with the state as its body
SEND_SUFFIX = '_flow/send/'
# an image a report's paste box took: <page dir>/_flow/asset/<doc>/<sha256>.<ext> -> <doc>.assets/<sha256>.<ext>
ASSET_SUFFIX = '_flow/asset/'
ASSET_MAX = 10 * 1024 * 1024       # the page compresses anything larger before it sends it
ASSET_NAME = re.compile(r'^([0-9a-f]{64})\.(png|jpg|gif|webp)$')


# the chat: POST <page dir>/_flow/chat/<doc> is one message; GET <page dir>/_flow/live/<doc> is what the page
# asks every second or two: the build on disk, the messages it has not seen, and what the agent is doing
CHAT_SUFFIX = '_flow/chat/'
LIVE_SUFFIX = '_flow/live/'
CHAT_BODY_MAX = 256 * 1024
LOOPBACK = ('127.0.0.1', 'localhost', '[::1]')


def say_module():
    spec = importlib.util.spec_from_file_location(
        'fvsay', os.path.join(os.path.dirname(os.path.abspath(__file__)), 'flowviz-say.py'))
    m = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(m)
    return m


CHAT = say_module()
waiter_alive = CHAT.waiter_alive


def field_from_blob(blob, name):
    """Loosely pull `name:'value'` or `"name": "value"` out of a window.FLOW{...} blob."""
    m = re.search(r'[\'"]?' + re.escape(name) + r'[\'"]?\s*:\s*[\'"]([^\'"]*)[\'"]', blob)
    return m.group(1) if m else None


def parse_flow_globals(text):
    """Returns (doc, kind) parsed loosely from a window.FLOW={...} literal, or (None, None)."""
    m = FLOW_BLOB_RE.search(text)
    if not m:
        return None, None
    blob = m.group(1)
    return field_from_blob(blob, 'doc'), field_from_blob(blob, 'kind')


def extract_title(text):
    m = TITLE_RE.search(text)
    if not m:
        return ''
    import html as html_mod
    return ' '.join(html_mod.unescape(m.group(1)).split())


def sidecar_stats(data):
    """(capture_count, done_count, note_count) from a parsed sidecar object."""
    captures = data.get('captures') or {}
    cap_n = sum(1 for c in captures.values() if isinstance(c, dict) and (c.get('text') or '').strip())
    steps = data.get('steps') or {}
    done_n = sum(1 for s in steps.values() if isinstance(s, dict) and s.get('done'))
    notes = data.get('notes') or {}
    return cap_n, done_n, len(notes)


def additions_stats(data):
    """(open to-dos, steps added in the page and not yet folded) from a parsed sidecar object."""
    live = lambda d: [v for v in (d or {}).values() if isinstance(v, dict) and not v.get('gone')]
    todos = sum(1 for t in live(data.get('todos')) if not t.get('done'))
    added = sum(1 for a in live(data.get('added')) if not a.get('folded'))
    return todos, added


def fmt_kb(nbytes):
    return '%.1f KB' % (nbytes / 1024.0)


def scan_deliverables(root):
    """Every *.html under root, up to 3 levels deep, skipping .flowviz dirs, whose
    text contains 'window.FLOW='. Returns a list of dicts sorted by relative path."""
    found = []
    for dirpath, dirnames, filenames in os.walk(root):
        rel = os.path.relpath(dirpath, root)
        depth = 0 if rel == os.curdir else rel.count(os.sep) + 1
        dirnames[:] = sorted(d for d in dirnames if d != '.flowviz')
        if depth >= 3:
            dirnames[:] = []
            continue
        for fn in sorted(filenames):
            if not fn.lower().endswith('.html'):
                continue
            full = os.path.join(dirpath, fn)
            try:
                with open(full, encoding='utf-8', errors='replace') as f:
                    text = f.read()
            except OSError:
                continue
            if FLOW_MARKER not in text:
                continue
            relpath = os.path.relpath(full, root).replace(os.sep, '/')
            doc, kind = parse_flow_globals(text)
            item = {
                'relpath': relpath,
                'title': extract_title(text) or relpath,
                'doc': doc,
                'kind': kind,
                'captures': None, 'done': None, 'notes': None, 'todos': None, 'saved_at': None,
            }
            if doc:
                sidecar_path = os.path.join(dirpath, doc + '.flow.json')
                try:
                    with open(sidecar_path, encoding='utf-8') as f:
                        sdata = json.load(f)
                    if isinstance(sdata, dict):
                        cap_n, done_n, note_n = sidecar_stats(sdata)
                        item['captures'], item['done'], item['notes'] = cap_n, done_n, note_n
                        item['todos'] = additions_stats(sdata)[0]
                        item['saved_at'] = sdata.get('savedAt')
                except (OSError, ValueError):
                    pass
            found.append(item)
        if depth == 2:
            dirnames[:] = []
    found.sort(key=lambda x: x['relpath'])
    return found


def dash(v):
    return '—' if v is None else str(v)


def render_index(root, items):
    import html as html_mod
    rows = []
    for it in items:
        href = '/' + urllib.parse.quote(it['relpath'])
        audit_href = href + '?audit=1'
        rows.append(
            '<tr>'
            '<td><a href="%s">%s</a></td>'
            '<td>%s</td>'
            '<td><code>%s</code></td>'
            '<td>%s</td>'
            '<td>%s</td>'
            '<td>%s</td>'
            '<td>%s</td>'
            '<td>%s</td>'
            '<td>%s</td>'
            '<td><a href="%s">audit</a></td>'
            '</tr>' % (
                href, html_mod.escape(it['relpath']),
                html_mod.escape(it['title']),
                html_mod.escape(it['doc'] or '—'),
                html_mod.escape(it['kind'] or '—'),
                dash(it['captures']), dash(it['done']), dash(it['notes']), dash(it['todos']),
                html_mod.escape(it['saved_at'] or '—'),
                audit_href,
            )
        )
    body = ''.join(rows) if rows else (
        '<tr><td colspan="10" class="empty">No FLOW_VIZ deliverables found under this folder.</td></tr>'
    )
    page = '''<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<title>FLOW_VIZ — %s</title>
<style>
body{font:14px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",Helvetica,Arial,sans-serif;
  margin:0;padding:2rem;background:#fbfbfa;color:#1a1a1a}
.wrap{max-width:980px;margin:0 auto}
h1{font-size:19px;margin:0 0 2px}
p.meta{color:#767676;font-size:12.5px;margin:0 0 20px}
table{border-collapse:collapse;width:100%%;background:#fff;border:1px solid #e3e3e0}
th,td{text-align:left;padding:7px 10px;border-bottom:1px solid #ececea;vertical-align:top;
  font-size:13px}
th{font-size:11px;text-transform:uppercase;letter-spacing:.04em;color:#767676;
  background:#f4f4f2}
tr:last-child td{border-bottom:none}
tr:hover td{background:#f7f7f5}
code{background:#f0f0ee;padding:1px 5px;border-radius:4px;font-size:12px}
a{color:#0b57d0;text-decoration:none}
a:hover{text-decoration:underline}
.empty{color:#8a8a86;text-align:center;padding:26px 10px}
</style></head>
<body><div class="wrap">
<h1>FLOW_VIZ deliverables</h1>
<p class="meta">serving <code>%s</code> &middot; %d found</p>
<table>
<tr><th>File</th><th>Title</th><th>Doc</th><th>Kind</th><th>Captures</th><th>Done</th>
<th>Notes</th><th>Open to-dos</th><th>Saved</th><th></th></tr>
%s
</table>
</div></body></html>''' % (html_mod.escape(root), html_mod.escape(root), len(items), body)
    return page.encode('utf-8')


class FlowVizServer(http.server.ThreadingHTTPServer):
    daemon_threads = True

    def __init__(self, addr, handler_cls, root):
        super().__init__(addr, handler_cls)
        self.fv_root = os.path.realpath(root)
        self.fv_lock = threading.Lock()
        self.fv_built = {}         # page path -> ((mtime, size), the build stamp read from it)
        self.fv_backed_up = set()  # {(target_dir, doc)} already given their one-time backup


class Handler(http.server.SimpleHTTPRequestHandler):
    server_version = 'flowviz-serve/0.7'

    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=kwargs.pop('directory', None), **kwargs)

    # ---- shared plumbing ------------------------------------------------

    def _json(self, status, obj):
        body = json.dumps(obj).encode('utf-8')
        self.send_response(status)
        self.send_header('Content-Type', 'application/json')
        self.send_header('Content-Length', str(len(body)))
        self.send_header('Cache-Control', 'no-store')
        self.end_headers()
        if self.command != 'HEAD':
            self.wfile.write(body)

    def send_error(self, code, message=None, explain=None):  # noqa: A003 - stdlib name
        # every error is JSON, never the default HTML error page
        self._json(code, {'error': message or ('HTTP %d' % code)})

    def end_headers(self):
        try:
            local_path = self.translate_path(self.path)
        except Exception:
            local_path = ''
        if local_path.endswith('.html') or local_path.endswith('.flow.json'):
            self.send_header('Cache-Control', 'no-store')
        super().end_headers()

    def log_message(self, fmt, *args):
        if LIVE_SUFFIX in self.path:      # asked every second by every open page: the log is for what happened
            return
        sys.stderr.write('%s - %s\n' % (self.address_string(), fmt % args))

    def _own_page(self, loopback=False):
        """Refuse a request another web page made. This server listens on this Mac only, but every site
        open in the browser can reach it, and what lands here is read by an agent that acts on it. A
        browser names the page that asks in Origin; the page's own is the address it asked. `loopback`
        also refuses a name that was merely pointed at this Mac (DNS rebinding)."""
        host = self.headers.get('Host') or ''
        origin = self.headers.get('Origin')
        if origin and urllib.parse.urlsplit(origin).netloc != host:
            self.send_error(403, 'only the page this server serves may write here')
            return False
        if loopback and re.sub(r':\d+$', '', host) not in LOOPBACK:
            self.send_error(403, 'the chat answers on 127.0.0.1 only')
            return False
        return True

    # ---- the chat and the live page ---------------------------------------

    def _live(self, raw_path):
        """What an open page needs to keep itself current. `built` is the build on disk, read again
        only when the file changed; the page reloads when it is not its own."""
        if not self._own_page(loopback=True):
            return
        prefix, _, doc = raw_path.rpartition(LIVE_SUFFIX)
        if not DOC_RE.match(doc or ''):
            self.send_error(400, 'invalid doc id')
            return
        base = self._target_dir(prefix)
        if base is None:
            return
        q = urllib.parse.parse_qs(urllib.parse.urlsplit(self.path).query)
        page = (q.get('page') or [''])[0]
        after = int((q.get('after') or ['0'])[0]) if (q.get('after') or ['0'])[0].isdigit() else 0
        built = None
        if page and '/' not in page and page.endswith('.html'):
            full = os.path.join(base, page)
            try:
                st = os.stat(full)
                key, stamp = full, (st.st_mtime_ns, st.st_size)
                hit = self.server.fv_built.get(key)
                if hit and hit[0] == stamp:
                    built = hit[1]
                else:
                    with open(full, encoding='utf-8', errors='replace') as f:
                        m = FLOW_BLOB_RE.search(f.read(65536))
                    built = field_from_blob(m.group(1), 'built') if m and field_from_blob(m.group(1), 'doc') == doc else None
                    self.server.fv_built[key] = (stamp, built)
            except OSError:
                pass
        log = CHAT.read_log(base, doc)
        self._json(200, {'built': built, 'last': log[-1]['id'] if log else 0,
                         'read': CHAT.read_cursor(base, doc), 'agent': CHAT.agent_state(base, doc, log),
                         'chat': [m for m in log if m['id'] > after][-200:]})

    def _chat(self, raw_path):
        """One message from the human. Its pictures went up before it, through the asset PUT."""
        if not self._own_page(loopback=True):
            return
        if (self.headers.get('Content-Type') or '').split(';')[0].strip() != 'application/json':
            self.send_error(415, 'a message is application/json')
            return
        prefix, _, doc = raw_path.rpartition(CHAT_SUFFIX)
        if not DOC_RE.match(doc or ''):
            self.send_error(400, 'invalid doc id')
            return
        try:
            length = int(self.headers.get('Content-Length') or '')
        except ValueError:
            self.send_error(411, 'Content-Length required')
            return
        if length < 2 or length > CHAT_BODY_MAX:
            self.send_error(413, 'a message is at most 256 KB; pictures go up on their own')
            return
        base = self._target_dir(prefix)
        if base is None:
            return
        try:
            d = json.loads(self.rfile.read(length).decode('utf-8'))
            assert isinstance(d, dict)
        except (UnicodeDecodeError, ValueError, AssertionError):
            self.send_error(400, 'body is not a JSON object')
            return
        word = lambda v, n: v.strip()[:n] if isinstance(v, str) else ''
        images = []
        for i in (d.get('images') if isinstance(d.get('images'), list) else [])[:CHAT.IMAGES_MAX]:
            name = os.path.basename(str(i.get('file') or '')) if isinstance(i, dict) else ''
            if not ASSET_NAME.match(name) or not os.path.isfile(os.path.join(base, doc + '.assets', name)):
                self.send_error(400, 'a picture did not reach the disk: send it again')
                return
            num = lambda v: v if isinstance(v, int) and 0 < v < 100000 else 0
            images.append({'file': doc + '.assets/' + name, 'w': num(i.get('w')), 'h': num(i.get('h')),
                           'name': word(i.get('name'), 120)})
        text = word(d.get('text'), CHAT.TEXT_MAX)
        if not text and not images:
            self.send_error(400, 'an empty message')
            return
        msg = {'who': 'human', 'text': text}
        if images:
            msg['images'] = images
        ab = d.get('about') if isinstance(d.get('about'), dict) else {}
        about = {k: word(ab.get(k), n) for k, n in (('key', 200), ('label', 120), ('quote', 600)) if word(ab.get(k), n)}
        if about:
            msg['about'] = about
        if word(d.get('seen'), 120):
            msg['seen'] = word(d.get('seen'), 120)
        if word(d.get('cid'), 60):
            msg['cid'] = word(d.get('cid'), 60)
        rec = CHAT.append(base, doc, msg)
        waiter = waiter_alive(base, doc)
        print('CHAT %s  message %d · %s' % (os.path.relpath(CHAT.log_path(base, doc), self.server.fv_root).replace(os.sep, '/'),
              rec['id'], 'flowviz wait (pid %d) has it' % waiter if waiter else 'kept until flowviz wait runs'), flush=True)
        self._json(200, {'message': rec, 'agent': CHAT.agent_state(base, doc)})

    # ---- GET / directory index ------------------------------------------

    def do_GET(self):
        raw_path = urllib.parse.unquote(self.path.split('?', 1)[0])
        if LIVE_SUFFIX in raw_path:
            self._live(raw_path)
            return
        local_path = self.translate_path(self.path)
        if os.path.isdir(local_path):
            items = scan_deliverables(self.server.fv_root)
            body = render_index(self.server.fv_root, items)
            self.send_response(200)
            self.send_header('Content-Type', 'text/html; charset=utf-8')
            self.send_header('Content-Length', str(len(body)))
            self.send_header('Cache-Control', 'no-store')
            self.end_headers()
            self.wfile.write(body)
            return
        super().do_GET()

    # ---- PUT sidecar state -----------------------------------------------

    def _target_dir(self, prefix):
        """The served folder a page lives in, from the part of its PUT path before _flow/, or None."""
        root = self.server.fv_root
        dir_part = prefix.strip('/')
        target = os.path.realpath(os.path.join(root, dir_part)) if dir_part else root
        if target != root and not target.startswith(root + os.sep):
            self.send_error(403, 'path escapes the served directory')
            return None
        if not os.path.isdir(target):
            self.send_error(404, 'no such directory: %s' % dir_part)
            return None
        return target

    def _put_asset(self, raw_path):
        """One image, named by its own sha256: checked, then written once beside the page."""
        prefix, _, rest = raw_path.rpartition(ASSET_SUFFIX)
        doc, _, name = rest.partition('/')
        m = ASSET_NAME.match(name or '')
        if not DOC_RE.match(doc or '') or not m:
            self.send_error(400, 'an asset is <doc>/<sha256>.<png|jpg|gif|webp>')
            return
        try:
            length = int(self.headers.get('Content-Length') or '')
        except ValueError:
            self.send_error(411, 'Content-Length required')
            return
        if length < 1 or length > ASSET_MAX:
            self.send_error(413, 'an image must be 1 byte to 10 MB; the page compresses a larger one first')
            return
        body = self.rfile.read(length)
        if hashlib.sha256(body).hexdigest() != m.group(1):
            self.send_error(400, 'the image does not match the sha256 it was named by')
            return
        ext = m.group(2)
        ok = (body[:4] == b'RIFF' and body[8:12] == b'WEBP') if ext == 'webp' else body.startswith(
            {'png': (b'\x89PNG\r\n\x1a\n',), 'jpg': (b'\xff\xd8\xff',), 'gif': (b'GIF87a', b'GIF89a')}[ext])
        if not ok:
            self.send_error(415, 'the bytes are not a %s image' % ext)
            return
        target_dir = self._target_dir(prefix)
        if target_dir is None:
            return
        adir = os.path.join(target_dir, doc + '.assets')
        path = os.path.join(adir, name)
        root = self.server.fv_root
        with self.server.fv_lock:
            existed = os.path.exists(path)
            if not existed:                        # the same picture is the same name: never written twice
                os.makedirs(adir, exist_ok=True)
                fd, tmp = tempfile.mkstemp(prefix='.' + name, suffix='.tmp', dir=adir)
                with os.fdopen(fd, 'wb') as f:
                    f.write(body)
                    f.flush()
                    os.fsync(f.fileno())
                os.chmod(tmp, 0o644)
                os.replace(tmp, path)
        print('PUT %s  %s%s' % (os.path.relpath(path, root).replace(os.sep, '/'), fmt_kb(len(body)),
                                ' · already there' if existed else ''), flush=True)
        self.send_response(204 if existed else 201)
        self.send_header('Content-Length', '0')
        self.end_headers()

    def do_PUT(self):
        if not self._own_page():
            return
        raw_path = urllib.parse.unquote(self.path.split('?', 1)[0])
        if ASSET_SUFFIX in raw_path:
            self._put_asset(raw_path)
            return
        if PUT_SUFFIX not in raw_path:
            self.send_error(404, 'not a sidecar save path')
            return
        if self._save_state(raw_path, PUT_SUFFIX, 'PUT') is None:
            return
        self.send_response(204)
        self.send_header('Content-Length', '0')
        self.end_headers()

    # ---- POST send: the human hands the page back to the agent -----------

    def do_POST(self):
        """_flow/send/<doc>: save the state the body carries exactly as a PUT would, then leave
        <doc>.send.json beside the page. `flowviz wait` is watching for that file: it exits with the
        captures, and the agent that ran it in the background wakes up holding them. The answer says
        whether a waiter is alive, so the page can tell the human the agent has it, or will."""
        raw_path = urllib.parse.unquote(self.path.split('?', 1)[0])
        if CHAT_SUFFIX in raw_path:
            self._chat(raw_path)
            return
        if not self._own_page():
            return
        if SEND_SUFFIX not in raw_path:
            self._method_not_allowed()
            return
        saved = self._save_state(raw_path, SEND_SUFFIX, 'SEND')
        if saved is None:
            return
        target_dir, doc, data = saved
        root = self.server.fv_root
        send_path = os.path.join(target_dir, doc + '.send.json')
        at = datetime.now(timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ')
        with self.server.fv_lock:
            try:
                n = int(json.load(open(send_path, encoding='utf-8')).get('n', 0)) + 1
            except (OSError, ValueError, AttributeError):
                n = 1
            waiter = waiter_alive(target_dir, doc)
            rec = {'doc': doc, 'at': at, 'n': n, 'waiting': bool(waiter)}
            fd, tmp = tempfile.mkstemp(prefix='.%s.' % doc, suffix='.send.tmp', dir=target_dir)
            with os.fdopen(fd, 'w', encoding='utf-8') as f:
                json.dump(rec, f, indent=2)
            os.chmod(tmp, 0o644)
            os.replace(tmp, send_path)
        print('SEND %s  %s' % (os.path.relpath(send_path, root).replace(os.sep, '/'),
              'flowviz wait (pid %d) has it' % waiter if waiter else 'no agent waiting: it stays until flowviz wait runs'),
              flush=True)
        self._json(200, rec)

    def _save_state(self, raw_path, suffix, verb):
        """Write the state a request body carries to <doc>.flow.json. Returns (dir, doc, data), or
        None once an error has been sent."""
        prefix, _, doc = raw_path.rpartition(suffix)
        dir_part = prefix.strip('/')

        if not DOC_RE.match(doc or ''):
            self.send_error(400, 'invalid doc id')
            return

        length_header = self.headers.get('Content-Length')
        if length_header is None:
            self.send_error(411, 'Content-Length required')
            return
        try:
            length = int(length_header)
        except ValueError:
            self.send_error(400, 'invalid Content-Length')
            return
        if length < 0:
            self.send_error(400, 'invalid Content-Length')
            return
        if length > MAX_BODY:
            self.send_error(413, 'body exceeds 4 MB')
            return
        body = self.rfile.read(length)

        try:
            data = json.loads(body.decode('utf-8'))
        except (UnicodeDecodeError, ValueError) as e:
            self.send_error(400, 'body is not valid JSON (%s)' % e)
            return
        if not isinstance(data, dict):
            self.send_error(400, 'body must be a JSON object')
            return
        if data.get('doc') != doc:
            self.send_error(400, "body 'doc' field does not match the URL")
            return

        root = self.server.fv_root
        target_dir = os.path.realpath(os.path.join(root, dir_part)) if dir_part else root
        if target_dir != root and not target_dir.startswith(root + os.sep):
            self.send_error(403, 'path escapes the served directory')
            return
        if not os.path.isdir(target_dir):
            self.send_error(404, 'no such directory: %s' % dir_part)
            return

        sidecar_path = os.path.join(target_dir, doc + '.flow.json')
        key = (target_dir, doc)
        with self.server.fv_lock:
            # a tab opened before `flowviz relabel` still holds the old ids: saving it would put them back
            if os.path.exists(sidecar_path):
                try:
                    moved_at = json.load(open(sidecar_path, encoding='utf-8')).get('relabel') or ''
                except (OSError, ValueError, AttributeError):
                    moved_at = ''
                if moved_at and str(data.get('relabel') or '') < moved_at:
                    print('%s refused %s: this tab predates flowviz relabel %s; reload it'
                          % (verb, os.path.relpath(sidecar_path, root).replace(os.sep, '/'), moved_at), flush=True)
                    self.send_error(409, 'the ids moved (flowviz relabel %s): reload the page' % moved_at)
                    return None
            # an older page knows fewer keys (to-dos and added steps arrived in schema 5): carry over any
            # top-level key the body leaves out, so its save never erases what a newer page wrote
            if os.path.exists(sidecar_path):
                try:
                    disk = json.load(open(sidecar_path, encoding='utf-8'))
                except (OSError, ValueError):
                    disk = None
                if isinstance(disk, dict):
                    kept = [k for k in disk if k not in data]
                    for k in kept:
                        data[k] = disk[k]
                    if kept:
                        body = json.dumps(data, indent=2, ensure_ascii=False).encode('utf-8')
            need_backup_check = key not in self.server.fv_backed_up
            if need_backup_check and os.path.exists(sidecar_path):
                backup_dir = os.path.join(target_dir, '.flowviz', 'state-backup')
                os.makedirs(backup_dir, exist_ok=True)
                ts = datetime.now(timezone.utc).strftime('%Y%m%dT%H%M%SZ')
                backup_path = os.path.join(backup_dir, '%s.%s.json' % (doc, ts))
                shutil.copyfile(sidecar_path, backup_path)
                self.server.fv_backed_up.add(key)

            fd, tmp_path = tempfile.mkstemp(prefix='.%s.' % doc, suffix='.tmp', dir=target_dir)
            try:
                with os.fdopen(fd, 'wb') as f:
                    f.write(body)
                    f.flush()
                    os.fsync(f.fileno())
                os.chmod(tmp_path, 0o644)
                os.replace(tmp_path, sidecar_path)
            except Exception:
                try:
                    os.unlink(tmp_path)
                except OSError:
                    pass
                raise

        cap_n, done_n, note_n = sidecar_stats(data)
        todo_n, add_n = additions_stats(data)
        rel_sidecar = os.path.relpath(sidecar_path, root).replace(os.sep, '/')
        plural = lambda n, w: '%d %s%s' % (n, w, '' if n == 1 else 's')
        print('%s %s  %s · %d done · %s%s%s · %s'
              % (verb, rel_sidecar, plural(cap_n, 'capture'), done_n, plural(note_n, 'note'),
                 ' · %d added' % add_n if add_n else '', ' · %s open' % plural(todo_n, 'to-do') if todo_n else '',
                 fmt_kb(len(body))), flush=True)
        return target_dir, doc, data

    # ---- everything else is 405 ------------------------------------------

    def _method_not_allowed(self):
        self.send_response(405)
        self.send_header('Allow', 'GET, HEAD, PUT, POST')
        body = json.dumps({'error': 'method not allowed'}).encode('utf-8')
        self.send_header('Content-Type', 'application/json')
        self.send_header('Content-Length', str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    do_DELETE = _method_not_allowed
    do_PATCH = _method_not_allowed
    do_OPTIONS = _method_not_allowed


def main(argv=None):
    ap = argparse.ArgumentParser(prog='flowviz-serve.py',
                                  description='Serve a FLOW_VIZ folder on 127.0.0.1 so captures reach disk.')
    ap.add_argument('dir', help='folder to serve')
    ap.add_argument('--port', type=int, default=8787)
    ap.add_argument('--open', nargs='?', const='', default=None, metavar='FILE',
                     help='open the index (or FILE, relative to <dir>) in the default browser')
    args = ap.parse_args(argv)

    root = os.path.realpath(args.dir)
    if not os.path.isdir(root):
        print('flowviz-serve: no such directory: %s' % args.dir, file=sys.stderr)
        return 1

    def handler_factory(*a, **kw):
        return Handler(*a, directory=root, **kw)

    try:
        server = FlowVizServer(('127.0.0.1', args.port), handler_factory, root)
    except OSError as e:
        print('flowviz-serve: could not bind 127.0.0.1:%d (%s)' % (args.port, e), file=sys.stderr)
        return 1

    base_url = 'http://127.0.0.1:%d/' % args.port
    print('flowviz-serve: %s -> %s' % (root, base_url), flush=True)

    if args.open is not None:
        target = base_url if args.open == '' else base_url + urllib.parse.quote(args.open.lstrip('/'))
        webbrowser.open(target)

    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print('\nflowviz-serve: stopped.')
    finally:
        server.server_close()
    return 0


if __name__ == '__main__':
    sys.exit(main())
