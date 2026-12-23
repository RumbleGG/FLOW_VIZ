#!/usr/bin/env python3
"""flowviz say — the agent's side of the page's chat.

    flowviz say <NAME>.html "a note"       post a note while you work; prints what the human wrote meanwhile
    flowviz say <NAME>.html -              the same, the text read from stdin (quotes and backticks survive)
    flowviz say <NAME>.html                print the last 20 messages; marks nothing as read

The answer itself goes through `flowviz wait <NAME>.html --say "…"`, run in the background: it posts the
answer and listens again in one move, so a chat is never left with nobody on it.

The conversation is <doc>.chat.jsonl beside the page, one message a line, only ever appended to: by
`flowviz serve` for the human and by this file for the agent. It is not part of the page's state, because
the page writes that file whole and would erase an answer. .flowviz/chat/<doc>.json holds how far the
agent has read. serve and wait import this file, so the three never disagree.
"""
import argparse
import contextlib
import fcntl
import importlib.util
import json
import os
import re
import sys
from datetime import datetime, timezone

BIN = os.path.dirname(os.path.abspath(__file__))
HOME = os.path.expanduser('~')
TEXT_MAX = 20000
IMAGES_MAX = 12


def now():
    return datetime.now(timezone.utc).strftime('%Y-%m-%dT%H:%M:%S.%f')[:-3] + 'Z'


def log_path(base, doc):
    return os.path.join(base, doc + '.chat.jsonl')


def cursor_path(base, doc):
    return os.path.join(base, '.flowviz', 'chat', doc + '.json')


def read_log(base, doc):
    """Every message, oldest first. A line cut short by a crash is skipped, never fatal."""
    out = []
    try:
        with open(log_path(base, doc), encoding='utf-8') as f:
            for line in f:
                try:
                    m = json.loads(line)
                except ValueError:
                    continue
                if isinstance(m, dict) and isinstance(m.get('id'), int):
                    out.append(m)
    except OSError:
        pass
    return out


@contextlib.contextmanager
def locked(base, doc):
    """One writer at a time, across serve and the agent's commands."""
    d = os.path.join(base, '.flowviz', 'chat')
    os.makedirs(d, exist_ok=True)
    with open(os.path.join(d, doc + '.lock'), 'w') as f:
        fcntl.flock(f, fcntl.LOCK_EX)
        yield


def append(base, doc, msg):
    """Give the message its id and time and add it. The same `cid` twice is one message: the page
    may retry a send whose answer it never got."""
    with locked(base, doc):
        log = read_log(base, doc)
        if msg.get('cid'):
            for m in log:
                if m.get('cid') == msg['cid']:
                    return m
        rec = {'id': (log[-1]['id'] if log else 0) + 1, 'at': now()}
        rec.update(msg)
        path = log_path(base, doc)
        torn = False
        try:
            with open(path, 'rb') as f:
                f.seek(-1, os.SEEK_END)
                torn = f.read(1) != b'\n'
        except OSError:
            pass
        with open(path, 'a', encoding='utf-8') as f:
            f.write(('\n' if torn else '') + json.dumps(rec, ensure_ascii=False) + '\n')
            f.flush()
            os.fsync(f.fileno())
        return rec


def read_cursor(base, doc):
    try:
        c = json.load(open(cursor_path(base, doc), encoding='utf-8'))
        return {'read': int(c.get('read') or 0), 'at': c.get('at')}
    except (OSError, ValueError, AttributeError, TypeError):
        return {'read': 0, 'at': None}


def write_cursor(base, doc, read):
    os.makedirs(os.path.dirname(cursor_path(base, doc)), exist_ok=True)
    tmp = cursor_path(base, doc) + '.%d.tmp' % os.getpid()
    with open(tmp, 'w', encoding='utf-8') as f:
        json.dump({'read': read, 'at': now()}, f)
    os.replace(tmp, cursor_path(base, doc))


def unread(base, doc):
    c = read_cursor(base, doc)['read']
    return [m for m in read_log(base, doc) if m.get('who') == 'human' and m['id'] > c]


def take(base, doc, always=False):
    """The human's messages nobody has read, marked as read. `always` marks the moment even with no
    message: the agent also picks work up from send to agent."""
    with locked(base, doc):
        new = unread(base, doc)
        if new or always:
            write_cursor(base, doc, new[-1]['id'] if new else read_cursor(base, doc)['read'])
        return new


