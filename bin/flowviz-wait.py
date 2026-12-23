#!/usr/bin/env python3
"""flowviz wait — listen to a served page: until the human writes in its chat or presses send to agent.

    flowviz wait <NAME>.html [--say TEXT] [--timeout MIN]

Run it as a background command right after `flowviz serve`: it sits quietly until the human writes in
the page's **chat** or presses **send to agent**, then prints it and exits 0. A chat message prints alone:
the words, what they are about, and the path of each picture. A send prints the whole `flowviz captures`
readout. An agent harness that wakes its agent when a background command ends (Claude Code does) hands
that agent the words at the moment they were written. Run it again to listen for more: `--say` posts
your answer in the chat first (`--say -` reads it from stdin).

How it knows about a send: the page POSTs its state to `flowviz serve`, which saves it and writes <doc>.send.json
beside the page. This command takes that file (it moves to .flowviz/sent/<doc>/), so a send made while
no agent was waiting is picked up by the next `flowviz wait` at once, and each send is read once. While
it runs it leaves its pid in .flowviz/wait/<doc>.pid, so the page can tell the human the agent has it.
The chat works the same way through <doc>.chat.jsonl (see flowviz-say.py): each message is read once.

Exit 0: something came, and is printed. Exit 3: --timeout passed with nothing sent. Exit 2: not a page.
"""
import argparse
import atexit
import json
import os
import shutil
import signal
import subprocess
import sys
import time
import importlib.util

BIN = os.path.dirname(os.path.abspath(__file__))


def die(msg, code=2):
    print('flowviz wait: ' + msg, file=sys.stderr)
    sys.exit(code)


def say_module():
    spec = importlib.util.spec_from_file_location('fvsay', os.path.join(BIN, 'flowviz-say.py'))
    m = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(m)
    return m


PROTOCOL = '''
Act on it. If it asks for a change, edit %(src)s, then build and audit: the page they have open
updates by itself. While a longer job runs, `%(bin)s say %(page)s "..."` posts a note.
When you are done, run this in the background. It posts your answer (two or three plain sentences) and
listens again, so the chat is never left with nobody on it:

    %(bin)s wait %(page)s --say "..."'''


def main():
    ap = argparse.ArgumentParser(prog='flowviz wait', description=__doc__.split('\n')[0])
    ap.add_argument('page', help='the built <NAME>.html the human has open, served')
    ap.add_argument('--say', metavar='TEXT', help='post this answer in the chat first; - reads it from stdin')
    ap.add_argument('--timeout', type=float, metavar='MIN', help='give up after this many minutes (default: never)')
    a = ap.parse_args()

    chat = say_module()
    html_path, base, doc, cm = chat.find_page(a.page, die)
    say = chat.body(a.say, die) if a.say is not None else None
    send_path = os.path.join(base, doc + '.send.json')

    # say we are here, for as long as we are: serve reads this to tell the human the agent has it
    wdir = os.path.join(base, '.flowviz', 'wait')
    os.makedirs(wdir, exist_ok=True)
    pid_path = os.path.join(wdir, doc + '.pid')
    with open(pid_path, 'w') as f:
        f.write('%d\n' % os.getpid())

    def gone(*_):
        try:
            if open(pid_path).read().split()[0] == str(os.getpid()):
                os.unlink(pid_path)
        except (OSError, IndexError):
            pass
    atexit.register(gone)
    for sig in (signal.SIGTERM, signal.SIGHUP):
        signal.signal(sig, lambda *_: sys.exit(130))

    shown = chat.tilde(html_path)
    if say:                       # after the pid: the page goes from working straight to listening
        chat.append(base, doc, {'who': 'agent', 'kind': 'reply', 'text': say})

    def something():
        return os.path.exists(send_path) or bool(chat.unread(base, doc))
    if not something():
        print('flowviz wait: %slistening to %s%s' % ('answer posted; ' if say else '',
            shown, ' (up to %g min)' % a.timeout if a.timeout else ''), flush=True)
    deadline = time.time() + a.timeout * 60 if a.timeout else None
    try:
        while not something():
            if deadline and time.time() > deadline:
                print('flowviz wait: nothing came in %g min. Run it again to keep waiting, or read what is there '
                      'with flowviz captures %s' % (a.timeout, shown))
                return 3
            time.sleep(0.5)
    except KeyboardInterrupt:
        return 130

    # the chat first: a message is printed alone, because the captures did not change by asking
    sent = os.path.exists(send_path)
    new = chat.take(base, doc, always=sent)
    if new:
        print('The human wrote in the chat on %s:\n' % shown)
        print('\n\n'.join(chat.show(m, base, cm) for m in new))
    if not sent:
        gone()
        src = html_path[:-len('.html')] + '.src.html'
        print(PROTOCOL % {'src': chat.tilde(src), 'page': shown, 'bin': chat.tilde(os.path.join(BIN, 'flowviz'))}, flush=True)
        return 0
    if new:
        print()

    # take the send, so it is read once: it moves to .flowviz/sent/<doc>/<UTC>.json
    try:
        rec = json.load(open(send_path, encoding='utf-8'))
    except (OSError, ValueError):
        rec = {}
    sent_dir = os.path.join(base, '.flowviz', 'sent', doc)
    os.makedirs(sent_dir, exist_ok=True)
    stamp = (rec.get('at') or time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime())).replace('-', '').replace(':', '')
    shutil.move(send_path, os.path.join(sent_dir, stamp + '.json'))
    gone()

    at = rec.get('at')
    when = cm.fmt_time(at)[0] if at else 'just now'
    print('The human pressed send to agent on %s at %s%s.' % (
        shown, when, ' (pressed %d times since the last wait; this is the latest)' % rec['n'] if rec.get('n', 1) > 1 else ''))
    print('Read every capture, note, added step and to-do below, then act on them.\n', flush=True)
    r = subprocess.run([sys.executable, os.path.join(BIN, 'flowviz-captures.py'), html_path])
    return 0 if r.returncode == 0 else r.returncode


if __name__ == '__main__':
    sys.exit(main())
