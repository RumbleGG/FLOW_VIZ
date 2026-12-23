/* ===========================================================================
   FLOW_VIZ — chat.js. Two things a served page can do that a file cannot:
     · talk to the agent that is listening (`flowviz wait`), in words, by voice, with pictures;
     · update itself when that agent rebuilds it, keep the reader's place, and mark what changed.

   It runs BEFORE flow.js and draw.js, because it reads the page as it was written (`MAP`): that
   is what an update is compared with. It then does nothing until flow.js calls FVCHAT.join().

   One request keeps it current: GET _flow/live/<doc>?page=…&after=<last id>, every second or two,
   answered by `flowviz serve` with { built, last, read:{read,at}, agent:{state,since}, chat:[…] }.
   A message goes out as POST _flow/chat/<doc>; its pictures go before it, as any pasted image does.
   The conversation lives in <doc>.chat.jsonl, never in the page's state: the page writes that file
   whole and would erase an answer.

   An update is a reload that puts everything back, not a patch of the page: flow.js and draw.js
   bind once, and a page patched under them would be one no audit has ever measured. It never
   happens while the human is typing, talking or selecting: then it waits, and says it is ready.

   Voice stays on this Mac. `processLocally` is always on, and a browser that cannot do that gets
   no microphone button: there is no fall-back to a speech service on somebody's server.
   =========================================================================== */