def waiter_alive(base, doc):
    """The pid of a `flowviz wait` watching this page, if one is alive, else None."""
    try:
        pid = int(open(os.path.join(base, '.flowviz', 'wait', doc + '.pid')).read().split()[0])
        os.kill(pid, 0)
        return pid
    except (OSError, ValueError, IndexError):
        return None


def agent_state(base, doc, log=None):
    """What the page may honestly tell the human:
         listening  a `flowviz wait` is alive: a message is read within a second
         working    the agent took something at `since` and has not given its answer yet
         away       neither: a message is kept until the next `flowviz wait`"""
    if waiter_alive(base, doc):
        return {'state': 'listening'}
    c = read_cursor(base, doc)
    if c['at']:
        log = read_log(base, doc) if log is None else log
        if not any(m.get('who') == 'agent' and m.get('kind') == 'reply' and m['at'] >= c['at'] for m in log):
            return {'state': 'working', 'since': c['at']}
    return {'state': 'away'}


# ---- the page this is about, and how a message reads in a terminal ------------

def captures_module():
    spec = importlib.util.spec_from_file_location('fvcaptures', os.path.join(BIN, 'flowviz-captures.py'))
    m = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(m)
    return m


def find_page(arg, die):
    """(absolute path, folder, doc id, the captures module) for a built page."""
    path = os.path.abspath(os.path.expanduser(arg))
    if not path.endswith('.html') or path.endswith('.src.html') or not os.path.isfile(path):
        die('give the built page: <NAME>.html')
    cm = captures_module()
    raw = open(path, encoding='utf-8', errors='replace').read()
    doc = cm.find_doc_id(raw, cm.parse_html(raw))
    if not doc:
        die('no doc id in %s' % arg)
    return path, os.path.dirname(path), doc, cm


def tilde(p):
    return p.replace(HOME, '~', 1) if p.startswith(HOME) else p


def show(m, base, cm):
    """One message as the agent reads it: what it is about, the words, then the pictures."""
    when = cm.fmt_time(m['at'])[0]
    who = 'human' if m.get('who') == 'human' else 'you'
    out = ['[%d] %s · %s' % (m['id'], who, when)]
    ab = m.get('about') or {}
    if ab.get('label'):
        out.append('    about: %s%s' % (ab['label'], ' (%s)' % ab['key'] if ab.get('key') else ''))
    if ab.get('quote'):
        out.append('    they selected: "%s"' % re.sub(r'\s+', ' ', ab['quote']))
    if m.get('seen') and not ab.get('key'):
        out.append('    on their screen: %s' % m['seen'])
    for line in (m.get('text') or '').splitlines():
        out.append('    ' + line)
    for i in m.get('images') or []:
        out.append('    image: %s (%s×%s)' % (os.path.join(base, i['file']), i.get('w', '?'), i.get('h', '?')))
    return '\n'.join(out)


def body(arg, die):
    text = (sys.stdin.read() if arg == '-' else arg).strip()
    if not text:
        die('nothing to say')
    if len(text) > TEXT_MAX:
        die('%d characters is a report, not an answer (limit %d)' % (len(text), TEXT_MAX))
    return text


def main():
    def die(msg, code=2):
        print('flowviz say: ' + msg, file=sys.stderr)
        sys.exit(code)

    ap = argparse.ArgumentParser(prog='flowviz say', description=__doc__.split('\n')[0])
    ap.add_argument('page', help='the built <NAME>.html the human has open')
    ap.add_argument('text', nargs='?', help='the note, or - to read it from stdin; leave out to print the chat')
    a = ap.parse_args()
    path, base, doc, cm = find_page(a.page, die)

    if a.text is None:
        log = read_log(base, doc)
        if not log:
            print('No chat on %s yet.' % tilde(path))
            return 0
        print('Chat on %s: %d message%s%s\n' % (tilde(path), len(log), '' if len(log) == 1 else 's',
              ', the last 20' if len(log) > 20 else ''))
        print('\n\n'.join(show(m, base, cm) for m in log[-20:]))
        n = len(unread(base, doc))
        if n:
            print('\n%d not read yet: flowviz wait takes %s.' % (n, 'it' if n == 1 else 'them'))
        return 0

    append(base, doc, {'who': 'agent', 'kind': 'note', 'text': body(a.text, die)})
    new = take(base, doc)
    print('Posted. The page still shows you as working: finish with flowviz wait %s --say "…"' % tilde(path))
    if new:
        print('\nThe human wrote meanwhile:\n\n' + '\n\n'.join(show(m, base, cm) for m in new))
    return 0


if __name__ == '__main__':
    sys.exit(main())