(function () {
  'use strict';
  var FLOW = window.FLOW || {}, DOC = FLOW.doc || 'untitled', HTML = document.documentElement;
  var TAB = 'flowviz-chat:' + DOC, HOP = 'flowviz-live:' + DOC;
  var SIDE_AT = 1000, WIDTH = 400;           // the panel is 372 px wide, with 14 px each side
  var A = null, P = null, R = {}, btn = null, bar = null, barT = null;
  var C = { on: false, open: false, up: true, old: false, last: 0, read: { read: 0, at: null }, agent: { state: 'away' },
            msgs: [], updates: [], seen: 0, draft: '', images: [], about: null, quote: null, no: '', pending: null,
            settled: null, tried: null, stamp: null, sending: false, rec: null, voice: null, say: '' };

  function $(s, r) { return (r || document).querySelector(s); }
  function $$(s, r) { return Array.prototype.slice.call((r || document).querySelectorAll(s)); }
  function store(k, v) { try { sessionStorage.setItem(k, JSON.stringify(v)); return true; } catch (e) { return false; } }
  function load(k) { try { return JSON.parse(sessionStorage.getItem(k) || 'null'); } catch (e) { return null; } }
  function svg(d) {
    return '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + d + '</svg>';
  }
  var I = {
    x: svg('<path d="M6 6l12 12M18 6L6 18"/>'), add: svg('<path d="M12 5v14M5 12h14"/>'), up: svg('<path d="M12 19V6M6 11.5L12 5.5l6 6"/>'),
    mic: svg('<rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5.5 11.5a6.5 6.5 0 0 0 13 0M12 18v3"/>'),
    stop: svg('<rect x="7" y="7" width="10" height="10" rx="2" fill="currentColor"/>')
  };

  /* ── the places on the page, as written ─────────────────────────────────── */
  function hash(s) {
    var n = 0x811c9dc5;
    for (var i = 0; i < s.length; i++) { n ^= s.charCodeAt(i); n = Math.imul(n, 0x01000193) >>> 0; }
    return n.toString(36);
  }
  function said(el, without) {
    var c = el.cloneNode(true);
    if (without) $$(without, c).forEach(function (x) { x.remove(); });
    return c.textContent + $$('img', c).map(function (i) { return i.getAttribute('data-sha256') || ''; }).join(' ');
  }
  /* every place an update can name. `sigs` also reads what each one says; without it this is only
     the where, asked on every open, resize and selection */
  function places(sigs) {
    var out = [], had = {};
    function put(key, label, el, text) {
      if (!el || had[key]) return;
      had[key] = 1;
      out.push({ key: key, label: label, el: el, sig: sigs ? hash(String(text()).replace(/\s+/g, ' ').trim()) : '' });
    }
    var card = $('.card');
    if (card) {
      put('card:title', 'Title', $('h1', card), function () { return said($('h1', card)); });
      $$('[data-slot]', card).forEach(function (s) {
        var k = s.previousElementSibling;
        put('card:' + s.getAttribute('data-slot'), k && k.classList.contains('k') ? k.textContent.trim() : s.getAttribute('data-slot'), s, function () { return said(s); });
      });
      var v = $('.vitals', card), n = $('.next', card);
      if (v) put('card:vitals', 'Numbers', v, function () { return said(v); });
      if (n) put('card:next', 'Next', n, function () { return said(n); });
    }
    $$('figure.fv-drawing').forEach(function (fig) {
      var sp, js = $('script[type="application/json"]', fig);
      try { sp = JSON.parse(js.textContent); } catch (e) { return; }
      var id = sp.id || 'drawing', depth = {};
      if (sigs) $$('.fv-depth section[data-for]', fig).forEach(function (s) { depth[s.getAttribute('data-for')] = said(s); });
      put(id + '/', 'Drawing: ' + (sp.name || sp.title || id), fig, function () { return [sp.title, sp.lede, JSON.stringify(sp.zones || [])].join(' '); });
      (function walk(c, seg) {
        var at = id + '/' + (seg ? seg + '/' : ''), nm = {};
        (c.nodes || []).forEach(function (x) { nm[x.id] = x.label || x.id; put(at + 'node:' + x.id, x.label || x.id, fig, function () { return JSON.stringify(x) + (depth[x.id] || ''); }); });
        (c.edges || []).forEach(function (x) { put(at + 'edge:' + x.id, (nm[x.from] || x.from) + ' → ' + (nm[x.to] || x.to), fig, function () { return JSON.stringify(x) + (depth['edge:' + x.id] || ''); }); });
        (c.flows || []).forEach(function (f) {
          (f.steps || []).forEach(function (x, i) { if (x.id) put(at + 'step:' + x.id, (f.label || 'Flow') + ', step ' + (i + 1), fig, function () { return JSON.stringify(x); }); });
        });
        if (!seg) Object.keys(c.segments || {}).forEach(function (k) { walk(c.segments[k], k); });
      })(sp, '');
    });
    $$('details.row[data-row]').forEach(function (d) {
      put('row:' + d.dataset.row, 'Row ' + d.dataset.row, d, function () { return said(d, 'li.step,figure.fv-drawing'); });
    });
    $$('li.step[data-step]').forEach(function (li) { put('step:' + li.dataset.step, 'Step ' + li.dataset.step, li, function () { return said(li); }); });
    var res = $('section.results');
    if (res) put('results', 'Results', res, function () { return said(res, 'li.step,figure.fv-drawing'); });
    return out;
  }
  function mapOf(list) {
    var m = {};
    list.forEach(function (p) { m[p.key] = [p.sig, p.label]; });
    return m;
  }
  var MAP = /^https?:$/.test(location.protocol) ? mapOf(places(true)) : {};

  function compare(was, now) {
    var out = [];
    Object.keys(now).forEach(function (k) {
      if (!was[k]) out.push({ key: k, label: now[k][1], how: 'new' });
      else if (was[k][0] !== now[k][0]) out.push({ key: k, label: now[k][1], how: 'changed' });
    });
    Object.keys(was).forEach(function (k) { if (!now[k]) out.push({ key: k, label: was[k][1], how: 'gone' }); });
    return out;
  }

  /* ── keeping current ────────────────────────────────────────────────────── */
  var PAGE = '', pollT = null, polling = false, lastTalk = 0, dead = false;
  var known = false, drawn = false;          // flowviz serve has named itself; the drawings are mounted
  try { PAGE = decodeURIComponent(location.pathname.split('/').pop()); } catch (e) {}
  function every() {
    if (!C.up || C.old) return 5000;
    if (document.hidden) return 10000;
    return C.open || Date.now() - lastTalk < 300000 ? 1000 : 2000;
  }
  function again(ms) { clearTimeout(pollT); if (!dead && known) pollT = setTimeout(poll, ms === undefined ? every() : ms); }
  function poll() {
    clearTimeout(pollT);
    if (polling || dead || !known || !drawn) return;
    polling = true;
    var ctl = new AbortController(), t = setTimeout(function () { ctl.abort(); }, 5000);
    fetch('_flow/live/' + DOC + '?page=' + encodeURIComponent(PAGE) + '&after=' + C.last, { cache: 'no-store', signal: ctl.signal })
      .then(function (r) {
        if (r.ok) return r.json();
        var v = /^flowviz-serve\/(\d+)\.(\d+)/.exec(r.headers.get('Server') || '');
        // a serve from before the chat says 404; anything that is not serve has no chat at all
        if (r.status === 404 && v && +v[1] === 0 && +v[2] < 7) { C.old = true; button(); paintHead(); return null; }
        if (!v || r.status === 403) { stop(); return null; }
        throw new Error('HTTP ' + r.status);
      })
      .then(function (j) { if (j) { C.old = false; heard(j); } })
      .catch(function () { if (C.up) { C.up = false; paintHead(); } })
      .then(function () { clearTimeout(t); polling = false; again(); });
  }
  function heard(j) {
    var first = !C.on, was = JSON.stringify([C.agent, C.read, C.up, C.old]);
    C.on = true; C.up = true; C.agent = j.agent || { state: 'away' }; C.read = j.read || C.read;
    if (j.last < C.last) { C.msgs = []; C.last = 0; again(0); }        // the log was moved away: start over
    var fresh = add(j.chat || []);
    button();
    if (fresh.length || was !== JSON.stringify([C.agent, C.read, C.up, C.old])) { paintHead(); paintLog(); }
    var back = fresh.filter(function (m) { return m.who === 'agent' && m.id > C.seen; });
    if (C.open && !document.hidden) seen();
    else if (back.length && (!first || C.back)) {
      notice(bar && !bar.hidden && bar.dataset.k === 'shown' ? 'Page updated, and the agent answered' : 'The agent answered',
        'Open', function () { open(true); }, 12000);
    }
    badge();
    /* a build counts once two answers in a row agree on it: an agent often builds twice in a breath */
    var stamp = j.built;
    if (stamp && stamp !== FLOW.built) {
      if (C.settled === stamp) C.pending = stamp;
      C.settled = stamp;
    } else { C.settled = null; C.pending = null; }
    if (C.pending) offer();
    else if (bar && bar.dataset.k === 'ready') bar.hidden = true;
    if (C.settled && !C.pending) again(500);
  }
  function add(list) {
    var fresh = [];
    list.forEach(function (m) {
      if (C.msgs.some(function (x) { return x.id === m.id; })) return;
      C.msgs.push(m); fresh.push(m); C.last = Math.max(C.last, m.id);
    });
    if (fresh.length) { C.msgs.sort(function (a, b) { return a.id - b.id; }); lastTalk = Date.now(); keep(); }
    return fresh;
  }
  function seen() {
    if (C.seen === C.last) return;
    C.seen = C.last;
    try { localStorage.setItem(TAB + ':seen', String(C.seen)); } catch (e) {}
  }
  function unseen() { return C.msgs.filter(function (m) { return m.who === 'agent' && m.id > C.seen; }).length; }

  /* ── the update: when, and what is put back ─────────────────────────────── */
  function field(el) { return !!(el && el.matches && el.matches('input:not([type=checkbox]):not([type=radio]):not([type=button]),textarea,select,[contenteditable="true"]')); }
  var down = false;
  document.addEventListener('pointerdown', function () { down = true; }, true);
  ['pointerup', 'pointercancel', 'dragend', 'blur'].forEach(function (n) { window.addEventListener(n, function () { down = false; }, true); });
  /* why a reload would interrupt the human now, or '' */
  function busy() {
    if (C.rec) return 'talking';
    if (C.sending || C.draft.trim() || C.images.length) return 'writing';
    if (A.busy()) return 'open';
    if (window.FVDRAW && FVDRAW.playing && FVDRAW.playing()) return 'watching';
    if (!document.hidden) {
      var a = document.activeElement, s = window.getSelection && getSelection();
      if (field(a) && !(P && P.contains(a))) return 'typing';
      if (s && !s.isCollapsed && String(s).trim()) return 'selecting';
      if (down) return 'pressing';
    }
    return '';
  }
  function offer() {
    if (C.tried !== C.pending && !busy()) { hop(); return; }
    if (bar && !bar.hidden && bar.dataset.k === 'ready') return;
    notice('Update ready', 'Show it', hop, 0, 'ready');
  }
  function anchor() {
    var best = null, h = window.innerHeight;
    places().forEach(function (p) {
      var r = p.el.getBoundingClientRect();
      if (!r.height || r.bottom <= 60 || r.top > h) return;
      if (!best || (r.top <= h * 0.3 && r.top >= best.top - 1)) best = { key: p.key, top: r.top };
    });
    return best;
  }
  function folds() {
    var n = {};
    return $$('details').filter(function (d) { return !(P && P.contains(d)) && !d.closest('.fv-drawer,.audit'); }).map(function (d) {
      var o = d.closest('li.step[data-step],details.row[data-row]'), k = !o ? '' : o.dataset.step ? 'step:' + o.dataset.step : 'row:' + o.dataset.row;
      n[k] = (n[k] || 0) + 1;
      return { key: k + '#' + n[k], el: d };
    });
  }
  var hopping = false;
  function hop() {
    if (hopping) return;
    hopping = true;
    var ta = R.ta, foc = P && P.contains(document.activeElement);
    C.tried = C.pending;
    keep();
    var ok = store(HOP, { at: Date.now(), from: FLOW.built, map: MAP, anchor: anchor(), y: window.scrollY,
      folds: folds().map(function (f) { return [f.key, f.el.open]; }),
      drawings: window.FVDRAW && FVDRAW.keep ? FVDRAW.keep() : [], drawer: window.FVDRAW && FVDRAW.current ? FVDRAW.current() : null,
      caret: foc && ta ? [ta.selectionStart, ta.selectionEnd] : null });
    if (!ok) console.log('[flowviz] the place could not be kept: this tab refuses storage');
    Promise.race([A.flush(), new Promise(function (r) { setTimeout(r, 1200); })]).then(function () { location.reload(); });
  }
  function landed(h) {
    var by = {};
    (h.folds || []).forEach(function (f) { by[f[0]] = f[1]; });
    folds().forEach(function (f) { if (f.key in by && f.el.open !== by[f.key]) f.el.open = by[f.key]; });
    if (window.FVDRAW && FVDRAW.back) {
      FVDRAW.back(h.drawings);
      if (h.drawer) FVDRAW.show(h.drawer.key, 'open');
    }
    var p = h.anchor && places().filter(function (x) { return x.key === h.anchor.key; })[0];
    if (p) window.scrollBy(0, p.el.getBoundingClientRect().top - h.anchor.top); else window.scrollTo(0, h.y || 0);
    if (h.caret && C.open && R.ta) { R.ta.focus({ preventScroll: true }); try { R.ta.setSelectionRange(h.caret[0], h.caret[1]); } catch (e) {} }

    var what = compare(h.map || {}, MAP);
    if (!what.length) return;                 // rebuilt, and nothing the human reads is different
    var u = C.updates[C.updates.length - 1], lastMsg = C.msgs[C.msgs.length - 1];
    if (u && Date.now() - Date.parse(u.at) < 180000 && !(lastMsg && lastMsg.at > u.at)) {     // one job, several builds
      what.forEach(function (w) { u.items = u.items.filter(function (x) { return x.key !== w.key; }).concat(w); });
      u.at = new Date().toISOString();
    } else C.updates.push({ at: new Date().toISOString(), items: what });
    C.updates = C.updates.slice(-20);
    keep(); paintLog();
    glow(what);
    if (!C.open) {
      var first = what.filter(function (w) { return w.how !== 'gone'; })[0];
      notice('Page updated: ' + what[0].label + (what.length > 1 ? ' and ' + (what.length - 1) + ' more' : ''),
        first ? 'Go there' : 'OK', function () { if (first) go(first.key); }, 9000, 'shown');
    }
  }
  function markable(p) { return p.el.matches('details.row') ? $('summary', p.el) : p.el; }
  function glow(what) {
    var seenOn = window.IntersectionObserver && new IntersectionObserver(function (es) {
      es.forEach(function (e) {
        if (!e.isIntersecting) return;
        seenOn.unobserve(e.target); e.target.classList.add('fv-upd');
        e.target.addEventListener('animationend', function () { e.target.classList.remove('fv-upd'); }, { once: true });
      });
    }, { threshold: 0.2 });
    var all = places();
    what.forEach(function (w) {
      if (w.how === 'gone') return;
      if (/\/(.*\/)?(node|edge|step):/.test(w.key)) { if (window.FVDRAW) FVDRAW.show(w.key, 'glow'); return; }
      var p = all.filter(function (x) { return x.key === w.key; })[0];
      if (p && seenOn && !p.el.matches('figure')) seenOn.observe(markable(p));
    });
  }
  function go(key) {
    if (/\/(.*\/)?(node|edge|step):/.test(key) && window.FVDRAW && FVDRAW.show(key, 'open')) return;
    var p = places().filter(function (x) { return x.key === key; })[0];
    if (!p) { A.toast('That is no longer on the page'); return; }
    for (var d = p.el; d; d = d.parentElement) if (d.tagName === 'DETAILS') d.open = true;
    p.el.scrollIntoView({ block: p.el.offsetHeight > window.innerHeight * 0.7 ? 'start' : 'center' });
    A.flashEl(markable(p));
  }

  function notice(text, act, fn, ms, kind) {
    if (!bar) {
      bar = document.createElement('div');
      bar.className = 'fv-live'; bar.setAttribute('role', 'status');
      bar.innerHTML = '<span></span><button type="button"></button>';
      document.body.appendChild(bar);
    }
    clearTimeout(barT);
    bar.dataset.k = kind || '';
    $('span', bar).textContent = text;
    var b = $('button', bar);
    b.textContent = act;
    b.onclick = function () { bar.hidden = true; fn(); };
    bar.hidden = false;
    if (ms) barT = setTimeout(function () { if (bar.dataset.k !== 'ready') bar.hidden = true; }, ms);
  }

  /* ── the button and the panel ───────────────────────────────────────────── */
  function button() {
    if (!btn) {
      var sep = document.createElement('span'); sep.className = 'sep';
      btn = document.createElement('button');
      btn.id = 'flowChat'; btn.type = 'button';
      btn.innerHTML = '<i></i>chat<b></b>';
      A.pill.appendChild(sep); A.pill.appendChild(btn);
      // the press may clear the selection it is about, so it is read on the way down
      btn.addEventListener('pointerdown', function () { selected(true); });
      btn.addEventListener('click', function () {
        if (C.old) { A.toast('This flowviz serve predates the chat: stop it and start it again'); return; }
        if (C.open) close(); else open(true);
      });
    }
    btn.setAttribute('aria-expanded', C.open ? 'true' : 'false');
    btn.dataset.agent = C.old || !C.up ? 'away' : C.agent.state;
    btn.title = C.old ? 'Restart flowviz serve to chat with the agent' : STATE[C.up ? C.agent.state : 'down'][0];
  }
  var title0 = document.title;
  function badge() {
    var n = C.open && !document.hidden ? 0 : unseen();
    if (btn) $('b', btn).textContent = n ? String(n) : '';
    document.title = (n ? '(' + n + ') ' : '') + title0;
  }
  var STATE = {
    listening: ['The agent is listening', ''],
    working: ['The agent is working', ''],
    away: ['No agent is listening', 'What you send is kept, and read when one is.'],
    down: ['Not connected', 'flowviz serve is not answering. Your words stay here.']
  };
  function side() { return window.innerWidth >= SIDE_AT; }
  function width() { return C.open && side() ? WIDTH : 0; }
  /* the page makes room, and what the human was reading stays where it was */
  function room() {
    var a = anchor();
    HTML.classList.toggle('fv-chatting', C.open);
    if (C.open) { HTML.style.setProperty('--fv-chat', width() + 'px'); HTML.setAttribute('data-chat', side() ? 'side' : 'foot'); }
    else { HTML.style.removeProperty('--fv-chat'); HTML.removeAttribute('data-chat'); }
    if (window.FVDRAW && FVDRAW.redock) { if (C.open && !side() && FVDRAW.current()) FVDRAW.close(); else FVDRAW.redock(); }
    var p = a && places().filter(function (x) { return x.key === a.key; })[0];
    if (p) window.scrollBy(0, p.el.getBoundingClientRect().top - a.top);
  }
  function panel() {
    if (P) return P;
    P = document.createElement('aside');
    P.className = 'fv-chat'; P.id = 'flowChatPanel'; P.hidden = true;
    P.setAttribute('aria-label', 'Chat with the agent');
    P.innerHTML =
      '<div class="fvc-hd"><span class="d"></span><p role="status"><span></span><small></small></p>' +
      '<button class="fvc-x" type="button" aria-label="Close the chat" title="Close (Esc)">' + I.x + '</button></div>' +
      '<div class="fvc-log" role="log" aria-live="polite" tabindex="-1"></div>' +
      '<div class="fvc-ft"><div class="fvc-say" hidden></div><div class="fvc-box">' +
      '<div class="fvc-chip" hidden><span></span><button type="button" aria-label="Do not mention this">' + I.x + '</button></div>' +
      '<div class="fvc-th"></div>' +
      '<textarea rows="1" aria-label="Message to the agent" placeholder="Ask, or ask for a change"></textarea>' +
      '<div class="fvc-row"><button class="fvc-i pic" type="button" aria-label="Add a picture" title="Add a picture, or paste or drop one">' + I.add + '</button>' +
      '<span class="sp" role="status"></span>' +
      '<button class="fvc-i mic" type="button" hidden></button>' +
      '<button class="fvc-i send" type="button" aria-label="Send" title="Send (Enter)">' + I.up + '</button></div></div></div>';
    document.body.appendChild(P);
    R = { st: $('.fvc-hd p span', P), sub: $('.fvc-hd small', P), log: $('.fvc-log', P), say: $('.fvc-say', P), chip: $('.fvc-chip', P), th: $('.fvc-th', P),
          ta: $('textarea', P), mic: $('.mic', P), send: $('.send', P), sp: $('.sp', P) };
    R.ta.value = C.draft;
    wire();
    micLook();
    return P;
  }
  function open(focus, now) {
    panel();
    C.open = true;
    P.classList.toggle('now', !!now);
    P.hidden = false;
    room(); button(); paintHead(); paintLog(true); paintBox(); seen(); badge(); keep();
    if (bar && bar.dataset.k !== 'ready') bar.hidden = true;
    if (focus) R.ta.focus({ preventScroll: true });
    voice();
    again(0);
  }
  function close() {
    if (!C.open) return;
    talk(false);
    var had = P.contains(document.activeElement);
    C.open = false; P.hidden = true;
    room(); button(); keep();
    if (had && btn) btn.focus({ preventScroll: true });
  }
  /* what survives a reload of this tab, an update or the human's own */
  function keep() {
    store(TAB, { open: C.open, draft: C.draft, images: C.images.filter(function (i) { return i.file; }), updates: C.updates,
      tried: C.tried, quote: C.quote, msgs: C.msgs.slice(-40), agent: C.agent, read: C.read });
  }

  /* ── what it is about: the box that is open, or the words that are selected ─ */
  function placeOf(node) {
    var el = node && (node.nodeType === 1 ? node : node.parentElement), best = null;
    if (!el) return null;
    places().forEach(function (p) { if (p.el.contains(el) && !/\/(.*\/)?(node|edge|step):/.test(p.key)) best = p; });     // the last is the innermost
    return best;
  }
  var lastSel = null;
  function selected(use) {
    var s = window.getSelection && getSelection(), t = s && !s.isCollapsed ? String(s).replace(/\s+/g, ' ').trim() : '';
    var n = s && s.anchorNode, e = n && (n.nodeType === 1 ? n : n.parentElement);
    if (t.length > 2 && e && !e.closest('.fv-chat,.pill,.audit,textarea,input')) {
      var dr = e.closest('.fv-drawer') && window.FVDRAW && FVDRAW.current(), p = dr || placeOf(n);
      lastSel = { quote: t.slice(0, 600), key: p && p.key, label: p && p.label, at: Date.now() };
    }
    if (lastSel && (use || C.open) && Date.now() - lastSel.at < 60000) { C.quote = lastSel; lastSel = null; C.no = ''; }
  }
  function about() {
    var d = window.FVDRAW && FVDRAW.current ? FVDRAW.current() : null, q = C.quote;
    var a = q ? { key: q.key || undefined, label: q.label || 'this page', quote: q.quote } : d;
    return a && C.no !== (a.quote || a.key) ? a : null;
  }
  function onScreen() {
    var best = null, h = window.innerHeight;
    places().forEach(function (p) {
      var r = p.el.getBoundingClientRect();
      if (r.height && r.top < h * 0.45 && r.bottom > h * 0.25 && !/\/(.*\/)?(node|edge|step):/.test(p.key)) best = p;
    });
    return best ? best.label : '';
  }

  /* ── drawing the panel ──────────────────────────────────────────────────── */
  function el(tag, cls, text) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text !== undefined) n.textContent = text;
    return n;
  }
  /* an answer is text, never markup: `code` and **bold** are the only two marks, built as nodes */
  function prose(text) {
    var d = el('div', 'tx');
    String(text || '').split(/(`[^`\n]+`|\*\*[^*\n]+\*\*)/).forEach(function (s) {
      if (/^`[^`\n]+`$/.test(s)) d.appendChild(el('code', '', s.slice(1, -1)));
      else if (/^\*\*[^*\n]+\*\*$/.test(s)) d.appendChild(el('b', '', s.slice(2, -2)));
      else if (s) d.appendChild(document.createTextNode(s));
    });
    return d;
  }
  function paintHead() {
    if (!P) return;
    var k = C.up ? C.agent.state : 'down', w = STATE[k], sub = w[1];
    if (k === 'working' && C.agent.since) {
      sub = 'Picked this up at ' + A.ptTime(C.agent.since) + (Date.now() - Date.parse(C.agent.since) > 900000 ? ', nothing back yet' : '');
    }
    P.dataset.agent = k;
    if (R.st.textContent !== w[0]) R.st.textContent = w[0];
    if (R.sub.textContent !== sub) R.sub.textContent = sub;
  }
  function paintLog(end) {
    if (!P) return;
    var L = R.log, low = end || L.scrollHeight - L.scrollTop - L.clientHeight < 60;
    L.textContent = '';
    var items = C.msgs.map(function (m) { return { at: m.at, m: m }; }).concat(C.updates.map(function (u) { return { at: u.at, u: u }; }))
      .sort(function (a, b) { return a.at < b.at ? -1 : a.at > b.at ? 1 : 0; });
    if (!items.length) {
      var e = el('div', 'fvc-none');
      e.innerHTML = '<p><b>Ask about anything here, or ask for a change.</b></p><p>Click a box or select some words first, and the agent knows what you mean.</p>';
      L.appendChild(e);
    }
    var mine = C.msgs.filter(function (m) { return m.who === 'human'; }).pop();
    items.forEach(function (it) {
      if (it.u) { L.appendChild(update(it.u)); return; }
      var m = it.m, d = el('div', 'fvc-m ' + (m.who === 'human' ? 'human' : 'agent') + (m.kind === 'note' ? ' note' : ''));
      if (m.about && m.about.label) {
        var ab = el('span', 'fvc-ab', m.about.label);
        if (m.about.quote) ab.appendChild(el('q', '', m.about.quote));
        d.appendChild(ab);
      }
      if (m.text) d.appendChild(prose(m.text));
      if (m.images && m.images.length) {
        var g = el('div', 'fvc-pics');
        m.images.forEach(function (i) {
          var a = el('a'), im = el('img');
          a.href = im.src = i.file; a.target = '_blank'; a.rel = 'noopener';
          im.alt = i.name || 'picture'; if (i.w && i.h) { im.width = i.w; im.height = i.h; im.style.width = 'auto'; im.style.height = 'auto'; }
          im.addEventListener('load', function () { if (low) L.scrollTop = L.scrollHeight; });
          a.appendChild(im); g.appendChild(a);
        });
        d.appendChild(g);
      }
      d.title = A.ptTime(m.at);
      L.appendChild(d);
      // the answer itself says it was read
      if (m === mine && !C.msgs.some(function (x) { return x.who === 'agent' && x.kind === 'reply' && x.id > m.id; })) L.appendChild(el('div', 'fvc-at', m.id <= C.read.read ? 'Read' : C.agent.state === 'working' ? 'Next in line' : 'Sent, not read yet'));
    });
    if (C.up && C.agent.state === 'working') { var w = el('div', 'fvc-work'); w.innerHTML = '<i></i><i></i><i></i>'; w.setAttribute('aria-hidden', 'true'); L.appendChild(w); }
    if (low) L.scrollTop = L.scrollHeight;
  }
  function update(u) {
    var d = el('div', 'fvc-up', 'Page updated at ' + A.ptTime(u.at)), g = el('div'), show = u.items.slice(0, 6);
    show.forEach(function (w) {
      if (w.how === 'gone') { g.appendChild(el('span', 'gone', w.label)); return; }
      var b = el('button', '', w.label + (w.how === 'new' ? ' (new)' : ''));
      b.type = 'button'; b.title = 'Go there'; b.dataset.go = w.key;
      g.appendChild(b);
    });
    if (u.items.length > show.length) g.appendChild(el('span', '', 'and ' + (u.items.length - show.length) + ' more'));
    d.appendChild(g);
    return d;
  }
  function paintBox() {
    if (!P) return;
    var a = about();
    R.chip.hidden = !a;
    if (a) $('span', R.chip).textContent = a.quote ? '“' + a.quote + '”' : a.label;
    R.chip.title = a ? (a.quote ? 'About the words you selected in ' + a.label : 'About ' + a.label) : '';
    R.send.disabled = C.sending || !(C.draft.trim() || C.images.length);
    R.th.textContent = '';
    C.images.forEach(function (i, k) {
      var f = el('figure', i.file ? '' : 'up'), im = el('img'), x = el('button');
      im.src = i.file || i.url; im.alt = i.name || 'picture'; x.type = 'button'; x.innerHTML = I.x; x.setAttribute('aria-label', 'Remove this picture'); x.dataset.drop = k;
      f.appendChild(im); f.appendChild(x); R.th.appendChild(f);
    });
    R.ta.style.height = 'auto';
    R.ta.style.height = Math.min(168, R.ta.scrollHeight) + 'px';
    P.classList.toggle('talking', !!C.rec);
    R.sp.textContent = C.rec ? 'Listening' : '';
  }
  /* one line above the box, for what the human has to know or decide; '' takes it away */
  function tell(text, bad, acts) {
    R.say.textContent = '';
    R.say.hidden = !text;
    R.say.classList.toggle('bad', !!bad);
    if (!text) return;
    R.say.appendChild(el('div', '', text));
    (acts || []).forEach(function (a) {
      var b = el('button', '', a[0]); b.type = 'button';
      b.addEventListener('click', a[1]); R.say.appendChild(b);
    });
  }

  /* ── pictures and sending ───────────────────────────────────────────────── */
  function pictures(files) {
    files = Array.prototype.slice.call(files || []).filter(function (f) { return f && /^image\//.test(f.type || ''); });
    if (!files.length) { tell('Only pictures can go with a message.', true); return; }
    files.slice(0, Math.max(0, 12 - C.images.length)).forEach(function (f) {
      var rec = { url: URL.createObjectURL(f), name: f.name && !/^image\.\w+$/.test(f.name) ? f.name : '' };
      C.images.push(rec);
      rec.done = A.prepare(f).then(function (p) {
        return p.blob.arrayBuffer().then(A.sha256hex).then(function (sha) {
          rec.w = p.w; rec.h = p.h;
          return A.upload({ sha256: sha, type: p.type }, p.blob).then(function (ok) {
            if (!ok) throw new Error('it could not be saved');
            rec.file = DOC + '.assets/' + sha + '.' + A.ext[p.type];
          });
        });
      }).then(function () { keep(); paintBox(); return true; }, function (e) {
        C.images = C.images.filter(function (x) { return x !== rec; });
        paintBox(); tell('That picture was not added: ' + ((e && e.message) || 'it could not be read') + '.', true);
        return false;
      });
    });
    paintBox();
  }
  function send() {
    if (C.sending || !(C.draft.trim() || C.images.length)) return;
    talk(false, true);
    C.sending = true; tell(''); paintBox();
    var a = about(), text = C.draft.trim(), cid = Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
    Promise.all(C.images.map(function (i) { return i.file ? true : i.done; })).then(function (ok) {
      if (ok.indexOf(false) >= 0) throw new Error('a picture did not go through');
      return A.flush();
    }).then(function () {
      return fetch('_flow/chat/' + DOC, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({
        text: text, cid: cid, about: a || undefined, seen: onScreen() || undefined,
        images: C.images.map(function (i) { return { file: i.file, w: i.w, h: i.h, name: i.name }; }) }) });
    }).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (j) { if (!r.ok) throw new Error(j.error || 'HTTP ' + r.status); return j; });
    }).then(function (j) {
      C.sending = false; C.draft = ''; C.images = []; C.quote = null; C.no = '';
      R.ta.value = '';
      C.agent = j.agent || C.agent;
      add([j.message]); seen(); keep(); paintHead(); paintLog(true); paintBox(); again(400);
    }).catch(function (e) {
      C.sending = false; paintBox();
      tell('Not sent: ' + (e && e.message === 'Failed to fetch' ? 'flowviz serve is not answering' : (e && e.message) || 'something went wrong') + '. Your words are still here.', true);
    });
  }

  /* ── voice, on this Mac only ────────────────────────────────────────────── */
  var SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  var LANG = navigator.language || 'en-US', ear = null;
  function deafen() { if (ear) ear.deaf = true; }
  function voice() {
    if (C.voice !== null) return;
    if (!SR || !SR.available || !SR.install || !('processLocally' in SR.prototype)) { C.voice = 'none'; micLook(); return; }
    C.voice = '';
    (function ask(lang, next) {
      SR.available({ langs: [lang], processLocally: true }).then(function (a) {
        if (a === 'unavailable' && next) { ask(next); return; }
        LANG = lang; C.voice = a === 'unavailable' ? 'none' : a; micLook();
      }).catch(function () { C.voice = 'none'; micLook(); });
    })(LANG, /^en-US$/i.test(LANG) ? '' : 'en-US');
  }
  function micLook() {
    if (!P) return;
    R.mic.hidden = !C.voice || C.voice === 'none';
    R.mic.innerHTML = C.rec ? I.stop : I.mic;
    R.mic.title = C.rec ? 'Stop listening' : 'Talk: your words appear as you speak, and stay on this Mac';
    R.mic.setAttribute('aria-label', C.rec ? 'Stop listening' : 'Talk instead of typing');
    R.mic.setAttribute('aria-pressed', C.rec ? 'true' : 'false');
  }
  function fetchPack() {
    tell('Getting the speech pack…');
    C.voice = 'downloading';
    SR.install({ langs: [LANG], processLocally: true }).then(function (ok) {
      C.voice = ok ? 'available' : 'downloadable';
      if (ok) tell('Ready. Press the microphone and talk.');
      else tell('Chrome could not get the speech pack. Try again, or use Dictation from the Edit menu.', true, [['Try again', fetchPack]]);
    }).catch(function (e) { C.voice = 'downloadable'; tell('Chrome could not get the speech pack: ' + ((e && e.message) || 'no reason given') + '.', true, [['Try again', fetchPack]]); });
  }
  function talk(on, sending) {
    if (!on) {
      var r = C.rec;
      if (sending) deafen();                  // the words are gone already: a late correction must not come back
      if (!r) return;
      r.want = false;
      C.rec = null;
      try { r.sr.stop(); } catch (e) {}
      micLook(); paintBox();
      return;
    }
    if (C.voice === 'downloading') { tell('Chrome is still getting the speech pack.'); return; }
    if (C.voice !== 'available') {
      tell('Your voice becomes text on this Mac, and the sound is never sent anywhere. Chrome needs its speech pack for that, once: about 60 MB.', false,
        [['Download it', fetchPack], ['Not now', function () { tell(''); }]]);
      return;
    }
    tell(''); deafen();
    listen({ want: true, base: C.draft, quick: 0 });
  }
  function listen(r) {
    var sr = new SR(), t0 = Date.now();
    r.sr = sr; C.rec = ear = r;
    sr.lang = LANG; sr.continuous = true; sr.interimResults = true; sr.processLocally = true;
    // the words so far are the text: the last correction may only come at the stop, or never
    sr.onresult = function (e) {
      if (r.deaf || r.sr !== sr) return;
      var t = Array.prototype.map.call(e.results, function (x) { return x[0].transcript.trim(); }).join(' ').trim();
      C.draft = r.base.replace(/\s+$/, '') + (r.base.trim() && t ? ' ' : '') + t;
      R.ta.value = C.draft; R.ta.scrollTop = R.ta.scrollHeight;
      keep(); paintBox();
    };
    sr.onerror = function (e) {
      var why = { 'not-allowed': 'The microphone is blocked for this page. Allow it from the icon at the left of the address bar.',
                  'service-not-allowed': 'This browser does not allow speech to text here.', 'audio-capture': 'No microphone was found.',
                  'language-not-supported': 'The speech pack for ' + LANG + ' is not on this Mac.' }[e.error];
      if (e.error === 'language-not-supported') C.voice = 'downloadable';
      if (why) { r.want = false; tell(why, true); }
    };
    // Chrome ends a session by itself after a silence: carry on until the human presses stop
    sr.onend = function () {
      if (r.sr !== sr) return;
      r.quick = Date.now() - t0 < 400 ? r.quick + 1 : 0;
      if (r.want && r.quick < 4) { r.base = C.draft; listen(r); return; }
      if (C.rec === r) { C.rec = null; micLook(); paintBox(); if (r.want) tell('The microphone stopped by itself. Press it to go on.', true); }
    };
    try { sr.start(); } catch (e) { r.want = false; C.rec = null; tell('The microphone did not start: ' + e.message, true); }
    micLook(); paintBox();
  }

  /* ── events ─────────────────────────────────────────────────────────────── */
  function wire() {
    $('.fvc-x', P).addEventListener('click', close);
    R.send.addEventListener('click', send);
    R.mic.addEventListener('click', function () { talk(!C.rec); R.ta.focus({ preventScroll: true }); });
    $('.pic', P).addEventListener('click', function () {
      var f = document.createElement('input');
      f.type = 'file'; f.accept = 'image/*'; f.multiple = true;
      f.addEventListener('change', function () { pictures(f.files); R.ta.focus({ preventScroll: true }); });
      f.click();
    });
    $('button', R.chip).addEventListener('click', function () { var a = about(); C.no = a ? a.quote || a.key : ''; C.quote = null; paintBox(); R.ta.focus({ preventScroll: true }); });
    R.th.addEventListener('click', function (e) { var b = e.target.closest('[data-drop]'); if (b) { C.images.splice(+b.dataset.drop, 1); keep(); paintBox(); R.ta.focus({ preventScroll: true }); } });
    R.log.addEventListener('click', function (e) { var b = e.target.closest('[data-go]'); if (b) go(b.dataset.go); });
    R.ta.addEventListener('input', function () {
      C.draft = R.ta.value;
      talk(false, true);                      // typing takes over from talking
      keep(); paintBox();
    });
    // nothing typed or pressed in here is a shortcut of the page's
    P.addEventListener('keydown', function (e) {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); if (C.rec) talk(false); else close(); return; }
      if (e.target === R.ta && e.key === 'Enter' && !e.shiftKey && !e.altKey && !e.isComposing) { e.preventDefault(); send(); }
      e.stopPropagation();
    });
    P.addEventListener('dragover', function (e) {
      if (Array.prototype.indexOf.call((e.dataTransfer && e.dataTransfer.types) || [], 'Files') < 0) return;
      e.preventDefault(); e.stopPropagation(); e.dataTransfer.dropEffect = 'copy'; P.classList.add('drag');
    });
    P.addEventListener('dragleave', function (e) { if (!P.contains(e.relatedTarget)) P.classList.remove('drag'); });
    P.addEventListener('drop', function (e) {
      if (!e.dataTransfer || !e.dataTransfer.files.length) return;
      e.preventDefault(); e.stopPropagation(); P.classList.remove('drag'); pictures(e.dataTransfer.files);
    });
  }
  function wirePage() {
    // a picture pasted while the chat is open goes to it, unless a field of the page has the caret
    document.addEventListener('paste', function (e) {
      if (!C.open || !e.clipboardData) return;
      var t = e.target, here = P.contains(t);
      if (!here && field(t)) return;
      if ((e.clipboardData.getData('text/plain') || '').trim()) return;
      var f = Array.prototype.slice.call(e.clipboardData.files || []).filter(function (x) { return /^image\//.test(x.type); });
      if (!f.length) return;
      e.preventDefault(); pictures(f); R.ta.focus({ preventScroll: true });
    });
    var sel = null, say = '';
    document.addEventListener('selectionchange', function () { clearTimeout(sel); sel = setTimeout(function () { selected(false); if (C.open) paintBox(); }, 250); });
    // the chip follows the box that is open, wherever the click came from
    function follow() { setTimeout(function () { var a = about(), k = a ? a.quote || a.key : ''; if (C.open && k !== say) paintBox(); say = k; }, 0); }
    document.addEventListener('click', follow, true);
    document.addEventListener('keyup', follow, true);
    document.addEventListener('visibilitychange', function () { if (!document.hidden) { if (C.open) seen(); badge(); again(0); } });
    window.addEventListener('focus', function () { again(0); });
    window.addEventListener('resize', function () { if (C.open) room(); });
  }

  function stop() {
    dead = true; clearTimeout(pollT);
    if (C.open) close();
    if (btn) { if (btn.previousSibling) btn.previousSibling.remove(); btn.remove(); btn = null; }
    if (bar) bar.hidden = true;
  }
  function join(api) {
    A = api;
    if (window.FLOWVIZ) window.FLOWVIZ.auditHooks.push(audit);
    if (!A.served() || /[?&]audit=1/.test(location.search)) return;
    var t = load(TAB) || {}, h = load(HOP);
    try { sessionStorage.removeItem(HOP); } catch (e) {}
    C.draft = t.draft || ''; C.images = t.images || []; C.updates = t.updates || []; C.tried = t.tried || null; C.quote = t.quote || null;
    C.agent = t.agent || C.agent; C.read = t.read || C.read;      // as last heard, for the second before it asks
    C.msgs = t.msgs || []; C.last = C.msgs.length ? C.msgs[C.msgs.length - 1].id : 0;
    try { C.seen = +localStorage.getItem(TAB + ':seen') || 0; } catch (e) {}
    if (h && Date.now() - h.at > 60000) h = null;
    C.back = !!h;
    if (C.tried === FLOW.built) C.tried = null;          // the build it reloaded for is this one
    wirePage();
    // the panel is back before the first paint, so an update does not blink; the rest waits for the drawings
    if (t.open) { button(); open(false, true); }
    var after = function () { setTimeout(function () { drawn = true; if (h) landed(h); poll(); }, 0); };
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', after); else after();
  }

  /* ── the audit: the panel is opened on this very page, and must cover none of it ─ */
  function audit(add) {
    var bad = [], o0 = C.open, y0 = window.scrollY, was = { p: P, open: o0 };
    function hit(a, b) { return a.left < b.right - 1 && b.left < a.right - 1 && a.top < b.bottom - 1 && b.top < a.bottom - 1; }
    panel(); P.classList.add('now'); C.open = true; P.hidden = false; room();
    var c = P.getBoundingClientRect(), b = document.body.getBoundingClientRect();
    // the room the page may use, not only what this page happens to fill: a report is narrower than the window
    var free = HTML.getBoundingClientRect().right - parseFloat(getComputedStyle(HTML).paddingRight);
    if (side() && Math.max(b.right, free) > c.left + 1) bad.push('the page');
    if (hit(c, A.pill.getBoundingClientRect())) bad.push('the pill');
    if (c.left < 0 || c.right > window.innerWidth || c.bottom > window.innerHeight || c.top < 0) bad.push('cut off by the window');
    var f = window.FVDRAW && FVDRAW.keep && places().filter(function (p) { return /^[^/]+\/node:/.test(p.key) && p.el.getBoundingClientRect().width; })[0];
    if (f && FVDRAW.show(f.key, 'open')) {
      var d = $('.fv-drawer.on'), tr = d.style.transition;
      d.style.transition = 'none'; void d.offsetWidth;
      if (hit(c, d.getBoundingClientRect())) bad.push('the panel of ' + f.label);
      if (hit(d.getBoundingClientRect(), A.pill.getBoundingClientRect())) bad.push('the pill, by the panel beside it');
      FVDRAW.close();
      void d.offsetWidth; d.style.transition = tr;
    }
    C.open = was.open; P.hidden = !C.open; room();
    if (!was.p) { P.remove(); P = null; R = {}; }
    window.scrollTo(0, y0);
    add('page covered by the chat', bad.length ? bad.length + ' (' + bad.join('; ') + ')' : 0, '0', !bad.length);
  }

  window.FVCHAT = { join: join, stop: stop, ready: function () { known = true; poll(); }, width: width, giveWay: function () { if (C.open && !side()) close(); } };
})();
