/* ===========================================================================
   FLOW_VIZ — draw.js
   Mounts every figure.fv-drawing: one JSON spec and one div.fv-depth of HTML
   sections. Everything else is drawn and wired here — grid layout, orthogonal
   routing, lanes, motion, peek, drawer, walkthrough, sequence, segments and
   notes — so a fix reaches every drawing on a plain rebuild.

   Layout is pure functions over a spec (window.FVDRAW.layout / crossings /
   throughBoxes), so the audit measures every canvas, segments included,
   without drawing any of them.

   State goes through window.FLOWVIZ (flow.js) when it is there:
     state.notes['<drawing>/[<segment>/]<node|edge|step>:<id>'] = {text, at}
     state.ui.draw[<drawing>] = {flow, view, labels, times, key}
     state.ui.motion === false   ->  <html class="still">
   Without flow.js the same shape lives in localStorage only.
   =========================================================================== */
(function () {
  'use strict';
  /* this runtime's own source, so "Copy HTML" can carry it into a wiki page */
  var SRC = (document.currentScript && document.currentScript.textContent) || '';
  /* one runtime per page: a pasted drawing on a FLOW_VIZ page, or several pasted
     drawings on one wiki page, hand their figures to whichever loaded first */
  if (window.__fvDraw && window.__fvDraw.mount) {
    var again = function () { window.__fvDraw.mount(); };
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', again); else again();
    return;
  }
  var NS = 'http://www.w3.org/2000/svg';
  /* one grid for every drawing: agents place boxes in cells, never in pixels */
  var G = { cw: 240, ch: 132, nw: 172, nh: 56, px: 22, py: 18, r: 10, lane: 4.5 };
  /* a box's icon and label are one group, centred in the box, with 9px to spare each side */
  var ICON = 36, IGAP = 8;
  var LABEL_ROOM = G.nw - 2 * 9 - ICON - IGAP;   // width a box label may use before it shrinks
  var KIND = { client: 'client', edge: 'edge', service: 'service', data: 'data', stream: 'stream', external: 'ext',
              threat: 'threat' };
  var KIND_NAME = { client: 'Client', edge: 'Edge', service: 'Service', data: 'Data', stream: 'Event stream', external: 'External',
                   threat: 'Threat' };
  /* "type" is the author's own word for a box; the kind only sets its tint */
  function typeOf(n) { return typeof n.type === 'string' && n.type.trim() || KIND_NAME[n.kind] || 'Box'; }
  /* "shape" is the outline, "holds" what is inside a box: SPEC §2.4. Drawn, listed in the Key,
     and kept by the still picture; an unknown shape or a "holds" that is no list draws a plain box */
  var SHAPE = { person: 'A person', doc: 'A document', gate: 'A check or a gate', store: 'Storage' };
  function shapeOf(n) { return n && typeof n.shape === 'string' && SHAPE.hasOwnProperty(n.shape) ? n.shape : null; }
  function holdsOf(n) { return n && Array.isArray(n.holds) ? n.holds.filter(function (x) { return typeof x === 'string' && x.trim(); }) : []; }
  var TIP = 15;                                       // how far a gate's sides point out
  function roomOf(n) { return LABEL_ROOM - (shapeOf(n) === 'gate' ? 8 : 0); }
  var TONES = ['f1', 'f2', 'f3'];
  /* what the change a drawing explains did to a box: an ink tag on its foot, apart
     from the kind tint (fill) and a result (border and corner glyph) — SPEC §2.4 */
  var STATUS = { new: { tag: 'NEW', word: 'Added by this change' },
                 changed: { tag: 'CHANGED', word: 'Changed by this change' },
                 removed: { tag: 'REMOVED', word: 'Removed by this change' } };
  /* the cap tiers (SPEC §2.2): a report's spine and Results drawing, a report's
     detail drawing, and every other canvas. bin/flowviz-audit.py holds the same
     numbers in TIERS: change both. */
  var TIER = { page: { boxes: 12, flows: 3, steps: 9 }, spine: { boxes: 9, flows: 3, steps: 9 },
               detail: { boxes: 20, flows: 2, steps: 20 } };
  var reduce = window.matchMedia ? window.matchMedia('(prefers-reduced-motion: reduce)') : { matches: false };

  /* ── helpers ───────────────────────────────────────────────────────────── */
  function $(s, r) { return (r || document).querySelector(s); }
  function $$(s, r) { return Array.prototype.slice.call((r || document).querySelectorAll(s)); }
  function el(tag, attrs, parent) {
    var n = document.createElementNS(NS, tag);
    for (var k in attrs) if (attrs[k] != null) n.setAttribute(k, attrs[k]);
    if (parent) parent.appendChild(n);
    return n;
  }
  function h(tag, cls, html, parent) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (html != null) n.innerHTML = html;
    if (parent) parent.appendChild(n);
    return n;
  }
  function f(n) { return Math.round(n * 10) / 10; }
  function esc(s) {
    return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;')
      .replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }
  /* a text's width; where it is not laid out (a hidden view) it is measured from its font */
  var MEAS = null;
  function textW(t) {
    var w = t.getComputedTextLength();
    if (w) return w;
    var cs = window.getComputedStyle(t), s = t.textContent || '';
    if (!MEAS) MEAS = document.createElement('canvas').getContext('2d');
    MEAS.font = cs.fontStyle + ' ' + cs.fontWeight + ' ' + cs.fontSize + ' ' + cs.fontFamily;
    return MEAS.measureText(s).width + (parseFloat(cs.letterSpacing) || 0) * s.length;
  }
  function words(s) { return String(s || '').trim().split(/\s+/).filter(Boolean).length; }
  function ease(k) { return k < 0.5 ? 4 * k * k * k : 1 - Math.pow(-2 * k + 2, 3) / 2; }
  function tone(i) { return TONES[i % TONES.length]; }
  function kindVar(k) { return 'var(--' + (KIND[k] || 'service') + ')'; }
  function icon(name) { return '<svg aria-hidden="true"><use href="#i-' + esc(name) + '"/></svg>'; }

  /* ── state bridge ──────────────────────────────────────────────────────── */
  var FV = window.FLOWVIZ || null;
  var LKEY = 'flowviz:' + ((window.FLOW && window.FLOW.doc) || 'drawing');
  var local = null, saveT = null;
  function state() {
    if (!FV && window.FLOWVIZ) FV = window.FLOWVIZ;
    if (FV && FV.state) return FV.state;
    if (!local) {
      try { local = JSON.parse(localStorage.getItem(LKEY) || '{}') || {}; } catch (e) { local = {}; }
    }
    return local;
  }
  function save() {
    if (FV && FV.save) { FV.save(); return; }
    clearTimeout(saveT);
    saveT = setTimeout(function () {
      try { local.savedAt = new Date().toISOString(); localStorage.setItem(LKEY, JSON.stringify(local)); } catch (e) {}
    }, 400);
  }
  function uiAll() { var s = state(); if (!s.ui || typeof s.ui !== 'object') s.ui = {}; return s.ui; }
  function uiDraw(id) { var u = uiAll(); if (!u.draw || typeof u.draw !== 'object') u.draw = {}; return (u.draw[id] = u.draw[id] || {}); }
  function notes() { var s = state(); if (!s.notes || typeof s.notes !== 'object') s.notes = {}; return s.notes; }
  function noteText(n) { return n == null ? '' : typeof n === 'string' ? n : (n.text || ''); }
  function motionOn() { return uiAll().motion !== false; }
  function still() { return !motionOn() || reduce.matches; }
  function ptTime(iso) {
    if (FV && FV.ptTime) return FV.ptTime(iso);
    var d = new Date(iso);
    return isNaN(d.getTime()) ? '' : d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  }

  /* ── geometry: pure, over a spec ───────────────────────────────────────── */
  function cellBox(at) {
    var cx = G.px + at[0] * G.cw + G.cw / 2, cy = G.py + at[1] * G.ch + G.ch / 2;
    return { cx: cx, cy: cy, x: cx - G.nw / 2, y: cy - G.nh / 2, w: G.nw, h: G.nh };
  }
  function sidePoint(b, side, off) {
    var tip = b.tip ? b.tip * Math.min(1, Math.abs(off) / (b.h / 2)) : 0;      // a line off a gate's middle ends on its slope
    if (side === 'r') return { x: b.x + b.w - tip, y: b.cy + off };
    if (side === 'l') return { x: b.x + tip, y: b.cy + off };
    if (side === 'b') return { x: b.cx + off, y: b.y + b.h };
    return { x: b.cx + off, y: b.y };
  }
  function outline(g, shape, b) {
    var X = b.x, Y = b.y, W = X + b.w, H = Y + b.h, my = Y + b.h / 2;
    function path(d, cls) { el('path', { class: 'shape' + (cls || ''), 'stroke-linejoin': 'round', d: d }, g); }
    if (shape === 'doc') {
      path(['M', X + 10, Y, 'H', W - 15, 'L', W, Y + 15, 'V', H - 10, 'Q', W, H, W - 10, H, 'H', X + 10, 'Q', X, H, X, H - 10, 'V', Y + 10, 'Q', X, Y, X + 10, Y, 'Z'].join(' '));
      path(['M', W - 15, Y, 'V', Y + 11, 'Q', W - 15, Y + 15, W - 11, Y + 15, 'H', W].join(' '), ' fold');
    } else if (shape === 'gate') {
      path(['M', X + TIP, Y, 'H', W - TIP, 'L', W, my, 'L', W - TIP, H, 'H', X + TIP, 'L', X, my, 'Z'].join(' '));
    } else if (shape === 'store') {
      path(['M', X, Y + 7, 'C', X, Y - 3, W, Y - 3, W, Y + 7, 'V', H - 7, 'C', W, H + 3, X, H + 3, X, H - 7, 'Z'].join(' '));
      path(['M', X, Y + 7, 'C', X, Y + 17, W, Y + 17, W, Y + 7].join(' '), ' fold');
    } else el('rect', { class: 'shape', x: X, y: Y, width: b.w, height: b.h, rx: shape === 'person' ? b.h / 2 : 12 }, g);
  }
  function zoneRect(z) {
    var c = z.cols || [0, 0], r = z.rows || [0, 0];
    return { x: G.px + c[0] * G.cw + 8, y: G.py + r[0] * G.ch + 6,
             w: (c[1] - c[0] + 1) * G.cw - 16, h: (r[1] - r[0] + 1) * G.ch - 12 };
  }
  /* a zone's tag: a pill tucked into the corner its "tag" names. Text width is
     measured by the caller; this is where the pill's fixed edge and band sit */
  var ZPAD = 9, ZTAG_H = 18;
  function zoneTag(z, r) {
    var tag = z.tag || 'tl', right = tag[1] === 'r', bottom = tag[0] === 'b';
    var y0 = bottom ? r.y + r.h - 8 - ZTAG_H : r.y + 8;
    return { right: right, edge: right ? r.x + r.w - 12 : r.x + 12, y0: y0, y1: y0 + ZTAG_H };
  }
  /* a connection leaves the side that faces its target; bends live in the gutter */
  function plan(e, nodes) {
    var a = nodes[e.from], b = nodes[e.to];
    if (!a || !b || !a.at || !b.at) return null;
    var dc = b.at[0] - a.at[0], dr = b.at[1] - a.at[1];
    if (!dc && !dr) return null;
    var kind = e.route;
    if (kind === 'h' && dr) kind = 'hvh';
    if (kind === 'v' && dc) kind = 'vhv';
    if ((kind === 'hvh' || kind === 'vhv') && (!dc || !dr)) kind = null;
    if (kind !== 'h' && kind !== 'v' && kind !== 'hvh' && kind !== 'vhv') {
      kind = dr === 0 ? 'h' : dc === 0 ? 'v' : Math.abs(dc) >= Math.abs(dr) ? 'hvh' : 'vhv';
    }
    var horiz = kind === 'h' || kind === 'hvh';
    return {
      e: e, a: a, b: b, kind: kind,
      sa: horiz ? (dc > 0 ? 'r' : 'l') : (dr > 0 ? 'b' : 't'),
      sb: horiz ? (dc > 0 ? 'l' : 'r') : (dr > 0 ? 't' : 'b')
    };
  }
  function layout(spec) {
    var nodes = {}, boxes = {};
    (spec.nodes || []).forEach(function (n) {
      if (!n || !n.id) return;
      nodes[n.id] = n;
      if (!Array.isArray(n.at)) return;
      boxes[n.id] = cellBox(n.at);
      if (shapeOf(n) === 'gate') boxes[n.id].tip = TIP;
    });
    var grid = spec.grid || { cols: 1, rows: 1 };
    var plans = [], sides = {};
    (spec.edges || []).forEach(function (e) { var p = plan(e, nodes); if (p) plans.push(p); });
    plans.forEach(function (p) {
      (sides[p.e.from + ':' + p.sa] = sides[p.e.from + ':' + p.sa] || []).push({ p: p, end: 'a' });
      (sides[p.e.to + ':' + p.sb] = sides[p.e.to + ':' + p.sb] || []).push({ p: p, end: 'b' });
    });
    /* straight connections own the centre of a side; bent ones fan out beside them */
    Object.keys(sides).forEach(function (k) {
      var list = sides[k], side = k.slice(k.lastIndexOf(':') + 1), horiz = side === 'l' || side === 'r';
      var self = nodes[k.slice(0, k.lastIndexOf(':'))], selfKey = horiz ? self.at[1] : self.at[0];
      function key(it) { var o = it.end === 'a' ? it.p.b : it.p.a; return horiz ? o.at[1] : o.at[0]; }
      function isStraight(it) { return it.p.kind === 'h' || it.p.kind === 'v'; }
      var straight = list.filter(isStraight), bent = list.filter(function (it) { return !isStraight(it); });
      straight.forEach(function (it) { it.p['off' + it.end] = 0; });
      if (straight.length) {
        bent.filter(function (it) { return key(it) < selfKey; })
          .sort(function (m, n) { return key(n) - key(m); })
          .forEach(function (it, i) { it.p['off' + it.end] = -14 * (i + 1); });
        bent.filter(function (it) { return key(it) >= selfKey; })
          .sort(function (m, n) { return key(m) - key(n); })
          .forEach(function (it, i) { it.p['off' + it.end] = 14 * (i + 1); });
      } else {
        bent.sort(function (m, n) { return key(m) - key(n); })
          .forEach(function (it, i) { it.p['off' + it.end] = (i - (bent.length - 1) / 2) * 14; });
      }
    });
    plans.forEach(function (p) {
      var A = boxes[p.e.from], B = boxes[p.e.to];
      var P0 = sidePoint(A, p.sa, p.offa || 0), P3 = sidePoint(B, p.sb, p.offb || 0), pts;
      if (p.kind === 'h' || p.kind === 'v') pts = [P0, P3];
      else if (p.kind === 'hvh') {
        var mx = (P0.x + P3.x) / 2;
        pts = [P0, { x: mx, y: P0.y }, { x: mx, y: P3.y }, P3];
      } else {
        var my = (P0.y + P3.y) / 2;
        pts = [P0, { x: P0.x, y: my }, { x: P3.x, y: my }, P3];
      }
      p.pts = pts.filter(function (q, i) { return !i || Math.hypot(q.x - pts[i - 1].x, q.y - pts[i - 1].y) > 0.5; });
      p.lanes = p.e.both
        ? [{ dir: 1, pts: offsetPoly(p.pts, G.lane) }, { dir: -1, pts: offsetPoly(p.pts.slice().reverse(), G.lane) }]
        : [{ dir: 1, pts: p.pts }];
    });
    return {
      spec: spec, nodes: nodes, boxes: boxes, plans: plans,
      zones: (spec.zones || []).map(function (z) { return { z: z, r: zoneRect(z) }; }),
      W: G.px * 2 + (grid.cols || 1) * G.cw, H: G.py * 2 + (grid.rows || 1) * G.ch
    };
  }
  /* shift an orthogonal polyline sideways: two lanes for a two-way connection */
  function offsetPoly(pts, d) {
    if (pts.length < 2) return pts.slice();
    var segs = [];
    for (var i = 0; i < pts.length - 1; i++) {
      var p = pts[i], q = pts[i + 1], dx = q.x - p.x, dy = q.y - p.y, L = Math.hypot(dx, dy) || 1;
      var nx = -dy / L * d, ny = dx / L * d;
      segs.push([{ x: p.x + nx, y: p.y + ny }, { x: q.x + nx, y: q.y + ny }]);
    }
    var out = [segs[0][0]];
    for (var j = 1; j < segs.length; j++) {
      var s0 = segs[j - 1], s1 = segs[j], h0 = Math.abs(s0[0].y - s0[1].y) < 0.01;
      out.push(h0 ? { x: s1[0].x, y: s0[0].y } : { x: s0[0].x, y: s1[0].y });
    }
    out.push(segs[segs.length - 1][1]);
    return out;
  }
  function trimEnd(pts, d) {
    var out = pts.slice(), q = out[out.length - 1], p = out[out.length - 2];
    var L = Math.hypot(q.x - p.x, q.y - p.y) || 1, k = Math.max(0, (L - d) / L);
    out[out.length - 1] = { x: p.x + (q.x - p.x) * k, y: p.y + (q.y - p.y) * k };
    return out;
  }
  function roundPath(pts, r) {
    var d = 'M' + f(pts[0].x) + ' ' + f(pts[0].y);
    for (var i = 1; i < pts.length - 1; i++) {
      var p = pts[i - 1], c = pts[i], n = pts[i + 1];
      var l1 = Math.hypot(c.x - p.x, c.y - p.y) || 1, l2 = Math.hypot(n.x - c.x, n.y - c.y) || 1;
      var rr = Math.min(r, l1 / 2, l2 / 2);
      d += 'L' + f(c.x + (p.x - c.x) / l1 * rr) + ' ' + f(c.y + (p.y - c.y) / l1 * rr) +
           'Q' + f(c.x) + ' ' + f(c.y) + ' ' + f(c.x + (n.x - c.x) / l2 * rr) + ' ' + f(c.y + (n.y - c.y) / l2 * rr);
    }
    var e = pts[pts.length - 1];
    return d + 'L' + f(e.x) + ' ' + f(e.y);
  }
  /* a point part-way along a polyline, and whether that stretch is horizontal */
  function pointAt(pts, t) {
    var lens = [], total = 0;
    for (var i = 0; i < pts.length - 1; i++) {
      var l = Math.hypot(pts[i + 1].x - pts[i].x, pts[i + 1].y - pts[i].y);
      lens.push(l); total += l;
    }
    var want = total * t;
    for (var j = 0; j < lens.length; j++) {
      if (want <= lens[j] || j === lens.length - 1) {
        var k = lens[j] ? Math.min(1, want / lens[j]) : 0, a = pts[j], b = pts[j + 1];
        return { x: a.x + (b.x - a.x) * k, y: a.y + (b.y - a.y) * k, horiz: Math.abs(b.y - a.y) < 0.5, len: total };
      }
      want -= lens[j];
    }
    return { x: pts[0].x, y: pts[0].y, horiz: true, len: total };
  }
  /* ── where a connection's chip goes ──────────────────────────────────────
     Chips are drawn over everything else, so a chip must never land on a box, a step,
     a mark, a zone's tag or another chip. These list every place it may go and what
     each costs; updateChips() takes the cheapest place that covers nothing. */
  var CHIP_H = 18;
  function disc(x, y, r) { return { x: x - r, y: y - r, w: 2 * r, h: 2 * r }; }
  /* how much of a lands on b, with b grown by m on every side */
  function area(a, b, m) {
    var w = Math.min(a.x + a.w, b.x + b.w + m) - Math.max(a.x, b.x - m);
    var h = Math.min(a.y + a.h, b.y + b.h + m) - Math.max(a.y, b.y - m);
    return w > 0 && h > 0 ? w * h : 0;
  }
  /* an orthogonal stretch of line that runs under a chip */
  function cuts(l, r) {
    if (Math.abs(l.a.y - l.b.y) < 0.5) {
      return l.a.y > r.y - l.pad && l.a.y < r.y + r.h + l.pad && Math.max(l.a.x, l.b.x) > r.x && Math.min(l.a.x, l.b.x) < r.x + r.w;
    }
    return l.a.x > r.x - l.pad && l.a.x < r.x + r.w + l.pad && Math.max(l.a.y, l.b.y) > r.y && Math.min(l.a.y, l.b.y) < r.y + r.h;
  }
  /* Every 4px along the connection: beside it (above a run, right of a drop), the other
     side, on the line, and up to 56px further off with a leader back to it, the leader
     slid along the chip until it clears every step and mark. The cost grows with distance
     from the connection's middle, the less-liked side, every px off the line, and every
     other line the chip would hide; `hard` is how much of the chip lands on what it may
     never cover (`fixed`, grown by 3px) or off the canvas, or a leader with no clear way. */
  function chipSpots(id, pts, both, w, W, H, lines, fixed) {
    var half = (both ? G.lane : 0) + 1.5, total = 0, run = 0, out = [], i;
    for (i = 0; i < pts.length - 1; i++) total += Math.hypot(pts[i + 1].x - pts[i].x, pts[i + 1].y - pts[i].y);
    function onFixed(r, m) { return fixed.reduce(function (s, o) { return s + area(r, o, m); }, 0); }
    /* a leader from the line to the chip's near edge, as near the chip's middle as it can
       run without touching a step, a mark or an arrow; null when there is no such run */
    function leader(seg, horiz, x, y, r, side) {
      var ax = horiz ? 'x' : 'y', ext = horiz ? 'w' : 'h';
      var lo = Math.max(r[ax], Math.min(seg.a[ax], seg.b[ax])) + 5, hi = Math.min(r[ax] + r[ext], Math.max(seg.a[ax], seg.b[ax])) - 5;
      var from = (horiz ? y : x) + side * half, to = horiz ? (side < 0 ? r.y + r.h : r.y) : (side < 0 ? r.x + r.w : r.x);
      var band = horiz ? { x: lo, y: Math.min(from, to), w: hi - lo, h: Math.abs(to - from) }
                       : { x: Math.min(from, to), y: lo, w: Math.abs(to - from), h: hi - lo };
      if (hi < lo) return null;
      var near = fixed.filter(function (o) { return area(band, o, 1.5) > 0; }), mid = Math.max(lo, Math.min(hi, horiz ? x : y));
      for (var k = 0; mid - k >= lo || mid + k <= hi; k += 2) {
        for (var sg = -1; sg <= 1; sg += 2) {
          var at = mid + sg * k;
          if (at < lo || at > hi) continue;
          var bar = horiz ? { x: at - 1, y: band.y, w: 2, h: band.h } : { x: band.x, y: at - 1, w: band.w, h: 2 };
          if (!near.some(function (o) { return area(bar, o, 1.5) > 0; })) {
            return horiz ? 'M' + f(at) + ' ' + f(from) + 'V' + f(to) : 'M' + f(from) + ' ' + f(at) + 'H' + f(to);
          }
        }
      }
      return null;
    }
    function spot(host, seg, x, y, horiz, along, side, d) {
      var cx = x, cy = y, lead = '', liked = horiz ? -1 : 1;
      if (side && horiz) cy = y + side * (half + 4 + CHIP_H / 2 + d);
      if (side && !horiz) cx = x + side * (half + 7 + w / 2 + d);
      var r = { x: cx - w / 2, y: cy - CHIP_H / 2, w: w, h: CHIP_H };
      var hard = onFixed(r, 3) + Math.max(0, w * CHIP_H - area(r, { x: 2, y: 2, w: W - 4, h: H - 4 }, 0));
      if (hard < 0.5 && side && d) { lead = leader(seg, horiz, x, y, r, side); if (lead === null) { lead = ''; hard = 500; } }
      var cost = along + (!side ? 3 : side === liked ? 0 : 1.5) + d;
      lines.forEach(function (l) { if (!(l.id === id && l.i === host) && cuts(l, r)) cost += 20; });
      out.push({ r: r, lead: lead, cost: cost, hard: hard > 0.5 ? hard : 0 });
    }
    for (i = 0; i < pts.length - 1; i++) {
      var a = pts[i], b = pts[i + 1], len = Math.hypot(b.x - a.x, b.y - a.y), horiz = Math.abs(b.y - a.y) < 0.5;
      var n = Math.max(1, Math.round(len / 4)), seg = { a: a, b: b };
      for (var j = 0; j <= n; j++) {
        var k = j / n, x = a.x + (b.x - a.x) * k, y = a.y + (b.y - a.y) * k;
        var along = Math.abs(run + len * k - total / 2) / (total || 1) * 12;
        spot(i, seg, x, y, horiz, along, 0, 0);
        for (var d = 0; d <= 56; d += 4) { spot(i, seg, x, y, horiz, along, -1, d); spot(i, seg, x, y, horiz, along, 1, d); }
      }
      run += len;
    }
    return out;
  }
  function segments(L) {
    var out = [];
    L.plans.forEach(function (p) {
      p.lanes.forEach(function (ln) {
        for (var i = 0; i < ln.pts.length - 1; i++) out.push({ id: p.e.id, a: ln.pts[i], b: ln.pts[i + 1] });
      });
    });
    return out;
  }
  function span(a, b) { return [Math.min(a, b), Math.max(a, b)]; }
  function segHit(p, q) {
    var E = 0.75, ph = Math.abs(p.a.y - p.b.y) < 0.5, qh = Math.abs(q.a.y - q.b.y) < 0.5;
    var px = span(p.a.x, p.b.x), py = span(p.a.y, p.b.y), qx = span(q.a.x, q.b.x), qy = span(q.a.y, q.b.y);
    if (ph && qh) return Math.abs(p.a.y - q.a.y) < 1 && Math.min(px[1], qx[1]) - Math.max(px[0], qx[0]) > 1;
    if (!ph && !qh) return Math.abs(p.a.x - q.a.x) < 1 && Math.min(py[1], qy[1]) - Math.max(py[0], qy[0]) > 1;
    var hs = ph ? { x: px, y: p.a.y } : { x: qx, y: q.a.y }, vs = ph ? { x: q.a.x, y: qy } : { x: p.a.x, y: py };
    return vs.x > hs.x[0] + E && vs.x < hs.x[1] - E && hs.y > vs.y[0] + E && hs.y < vs.y[1] - E;
  }
  /* pairs of connections that cross or run over each other */
  function crossings(L) {
    var s = segments(L), pairs = {};
    for (var i = 0; i < s.length; i++) {
      for (var j = i + 1; j < s.length; j++) {
        if (s[i].id !== s[j].id && segHit(s[i], s[j])) pairs[[s[i].id, s[j].id].sort().join(' × ')] = 1;
      }
    }
    return Object.keys(pairs);
  }
  /* connections whose route runs through a box that is not one of its ends */
  function throughBoxes(L) {
    var hits = {};
    L.plans.forEach(function (p) {
      for (var i = 0; i < p.pts.length - 1; i++) {
        var x = span(p.pts[i].x, p.pts[i + 1].x), y = span(p.pts[i].y, p.pts[i + 1].y);
        Object.keys(L.boxes).forEach(function (id) {
          if (id === p.e.from || id === p.e.to) return;
          var b = L.boxes[id];
          if (x[1] > b.x + 1 && x[0] < b.x + b.w - 1 && y[1] > b.y + 1 && y[0] < b.y + b.h - 1) hits[p.e.id + ' → ' + id] = 1;
        });
      }
    });
    return Object.keys(hits);
  }
  function restWords(spec) {
    var n = 0;
    (spec.nodes || []).forEach(function (x) { n += words(x.label); });
    (spec.zones || []).forEach(function (z) { n += words(z.label); });
    return n;
  }
  /* the last six are the chat's (chat.js): what is open, how to go to an element, and what to put back
     after the page updated itself. An element's key is its note key: <drawing>/[<segment>/]node:<id> */
  window.FVDRAW = { grid: G, layout: layout, crossings: crossings, throughBoxes: throughBoxes, restWords: restWords,
    current: function () { return DR && DR.owner && DR.what ? DR.owner.about(DR.what) : null; },
    close: function () { closeDrawer(); },
    redock: function () { if (DR && DR.owner) dock(); },
    playing: function () { return INST.some(function (d) { return d.playing(); }); },
    show: function (key, how) { return INST.some(function (d) { return d.show(key, how); }); },
    keep: function () { return INST.map(function (d) { return d.keep(); }); },
    back: function (k) { (k || []).forEach(function (x) { INST.forEach(function (d) { if (d.id === x.id) d.back(x); }); }); } };

  /* ── page singletons: the panel and the toast ──────────────────────────── */
  var DR = null, HTMLEL = document.documentElement;
  function drawer() {
    if (DR) return DR;
    var d = h('aside', 'fv-drawer',
      '<div class="dr-grip" title="Drag to resize; double-click to reset"></div>' +
      '<div class="dr-hd"><button class="dr-b dr-back" type="button" aria-label="Back" hidden>' + icon('left') + '</button><div class="dr-ico"></div><div><p class="dr-kind"></p><h2 class="dr-title" id="fvDrawerTitle"></h2><p class="dr-tech"></p></div>' +
      '<span class="dr-acts"><button class="dr-b dr-wide" type="button" aria-label="Wider" title="Wider">' + WIDE + '</button>' +
      '<button class="dr-b dr-x" type="button" aria-label="Close">' + icon('x') + '</button></span></div><div class="dr-body"></div><div class="dr-ft"></div>',
      document.body);
    d.setAttribute('role', 'dialog'); d.setAttribute('aria-modal', 'false');
    d.setAttribute('aria-labelledby', 'fvDrawerTitle'); d.setAttribute('aria-hidden', 'true');
    DR = { el: d, ico: $('.dr-ico', d), kind: $('.dr-kind', d), title: $('.dr-title', d), tech: $('.dr-tech', d),
           body: $('.dr-body', d), ft: $('.dr-ft', d), back: $('.dr-back', d), owner: null, what: null, trail: [] };
    $('.dr-x', d).addEventListener('click', closeDrawer);
    $('.dr-wide', d).addEventListener('click', function () { size(0, !panelUi().wide); save(); });
    DR.back.addEventListener('click', function () { var t = DR.trail.pop(); if (t && DR.owner) DR.owner.open(t.type, t.id, true); });
    grip($('.dr-grip', d));
    if (!window.FLOW) { d.classList.add('fvx'); paintEmbedTheme(); }
    return DR;
  }
  var WIDE = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 7l-5 5 5 5M4 12h16M20 5v14"/></svg>';
  /* The page makes room, so the box can move from under a still pointer. A second click that
     has not moved means "close", whatever now lies there, and nothing new is hovered. */
  function unmoved(ev) { var a = DR && DR.owner && DR.at; return !!(a && Math.abs(ev.clientX - a.x) < 5 && Math.abs(ev.clientY - a.y) < 5); }
  document.addEventListener('click', function (ev) {
    if (!ev.detail || !DR) return;
    if (unmoved(ev) && !DR.el.contains(ev.target) && (DR.owner.fig.contains(ev.target) || !ev.target.closest('a,button,input,textarea,summary,label'))) {
      ev.stopPropagation(); ev.preventDefault(); closeDrawer(); return;
    }
    DR.at = null;
  }, true);
  function closeDrawer() {
    if (!DR || !DR.owner) return;
    DR.el.classList.remove('on'); DR.el.setAttribute('aria-hidden', 'true');
    var o = DR.owner, g = o.mark();
    DR.owner = null; DR.what = null; DR.trail = []; DR.at = null;
    o.select(null);
    undock(o, g);
  }
  /* The panel never covers the drawing. With room it docks on the right and the page
     narrows beside it; without, it docks at the foot and the page scrolls the box above
     it. Its width does not follow its content, so going from box to box moves nothing.
     In a page that is not ours (an embed) it only overlays: the host's layout is its own. */
  var DOCK_AT = 1240, NARROWEST = 400, WIDEST = 980;
  /* the chat, while open at the side, is room this panel does not have: it docks beside it, or at the foot */
  function chatW() { return (window.FVCHAT && window.FVCHAT.width && window.FVCHAT.width()) || 0; }
  function freeW() { return window.innerWidth - chatW(); }
  function panelUi() { var p = uiAll().panel; return p && typeof p === 'object' ? p : {}; }
  function size(w, wide) { uiAll().panel = { w: w, wide: wide }; dock(); }      // replaced, never deleted: a merge is a union
  function panelW() {
    var u = panelUi(), vw = freeW(), own = u.w > 0 || u.wide;
    return Math.round(Math.max(NARROWEST, Math.min(u.w > 0 ? u.w : vw * (u.wide ? 0.56 : 0.34), own ? Math.min(WIDEST, vw - 460) : 560)));
  }
  function dock(fig, g, flip) {
    var D = DR, o = D.owner, vw = freeW(), vh = window.innerHeight, side = D.side || (vw >= DOCK_AT ? 'right' : 'bottom'), B = document.body;
    fig = fig || (o && o.fig); g = g || (o && o.mark && o.mark());
    if (!fig) return;
    var r0 = fig.getBoundingClientRect(), b0 = g && g.getBoundingClientRect();
    D.el.setAttribute('data-side', side);
    if (side === 'right') D.el.style.setProperty('--dr-w', panelW() + 'px'); else D.el.style.removeProperty('--dr-w');
    if (window.FLOW) {
      B.style.maxWidth = B.style.paddingBottom = ''; HTMLEL.style.removeProperty('--fv-dock'); HTMLEL.classList.remove('fv-docked');
      if (side === 'right') {
        var room = HTMLEL.clientWidth - chatW() - panelW();
        if (B.getBoundingClientRect().right > room) B.style.maxWidth = room + 'px';
        HTMLEL.style.setProperty('--fv-dock', panelW() + 'px'); HTMLEL.classList.add('fv-docked');
      } else B.style.paddingBottom = (D.el.offsetHeight + 40) + 'px';
      if (b0) {                                   // the box you clicked stays at the height you clicked it
        window.scrollBy(0, g.getBoundingClientRect().top - b0.top);
        var b = g.getBoundingClientRect(), foot = vh - 18 - (side === 'right' ? 0 : D.el.offsetHeight);
        if (b.bottom > foot) window.scrollBy(0, b.bottom - foot + 14); else if (b.top < 18) window.scrollBy(0, b.top - 60);
        var hs = $('.fv-scroll', fig), hr = hs && hs.getBoundingClientRect();
        if (hs && (b.left < hr.left || b.right > hr.right)) hs.scrollLeft += b.left + b.width / 2 - hr.left - hr.width / 2;
      }
      D.put = window.scrollY;
      var r1 = fig.getBoundingClientRect();
      if (flip && r1.width && Math.abs(r1.width - r0.width) > 2 && fig.animate) {
        fig.style.transformOrigin = '0 0';
        fig.animate([{ transform: 'translate(' + (r0.left - r1.left) + 'px,' + (r0.top - r1.top) + 'px) scale(' + r0.width / r1.width + ')' }, { transform: 'none' }],
          { duration: 240, easing: 'cubic-bezier(.32,.72,0,1)' });
      }
    }
  }
  function undock(o, g) {
    if (!window.FLOW) return;
    var fig = o && o.fig, at = g && g.getBoundingClientRect().height ? g : fig, y0 = at && at.getBoundingClientRect().top, y = window.scrollY, B = document.body;
    B.style.maxWidth = B.style.paddingBottom = ''; HTMLEL.style.removeProperty('--fv-dock'); HTMLEL.classList.remove('fv-docked');
    if (Math.abs(y - DR.put) < 2) window.scrollTo(0, DR.home);        // nobody scrolled: back exactly where it was
    else if (at) window.scrollBy(0, at.getBoundingClientRect().top - y0);
  }
  function grip(k) {
    k.addEventListener('pointerdown', function (ev) {
      if (ev.button) return;
      ev.preventDefault(); k.setPointerCapture(ev.pointerId); DR.el.classList.add('sizing');
      function mv(e) { size(Math.max(NARROWEST, Math.min(WIDEST, freeW() - e.clientX)), false); }
      function up() { k.removeEventListener('pointermove', mv); k.removeEventListener('pointerup', up); k.removeEventListener('pointercancel', up); DR.el.classList.remove('sizing'); save(); }
      k.addEventListener('pointermove', mv); k.addEventListener('pointerup', up); k.addEventListener('pointercancel', up);
    });
    k.addEventListener('dblclick', function () { size(0, false); save(); });
  }
  function wrapTables(body) {
    $$('table', body).forEach(function (t) {
      if (t.parentNode && t.parentNode.classList && t.parentNode.classList.contains('dr-tscroll')) return;
      var w = document.createElement('div');
      w.className = 'dr-tscroll';
      t.parentNode.insertBefore(w, t);
      w.appendChild(t);
    });
  }
  window.addEventListener('resize', function () { if (DR && DR.owner) dock(); });
  var toastEl = null, toastT = null;
  function toast(msg) {
    if (!toastEl) {
      toastEl = h('div', 'fv-toast', null, document.body); toastEl.setAttribute('role', 'status');
      if (!window.FLOW) { toastEl.classList.add('fvx'); paintEmbedTheme(); }
    }
    toastEl.textContent = msg; toastEl.classList.add('on');
    clearTimeout(toastT); toastT = setTimeout(function () { toastEl.classList.remove('on'); }, 1600);
  }
  function copyText(text, btn, label) {
    /* on a FLOW_VIZ page, flow.js's copy: a frame that refuses the clipboard (a claude.ai
       artifact) gets a selection copy, then the copy panel, never a dead button */
    if (FV && FV.copyText) {
      FV.copyText(text, label || 'copy this', function (how) {
        if (how === 'panel') { toast('The clipboard said no: copy it from the box'); return; }
        toast(label || 'Copied');
        if (btn) FV.flash(btn, 'copied');
      });
      return;
    }
    function done(ok) {
      if (!ok) {             // no clipboard API here: fall back to a selection copy
        try {
          var ta = h('textarea', null, null, document.body);
          ta.value = text; ta.setAttribute('readonly', ''); ta.style.position = 'fixed'; ta.style.opacity = '0';
          ta.select(); ok = document.execCommand('copy'); ta.remove();
        } catch (e) { ok = false; }
      }
      toast(ok ? (label || 'Copied') : 'Copy was blocked — select the text instead');
      if (btn && ok) {
        if (FV && FV.flash) FV.flash(btn, 'copied');
        else { var o = btn.innerHTML; btn.textContent = 'copied'; setTimeout(function () { btn.innerHTML = o; }, 1200); }
      }
    }
    try { navigator.clipboard.writeText(text).then(function () { done(true); }, function () { done(false); }); }
    catch (e) { done(false); }
  }

  /* ── embeds: a drawing pasted into a wiki page ─────────────────────────────
     Inside an embed (a figure[data-embed], or anything under .fvx) there is no
     flow.js and no FLOW_VIZ page: the wrapper and the singletons carry class
     fvx and a data-theme that follows the host — the page's theme on a FLOW_VIZ
     page, prefers-color-scheme anywhere else — and motion is a class on each
     figure, so nothing is ever written onto the host's <html>. */
  function isEmbedFig(fig) { return fig.hasAttribute('data-embed') || !!(fig.closest && fig.closest('.fvx')); }
  function embedTheme() {
    if (window.FLOW) return document.documentElement.getAttribute('data-theme') === 'dark' ? 'dark' : 'light';
    return window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  }
  function paintEmbedTheme() {
    var t = embedTheme();
    $$('.fvx').forEach(function (w) { if (!w.hasAttribute('data-fvx-snap')) w.setAttribute('data-theme', t); });
  }
  if (window.matchMedia) {
    var pcs = window.matchMedia('(prefers-color-scheme: dark)');
    if (pcs.addEventListener) pcs.addEventListener('change', paintEmbedTheme);
  }
  if (window.MutationObserver) {
    new MutationObserver(function () { if (window.FLOW) paintEmbedTheme(); })
      .observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
  }
  function applyStill() {
    var off = !motionOn();
    if (window.FLOW) document.documentElement.classList.toggle('still', off);
    $$('figure.fv-drawing').forEach(function (fg) { fg.classList.toggle('fv-still', off); });
  }
  /* flow.js owns .copy on a FLOW_VIZ page; without it, a pasted drawing handles its own */
  document.addEventListener('click', function (ev) {
    if (window.FLOWVIZ) return;
    var b = ev.target.closest && ev.target.closest('.copy');
    if (!b || !b.closest('.fv-drawer, .fvx')) return;
    ev.preventDefault();
    var box = b.closest('.cmd') || b.parentNode, pre = box && box.querySelector('pre');
    if (pre) copyText(pre.innerText.replace(/\s+$/, ''), b);
  });
  /* The scoped styling a pasted drawing carries: the build writes it into every
     page as script#fvEmbedCss — tokens on .fvx, components under their fv- names,
     nothing that can reach the host page. */
  function embedCss() {
    var e = document.getElementById('fvEmbedCss');
    return e ? e.textContent.trim() : '';
  }
  function spriteHtml() {
    var sym = $('svg symbol[id^="i-"]');
    return sym ? sym.closest('svg').outerHTML : '';
  }
  function kb(str) { return Math.max(1, Math.round((window.Blob ? new Blob([str]).size : str.length) / 1024)); }

  /* ── instances, the keyboard, and the page-wide motion switch ──────────── */
  var INST = [], active = null;
  var PAGE_KIND = document.documentElement.getAttribute('data-kind') || (window.FLOW && window.FLOW.kind) || 'report';
  function keyTarget() {
    return active || (PAGE_KIND === 'drawing' ? INST.filter(function (d) { return !d.embedded; })[0] || null : null);
  }
  document.addEventListener('pointerdown', function (ev) {
    var fig = ev.target.closest && ev.target.closest('figure.fv-drawing');
    if (fig) { active = fig._fvd || active; return; }
    if (!(ev.target.closest && ev.target.closest('.fv-drawer'))) active = null;
  }, true);
  document.addEventListener('keydown', function (ev) {
    var t = ev.target;
    if (t && t.closest && t.closest('textarea, input, select, [contenteditable="true"]')) return;
    if (ev.metaKey || ev.ctrlKey || ev.altKey) return;
    if (ev.key === 'Escape' && DR && DR.owner) { closeDrawer(); return; }
    var d = keyTarget();
    if (!d) return;
    if (ev.key === 'Escape') { d.escape(); return; }
    if (d.view() === 'spec' || !d.hasFlows()) return;
    if (ev.key === 'ArrowRight') { ev.preventDefault(); d.stepBy(1); }
    else if (ev.key === 'ArrowLeft') { ev.preventDefault(); d.stepBy(-1); }
    else if (ev.key === ' ' && !(t && t.closest && t.closest('button, [role="button"], a, summary'))) {
      ev.preventDefault(); d.play();
    }
  });
  function paintMotion(b) {
    var on = motionOn();
    b.innerHTML = icon('motion') + (b.closest('.pill') ? (on ? 'motion' : 'still') : '<span>' + (on ? 'Motion' : 'Still') + '</span>');
    b.setAttribute('aria-pressed', on ? 'true' : 'false');
    b.title = on ? 'Motion is on — click to stop the drift and the packets' : 'Motion is off — click to let the flows move again';
  }
  function toggleMotion() {
    uiAll().motion = !motionOn();
    applyStill();
    save();
    $$('.fv-motion').forEach(paintMotion);
    INST.forEach(function (d) { d.motionChanged(); });
  }
  function motionIntoPill() {
    var pill = document.getElementById('flowPill');
    if (!pill) return false;
    if (pill.querySelector('.fv-motion')) return true;
    var b = document.createElement('button');
    b.type = 'button'; b.className = 'fv-motion';
    var dl = document.getElementById('flowDownload'), sep = h('span', 'sep');
    if (dl && dl.parentNode === pill) { pill.insertBefore(b, dl); pill.insertBefore(sep, dl); }
    else { pill.appendChild(sep); pill.appendChild(b); }
    paintMotion(b);
    b.addEventListener('click', toggleMotion);
    return true;
  }

  /* labels measured with the real CSS, off-screen, for every canvas */
  var scratch = null;
  function shrunkLabels(spec, host) {
    if (!scratch) {
      scratch = el('svg', { class: 'fv-map', 'aria-hidden': 'true', width: 10, height: 10,
        style: 'position:absolute;left:-9999px;top:0;width:10px;height:10px;min-width:0;visibility:hidden' });
    }
    if (scratch.parentNode !== host) host.appendChild(scratch);
    var g = el('g', { class: 'node' }, scratch), out = [];
    (spec.nodes || []).forEach(function (x) {
      var t = el('text', { class: 'lbl' }, g);
      t.textContent = x.label || '';
      if (t.getComputedTextLength() > roomOf(x) + 1) out.push(x.id + ' "' + (x.label || '') + '"');
    });
    g.remove();
    return out;
  }
  /* zone labels a connection runs through, measured where drawZone puts them */
  function zoneLabelHits(L, host) {
    shrunkLabels({ nodes: [] }, host);               // makes sure the scratch svg is mounted in host
    var g = el('g', { class: 'zone' }, scratch), hits = [], segs = segments(L);
    L.zones.forEach(function (zr) {
      var z = zr.z, r = zr.r, p = zoneTag(z, r);
      if (!z.label) return;
      var t = el('text', {}, g);
      t.textContent = z.label;
      var w = t.getComputedTextLength() + 2 * ZPAD;
      var x0 = p.right ? p.edge - w : p.edge, x1 = x0 + w, y0 = p.y0, y1 = p.y1;
      segs.forEach(function (s) {
        var x = span(s.a.x, s.b.x), y = span(s.a.y, s.b.y);
        if (x[1] >= x0 && x[0] <= x1 && y[1] >= y0 && y[0] <= y1) hits.push('zone ' + z.id + ' label × ' + s.id);
      });
    });
    g.remove();
    return hits.filter(function (h, i) { return hits.indexOf(h) === i; });
  }

  /* ═════════════════════════ one drawing ═════════════════════════════════ */
  function Drawing(fig) {
    var script = null, DEPTH = null;
    Array.prototype.forEach.call(fig.children, function (c) {
      if (!script && c.tagName === 'SCRIPT' && /json/i.test(c.type)) script = c;
      if (!DEPTH && c.classList && c.classList.contains('fv-depth')) DEPTH = c;
    });
    if (!script) script = $('script[type="application/json"]', fig);
    if (!DEPTH) DEPTH = $('.fv-depth', fig);
    var ROOT;
    try { ROOT = JSON.parse(script ? script.textContent : ''); }
    catch (e) {
      h('p', 'fv-note', 'This drawing’s spec does not parse: ' + esc(e.message), fig);
      return null;
    }
    ROOT.nodes = ROOT.nodes || []; ROOT.edges = ROOT.edges || []; ROOT.flows = ROOT.flows || [];
    var ID = ROOT.id || ('drawing-' + (INST.length + 1));
    var PAGE = fig.getAttribute('data-mode') === 'page';
    var SNAP = fig.hasAttribute('data-fv-snap');         // a hidden render for the still picture
    var EMBED = !SNAP && isEmbedFig(fig);                // pasted into a page that is not FLOW_VIZ's own
    var SNAPUI = {};
    var self = {};
    var S = {
      spec: ROOT, seg: null, flow: 0, step: -1, playing: false, run: 0, raf: null, timer: null,
      nodes: {}, edges: {}, nref: {}, eref: {}, lanes: [], seqRows: [], layer: {}, view: 'map', L: null
    };
    var R = {};
    var u0 = SNAP ? SNAPUI : uiDraw(ID);
    S.flow = Math.min(Math.max(0, +u0.flow || 0), Math.max(0, ROOT.flows.length - 1));
    S.view = u0.view === 'seq' || u0.view === 'spec' ? u0.view : 'map';

    function flow() { return S.spec.flows[S.flow] || { label: '', summary: '', steps: [] }; }
    function scope(key) { return (S.seg ? S.seg + '/' : '') + key; }
    /* results: what a real run found — on a flow step, a connection or a box.
       pass = verified; fail = the target said no; error = the command was
       rejected, so the target was never asked. fail outranks error outranks pass. */
    var RES = {
      pass: { glyph: '✓', word: 'Passed', step: 'passed', tone: 'ok',
              note: 'The run verified this.' },
      fail: { glyph: '✕', word: 'Failed here', step: 'failed', tone: 'bad',
              note: 'The target said no here. That is evidence about the system.' },
      error: { glyph: '⚠\uFE0E', word: 'Rejected: the command never ran', step: 'rejected: the command never ran', tone: 'warn',
               note: 'The command was rejected before it reached the target, so this says nothing about the system. The defect is in the playbook.' }
    };
    var RANK = { pass: 1, error: 2, fail: 3 };
    function resultOf(x) { var r = x && x.result; return RES[r] ? r : null; }
    function statusOf(x) { var s = x && x.status; return typeof s === 'string' && STATUS.hasOwnProperty(s) ? s : null; }
    function statusTag(x) {
      var s = statusOf(x);
      return s ? ' <span class="fv-stag s-' + s + '" title="' + esc(STATUS[s].word) + '">' + STATUS[s].tag + '</span>' : '';
    }
    function stronger(a, b) { return !a ? b : !b ? a : (RANK[b] > RANK[a] ? b : a); }
    function hasFlows() { return (S.spec.flows || []).length > 0; }
    function flowOutcome(fl) {
      var steps = (fl && fl.steps) || [], rs = steps.map(resultOf).filter(Boolean);
      if (!rs.length) return null;
      if (rs.indexOf('fail') >= 0) return 'fail';
      if (rs.indexOf('error') >= 0) return 'error';
      return rs.length === steps.length ? 'pass' : null;
    }
    /* the flow's accent: green once every step passed, else its own tone */
    function flowAccent(i) { return flowOutcome(S.spec.flows[i]) === 'pass' ? 'var(--ok)' : 'var(--' + tone(i) + ')'; }
    /* the chip's dot says the outcome of a results flow at a glance */
    function chipColor(i) { var o = flowOutcome(S.spec.flows[i]); return o ? 'var(--' + RES[o].tone + ')' : 'var(--' + tone(i) + ')'; }
    function resBox(r) {
      return '<div class="box ' + RES[r].tone + ' fv-resbox"><p><b>' + RES[r].glyph + ' ' + esc(RES[r].word) + '.</b> ' + esc(RES[r].note) + '</p></div>';
    }
    function noteKey(key) { return ID + '/' + scope(key); }
    function ui() { return SNAP ? SNAPUI : uiDraw(ID); }
    function persistUi(patch) { if (S.seg || SNAP) return; var u = ui(); for (var k in patch) u[k] = patch[k]; save(); }

    /* ── the DOM the agent never writes ──────────────────────────────────── */
    function build() {
      fig.setAttribute('data-drawing', ID);
      if (PAGE) {
        R.head = h('header', 'fv-head',
          '<div class="fv-hd-top"><nav class="fv-crumbs" aria-label="Where you are in this drawing"></nav>' +
          '<div class="fv-tools"></div></div><h1 class="fv-title"></h1><p class="fv-lede"></p>');
      } else {
        R.head = h('figcaption', 'fv-fc',
          '<div class="fv-fc-top"><nav class="fv-crumbs" aria-label="Where you are in this drawing"></nav></div>' +
          '<div class="fv-fc-title"></div><p class="fv-fc-lede"></p>');
      }
      R.crumbs = $('.fv-crumbs', R.head);
      R.title = $('.fv-title, .fv-fc-title', R.head);
      R.lede = $('.fv-lede, .fv-fc-lede', R.head);
      R.tools = $('.fv-tools', R.head);

      R.strip = h('div', 'fv-strip');
      R.flows = h('div', 'fv-flows', null, R.strip);
      R.flows.setAttribute('role', 'radiogroup'); R.flows.setAttribute('aria-label', 'Flows');
      R.views = h('div', 'fv-views', null, R.strip);
      R.views.setAttribute('role', 'tablist'); R.views.setAttribute('aria-label', 'View');
      R.tabs = {};
      [['map', 'Map'], ['seq', 'Sequence'], ['spec', 'Spec']].forEach(function (v) {
        var b = h('button', null, v[1], R.views);
        b.type = 'button'; b.setAttribute('role', 'tab');
        b.addEventListener('click', function () { setView(v[0]); });
        R.tabs[v[0]] = b;
      });

      R.stage = h('section', 'fv-stage');
      R.stage.setAttribute('aria-label', 'System drawing');
      R.layers = h('div', 'fv-layers', null, R.strip);
      R.strip.insertBefore(R.layers, R.views);
      R.tg = {};
      [['labels', 'Labels', 'Protocols on every connection, technology under every box'],
       ['times', 'Timings', 'Latency on every connection'],
       ['key', 'Key', 'What the lines and badges mean']].forEach(function (t) {
        var b = h('button', null, '<span class="sw"></span>' + t[1], R.layers);
        b.type = 'button'; b.title = t[2];
        b.addEventListener('click', function () { var u = ui(); u[t[0]] = !u[t[0]]; save(); applyLayers(); });
        R.tg[t[0]] = b;
      });
      R.viewMap = h('div', 'fv-view fv-grid', '<div class="fv-scroll"><div class="fv-wrap"></div></div>', R.stage);
      R.wrap = $('.fv-wrap', R.viewMap);
      R.map = el('svg', { class: 'fv-map', role: 'img' }, R.wrap);
      R.viewSeq = h('div', 'fv-view fv-grid', '<div class="fv-scroll"></div>', R.stage);
      R.seq = el('svg', { class: 'fv-seq', role: 'img' }, $('.fv-scroll', R.viewSeq));
      R.viewSpec = h('div', 'fv-view',
        '<div class="fv-specwrap"><p class="fv-note">This is everything the agent wrote for this drawing: boxes on a grid, ' +
        'connections, flows and one sentence per step. The toolkit laid out, drew and animated the rest. Depth for the ' +
        'drawer lives in plain HTML sections beside it.</p><div class="fv-code"><button class="fv-btn" type="button">' +
        icon('copy') + 'copy</button><pre></pre></div></div>', R.stage);
      R.specPre = $('pre', R.viewSpec);
      $('.fv-btn', R.viewSpec).addEventListener('click', function (ev) {
        copyText(JSON.stringify(specSource(), null, 2), ev.currentTarget, 'Spec copied');
      });
      /* the peek goes on <body>, fixed to the window: inside the stage, its overflow cut
         off every peek taller than the room above or below its box */
      R.peek = h('div', 'fv-peek', null, document.body); R.peek.hidden = true;
      if (!window.FLOW) R.peek.classList.add('fvx');
      window.addEventListener('scroll', followPeek, { capture: true, passive: true });
      window.addEventListener('resize', followPeek);
      R.key = h('div', 'fv-key', null, R.stage);
      R.key.hidden = true;
      R.rail = h('div', 'fv-rail', null, R.stage);
      R.play = h('button', 'fv-play', null, R.rail); R.play.type = 'button';
      R.dots = h('div', 'fv-dots', null, R.rail);
      R.cap = h('p', 'fv-cap', null, R.rail); R.cap.setAttribute('aria-live', 'polite');
      R.navs = h('div', 'fv-navs',
        '<button type="button" aria-label="Previous step">' + icon('left') + '</button>' +
        '<button type="button" aria-label="Next step">' + icon('right') + '</button>', R.rail);
      R.play.addEventListener('click', function () { play(); });
      $$('button', R.navs)[0].addEventListener('click', function () { stepBy(-1); });
      $$('button', R.navs)[1].addEventListener('click', function () { stepBy(1); });
      R.print = h('ol', 'fv-print');
      if (EMBED) {
        /* no pill in a wiki page: the motion switch lives with the layers */
        var mb = h('button', 'fv-motion', null, R.layers);
        mb.type = 'button'; paintMotion(mb); mb.addEventListener('click', toggleMotion);
      } else if (!SNAP) {
        R.copyHtml = h('button', 'fv-btn fv-copyhtml', icon('copy') + 'Copy HTML', R.strip);
        R.copyHtml.type = 'button';
        R.copyHtml.title = 'Copy this drawing as HTML for a wiki page: interactive where scripts are allowed';
        R.copyHtml.addEventListener('click', function (ev) {
          var b = ev.currentTarget, html = embedHtml();
          copyText(html, b, 'Copied ' + kb(html) + ' KB of HTML for a wiki page');
        });
        R.copyImg = h('button', 'fv-btn fv-copyimg', icon('image') + 'Copy image', R.strip);
        R.copyImg.type = 'button';
        R.copyImg.title = 'Copy this drawing as a picture, at rest, in the theme you are looking at: paste it anywhere ' +
          '(Shift-click saves it as a PNG instead)';
        R.copyImg.addEventListener('click', function (ev) { copyImage(ev.currentTarget, ev.shiftKey); });
      }

      fig.appendChild(R.head); fig.appendChild(R.strip); fig.appendChild(R.stage); fig.appendChild(R.print);

      R.map.addEventListener('click', function () {
        if (DR && DR.owner === self) closeDrawer();
        else if (S.step >= 0 && !S.playing) rest();
      });
      if (!EMBED) fig.addEventListener('pointerenter', function () { active = self; });   // an embed waits to be touched
      fig.addEventListener('focusin', function () { active = self; });
      /* on a report, leaving the drawing gives Space and the arrows back to the page */
      fig.addEventListener('pointerleave', function () {
        if (PAGE_KIND !== 'drawing' && active === self && !fig.contains(document.activeElement)) active = null;
      });
    }

    /* ── the map ─────────────────────────────────────────────────────────── */
    function renderMap() {
      var sp = S.spec, svg = R.map;
      svg.innerHTML = '';
      S.nodes = {}; S.edges = {}; S.nref = {}; S.eref = {}; S.lanes = [];
      (sp.nodes || []).forEach(function (n) { S.nodes[n.id] = n; });
      (sp.edges || []).forEach(function (e) { S.edges[e.id] = e; });
      var L = S.L = layout(sp);
      svg.setAttribute('viewBox', '0 0 ' + L.W + ' ' + L.H);
      svg.setAttribute('aria-label', (sp.title || sp.name || '') + '. ' + (sp.nodes || []).length + ' boxes; ' +
        (sp.flows || []).map(function (fl) { return fl.label; }).join(', ') + '.');
      svg.classList.remove('focus', 'stepping');
      S.layer = {
        zones: el('g', { class: 'zones' }, svg), edges: el('g', { class: 'edges' }, svg),
        nodes: el('g', { class: 'nodes' }, svg), badges: el('g', { class: 'badges' }, svg),
        marks: el('g', { class: 'marks' }, svg), chips: el('g', { class: 'chips' }, svg),
        fx: el('g', { class: 'fx' }, svg), seqfx: S.layer.seqfx
      };
      S.obs = [];                       // what a chip may never sit on: boxes, their corner marks, zone tags
      L.zones.forEach(drawZone);
      L.plans.forEach(drawEdge);
      (sp.nodes || []).forEach(function (n) { if (L.boxes[n.id]) drawNode(n, L.boxes[n.id]); });
    }
    function drawZone(zr) {
      var z = zr.z, r = zr.r;
      var g = el('g', { class: 'zone z-' + (z.tone || 'neutral') }, S.layer.zones);
      el('rect', { class: 'zbox', x: r.x, y: r.y, width: r.w, height: r.h, rx: 16 }, g);
      if (!z.label) return;
      var p = zoneTag(z, r), pill = el('rect', { class: 'ztag', y: p.y0, height: p.y1 - p.y0, rx: (p.y1 - p.y0) / 2 }, g);
      var t = el('text', { y: (p.y0 + p.y1) / 2 + 0.5, 'text-anchor': 'middle' }, g);
      t.textContent = z.label;
      var w = t.getComputedTextLength() || z.label.length * 6.4, x0 = p.right ? p.edge - w - 2 * ZPAD : p.edge;
      pill.setAttribute('x', f(x0)); pill.setAttribute('width', f(w + 2 * ZPAD));
      t.setAttribute('x', f(x0 + ZPAD + w / 2));
      S.obs.push({ x: x0, y: p.y0, w: w + 2 * ZPAD, h: p.y1 - p.y0 });
    }
    /* an open chevron, drawn in the line's own ink */
    function head(pts, g) {
      var q = pts[pts.length - 1], p = pts[pts.length - 2];
      var dx = q.x - p.x, dy = q.y - p.y, L = Math.hypot(dx, dy) || 1, ux = dx / L, uy = dy / L;
      var tx = q.x - ux * 2, ty = q.y - uy * 2, bx = tx - ux * 7, by = ty - uy * 7;
      el('path', { class: 'head', d: 'M' + f(bx - uy * 4.4) + ' ' + f(by + ux * 4.4) + 'L' + f(tx) + ' ' + f(ty) +
        'L' + f(bx + uy * 4.4) + ' ' + f(by - ux * 4.4) }, g);
    }
    function drawEdge(p) {
      var e = p.e, mode = e.mode === 'async' ? 'async' : 'sync';
      var set = el('g', { class: 'edgeset', 'data-edge': e.id }, S.layer.edges);
      p.lanes.forEach(function (ln) {
        var g = el('g', { class: 'edge m-' + mode, 'data-edge': e.id, 'data-dir': ln.dir }, set);
        var pts = trimEnd(ln.pts, 2.5);
        var path = el('path', { class: 'line', d: roundPath(pts, G.r) }, g);
        head(ln.pts, g);
        S.obs.push(disc(ln.pts[ln.pts.length - 1].x, ln.pts[ln.pts.length - 1].y, 6));   // a chip never hides an arrow
        S.lanes.push({ edge: e, dir: ln.dir, g: g, path: path, pts: pts });
      });
      var hit = el('path', { class: 'hit', d: roundPath(p.pts, G.r) }, set);
      /* the chip lives in its own layer over the boxes and steps, so nothing ever hides it;
         updateChips() puts it where it hides nothing either */
      var cg = el('g', { class: 'chiplbl', 'data-edge': e.id }, S.layer.chips);
      S.eref[e.id] = { set: set, hit: hit, pts: p.pts, both: !!e.both,
        chip: { g: cg, lead: el('path', { class: 'lead' }, cg), rect: el('rect', { rx: 6, height: CHIP_H }, cg), text: el('text', {}, cg) } };
      wireHover(hit, 'edge', e.id, set);
    }
    /* a connection's state goes on its lines and on its chip, which sit in different layers */
    function edgeOn(id, cls) { var r = S.eref[id]; r.set.classList.add(cls); r.chip.g.classList.add(cls); }
    function zoomGlyph(cx, cy) {
      return 'M' + f(cx - 2.2) + ' ' + f(cy - 2.2) + 'h4.4v4.4M' + f(cx + 2.2) + ' ' + f(cy - 2.2) + 'l-4.6 4.6';
    }
    function fit(t, max) {
      var len = t.getComputedTextLength();
      if (!len || len <= max + 1) return;
      var fs = parseFloat(window.getComputedStyle(t).fontSize) || 13;
      t.style.fontSize = Math.max(9.5, fs * max / len * 0.97) + 'px';
      var s = t.textContent;
      while (s.length > 3 && t.getComputedTextLength() > max) { s = s.slice(0, -1); t.textContent = s + '…'; }
    }
    function drawNode(n, b) {
      var nr = resultOf(n), ns = statusOf(n);
      var g = el('g', {
        class: 'node k-' + (KIND[n.kind] ? n.kind : 'service') + (n.ghost ? ' ghost' : '') + (n.tech ? ' has-tech' : '') +
          (nr ? ' r-' + nr : '') + (ns ? ' st-' + ns : ''),
        'data-node': n.id, tabindex: 0, role: 'button',
        'aria-label': (n.label || n.id) + (ns ? '. ' + STATUS[ns].word : '') + (holdsOf(n).length ? '. ' + holdsOf(n).length + ' inside' : '') + (n.peek ? '. ' + n.peek : '')
      }, S.layer.nodes);
      outline(g, shapeOf(n), b);
      /* the icon and the label travel as one group, centred in the box; with the Labels
         layer on, the group slides to centre on the wider of the label and the tech line */
      var cg = el('g', { class: 'cnt' }, g);
      var ico = el('use', { class: 'ico', href: '#i-' + (n.icon || 'service'), y: b.cy - ICON / 2, width: ICON, height: ICON }, cg);
      var lg = el('g', { class: 'lblg' }, cg);
      var t = el('text', { class: 'lbl', y: b.cy + 4.5 }, lg);
      t.textContent = n.label || n.id;
      fit(t, roomOf(n));
      var lw = textW(t), tw = 0, tt = null;
      if (n.tech) {
        tt = el('text', { class: 'tech', y: b.cy + 14 }, cg);
        tt.textContent = n.tech;
        fit(tt, roomOf(n));
        tw = textW(tt);
      }
      var x0 = b.cx - (ICON + IGAP + lw) / 2, x1 = b.cx - (ICON + IGAP + Math.max(lw, tw)) / 2;
      ico.setAttribute('x', f(x0));
      t.setAttribute('x', f(x0 + ICON + IGAP));
      if (tt) tt.setAttribute('x', f(x0 + ICON + IGAP));
      if (x1 < x0 - 0.5) cg.style.setProperty('--sx', f(x1 - x0) + 'px');
      if (ns === 'removed') {
        /* from the label's own x, inside lg, so it lifts and slides with the label */
        var tx0 = x0 + ICON + IGAP, sx = t.getComputedTextLength() || lw;
        el('line', { class: 'strike', x1: f(tx0), y1: f(b.cy + 0.5), x2: f(tx0 + sx), y2: f(b.cy + 0.5) }, lg);
      }
      S.obs.push({ x: b.x, y: b.y, w: b.w, h: b.h });
      if (n.segment && !n.ghost) {
        S.obs.push(disc(b.x + b.w - 3, b.y + 3, 9.5));
        var sg = el('g', { class: 'seg', role: 'button', 'aria-label': 'Open the inside of ' + (n.label || n.id) }, g);
        el('circle', { cx: b.x + b.w - 3, cy: b.y + 3, r: 9.5 }, sg);
        el('path', { d: zoomGlyph(b.x + b.w - 3, b.y + 3) }, sg);
        var tl = el('title', {}, sg); tl.textContent = 'Open the inside of ' + (n.label || n.id);
        sg.addEventListener('click', function (ev) { ev.stopPropagation(); hoverOff(); openSegment(n.segment, n.id); });
      }
      if (nr) {
        S.obs.push(disc(b.x + 3, b.y + 3, 9.5));
        var rb = el('g', { class: 'nres r-' + nr, transform: 'translate(' + f(b.x + 3) + ' ' + f(b.y + 3) + ')' }, g);
        resGlyph(rb, nr, 9.5);
        var rt = el('title', {}, rb); rt.textContent = RES[nr].word;
      }
      if (ns) {
        /* the tag straddles the box's foot, right-aligned: the corners hold the result and ⤢ */
        var sg2 = el('g', { class: 'nstat s-' + ns }, g);
        var sr = el('rect', { y: f(b.y + b.h - 8), height: 16, rx: 4.5 }, sg2);
        var stx = el('text', { y: f(b.y + b.h + 0.5), 'text-anchor': 'middle', 'dominant-baseline': 'central' }, sg2);
        stx.textContent = STATUS[ns].tag;
        var sw = (stx.getComputedTextLength() || STATUS[ns].tag.length * 6.8) + 13, sx1 = b.x + b.w - 12;
        sr.setAttribute('x', f(sx1 - sw)); sr.setAttribute('width', f(sw));
        stx.setAttribute('x', f(sx1 - sw / 2));
        S.obs.push({ x: sx1 - sw, y: b.y + b.h - 8, w: sw, h: 16 });
        var st0 = el('title', {}, sg2); st0.textContent = STATUS[ns].word;
      }
      var inside = holdsOf(n).length;
      if (inside) {
        var hg = el('g', { class: 'nstat nholds' }, g), hr = el('rect', { y: f(b.y + b.h - 8), height: 16, rx: 8, x: f(b.x + 12) }, hg);
        var ht = el('text', { y: f(b.y + b.h + 0.5), 'text-anchor': 'middle', 'dominant-baseline': 'central' }, hg);
        ht.textContent = inside + ' INSIDE';
        var hw = (ht.getComputedTextLength() || 52) + 15;
        hr.setAttribute('width', f(hw)); ht.setAttribute('x', f(b.x + 12 + hw / 2));
        S.obs.push({ x: b.x + 12, y: b.y + b.h - 8, w: hw, h: 16 });
      }
      S.nref[n.id] = { g: g, b: b };
      wireHover(g, 'node', n.id, g);
    }
    /* ✓ ✕ ⚠ drawn, not typed, so they read the same in every font, theme and print */
    function resGlyph(g, r, rad) {
      if (r === 'error') {
        var k = rad / 9.5;
        el('path', { class: 'rbg', d: 'M0 ' + f(-9.8 * k) + 'L' + f(9.4 * k) + ' ' + f(7 * k) + 'H' + f(-9.4 * k) + 'Z' }, g);
        el('path', { class: 'rfg', d: 'M0 ' + f(-3.6 * k) + 'V' + f(1.6 * k) + 'M0 ' + f(4.4 * k) + 'v.1' }, g);
      } else {
        el('circle', { class: 'rbg', r: rad }, g);
        el('path', { class: 'rfg', d: r === 'pass'
          ? 'M' + f(-rad * 0.42) + ' 0.2l' + f(rad * 0.3) + ' ' + f(rad * 0.3) + 'l' + f(rad * 0.56) + ' ' + f(-rad * 0.6)
          : 'M' + f(-rad * 0.36) + ' ' + f(-rad * 0.36) + 'L' + f(rad * 0.36) + ' ' + f(rad * 0.36) + 'M' + f(rad * 0.36) + ' ' + f(-rad * 0.36) + 'L' + f(-rad * 0.36) + ' ' + f(rad * 0.36) }, g);
      }
      return g;
    }

    /* ── flows: which lanes a step walks, and which way ──────────────────── */
    function laneFor(a, b) {
      for (var i = 0; i < S.lanes.length; i++) {
        var L = S.lanes[i], e = L.edge;
        if (e.from === a && e.to === b && L.dir === 1) return { lane: L, back: false, edge: e };
        if (e.from === b && e.to === a) {
          if (e.both && L.dir === -1) return { lane: L, back: false, edge: e };
          if (!e.both && L.dir === 1) return { lane: L, back: true, edge: e };
        }
      }
      return { lane: null, back: false, edge: null };
    }
    function hops(st) {
      var out = [], path = st.path || [], res = resultOf(st), last = path.length - 2;
      for (var i = 0; i < path.length - 1; i++) {
        var hp = laneFor(path[i], path[i + 1]);
        hp.a = path[i]; hp.b = path[i + 1]; hp.i = i;
        hp.mode = (st.fail || res === 'fail') && i === last ? 'fail'
          : res === 'error' && i === 0 ? 'error'
          : hp.edge && hp.edge.mode === 'async' ? 'event'
          : hp.back ? 'response' : 'request';
        /* a failed step got as far as its last hop; a rejected one never left its first */
        hp.result = res === 'pass' ? 'pass' : res === 'fail' ? (i === last ? 'fail' : 'pass')
          : res === 'error' ? (i === 0 ? 'error' : null) : null;
        hp.walked = !(res === 'error' && i > 0);
        out.push(hp);
      }
      return out;
    }
    function applyFlow() {
      fig.style.setProperty('--flow', hasFlows() ? flowAccent(S.flow) : 'var(--dim)');
      R.map.classList.toggle('noflow', !hasFlows());
      S.lanes.forEach(function (L) { L.inFlow = L.fwd = L.back = false; L.res = resultOf(L.edge); });
      flow().steps.forEach(function (st) {
        hops(st).forEach(function (hp) {
          if (!hp.lane || !hp.walked) return;
          hp.lane.inFlow = true;
          if (hp.back) hp.lane.back = true; else hp.lane.fwd = true;
          hp.lane.res = stronger(hp.lane.res, hp.result);
        });
      });
      restLanes();
      renderBadges(); renderMarks(); updateChips(); renderDots(); caption(-1); renderSeq(); printSteps(); renderKey();
    }
    /* at rest a lane moves the way the flow mostly uses it; with no flows at all,
       every connection drifts in its own direction, in ink */
    function restLanes() {
      var none = !hasFlows();
      S.lanes.forEach(function (L) {
        L.g.classList.toggle('live', !!L.inFlow);
        L.g.classList.toggle('ink', none);
        L.g.classList.toggle('rev', !!(L.inFlow && !L.fwd && L.back));
        L.g.classList.remove('hot', 'failing', 'r-pass', 'r-fail', 'r-error');
        if (L.res) L.g.classList.add('r-' + L.res);
      });
    }
    /* the outcome is visible before anyone presses Walk through: a static ✕ where a
       call failed, a ⚠ where a command was rejected — for connections and steps alike */
    function markAt(pts, r) { return pointAt(pts, r === 'fail' ? 0.62 : 0.15); }
    function renderMarks() {
      var gm = S.layer.marks; gm.innerHTML = '';
      S.mobs = [];
      S.spec.edges.forEach(function (e) {
        var r = resultOf(e);
        if ((r !== 'fail' && r !== 'error') || !S.eref[e.id]) return;
        var pt = markAt(S.eref[e.id].pts, r);
        S.mobs.push(disc(pt.x, pt.y, 10));
        resGlyph(el('g', { class: 'rmark r-' + r, 'data-edge': e.id, transform: 'translate(' + f(pt.x) + ' ' + f(pt.y) + ')' }, gm), r, 8.5);
      });
      flow().steps.forEach(function (st, si) {
        var r = resultOf(st);
        if (r !== 'fail' && r !== 'error') return;
        var hs = hops(st), hp = r === 'fail' ? hs[hs.length - 1] : hs[0];
        if (!hp || !hp.lane) return;
        var pts = hp.back ? hp.lane.pts.slice().reverse() : hp.lane.pts, pt = markAt(pts, r);
        S.mobs.push(disc(pt.x, pt.y, 10));
        resGlyph(el('g', { class: 'rmark r-' + r, 'data-si': si, 'data-edge': hp.edge.id,
          transform: 'translate(' + f(pt.x) + ' ' + f(pt.y) + ')' }, gm), r, 8.5);
      });
    }
    function stopPoint(st, hp) {
      var pts = hp.back ? hp.lane.pts.slice().reverse() : hp.lane.pts;
      return markAt(pts, hp.mode === 'fail' ? 'fail' : 'error');
    }
    function renderKey() {
      var fl = hasFlows(), any = { pass: 0, fail: 0, error: 0 }, sp = S.spec;
      (sp.nodes || []).concat(sp.edges || []).forEach(function (x) { var r = resultOf(x); if (r) any[r] = 1; });
      (sp.flows || []).forEach(function (f0) { (f0.steps || []).forEach(function (st) { var r = resultOf(st); if (r) any[r] = 1; }); });
      var mv = fl ? 'live' : 'ink', rows = [
        '<svg viewBox="0 0 44 14"><g class="edge m-sync ' + mv + '"><path class="line" d="M2 7H42"/></g></svg><span>Synchronous call; the dashes travel with the request</span>',
        '<svg viewBox="0 0 44 14"><g class="edge m-async ' + mv + '"><path class="line" d="M2 7H42"/></g></svg><span>Asynchronous message; nobody waits on it</span>',
        '<svg viewBox="0 0 44 14"><g class="edge m-async ' + mv + '"><path class="line" d="M2 4H42"/><path class="line" d="M42 10H2"/></g></svg><span>Two lanes: traffic both ways</span>'];
      if (fl) rows.push(
        '<svg viewBox="0 0 44 14"><g class="edge m-sync"><path class="line" d="M2 7H42"/></g></svg><span>Exists, but not part of this flow</span>',
        '<svg viewBox="0 0 44 14"><g class="stepno"><circle cx="22" cy="7" r="7"/><text x="22" y="7">3</text></g></svg><span>Step number; press it to play that step</span>');
      if (any.pass) rows.push('<svg viewBox="0 0 44 14"><g class="edge m-sync r-pass ' + mv + '"><path class="line" d="M2 7H42"/></g></svg><span>Passed: verified by the run</span>');
      if (any.fail) rows.push('<svg viewBox="0 0 44 14"><g class="edge m-sync r-fail"><path class="line" d="M2 7H42"/></g><g class="rmark r-fail" transform="translate(27 7)"><circle class="rbg" r="6.5"/><path class="rfg" d="M-2.3 -2.3L2.3 2.3M2.3 -2.3L-2.3 2.3"/></g></svg><span>Failed here: the target said no</span>');
      if (any.error) rows.push('<svg viewBox="0 0 44 14"><g class="edge m-sync r-error"><path class="line" d="M2 7H42"/></g><g class="rmark r-error" transform="translate(9 7)"><path class="rbg" d="M0 -6.2L5.9 4.4H-5.9Z"/><path class="rfg" d="M0 -2.5V.8M0 2.6v.1"/></g></svg><span>Rejected: the command never ran</span>');
      rows.push('<svg viewBox="0 0 44 14"><g class="node k-service"><g class="seg"><circle cx="22" cy="7" r="6.5"/><path d="M19.8 4.8h4.4v4.4M24.2 4.8l-4.4 4.4"/></g></g></svg><span>Opens a segment: the inside of that box</span>');
      Object.keys(STATUS).forEach(function (s0) {
        if (!(sp.nodes || []).some(function (n) { return statusOf(n) === s0; })) return;
        rows.push('<svg viewBox="0 0 44 14"><g class="nstat s-' + s0 + '"><rect x="0.5" y="1" width="43" height="12" rx="3.5"/>' +
          '<text x="22" y="7.4" text-anchor="middle" dominant-baseline="central">' + STATUS[s0].tag + '</text></g></svg><span>' + STATUS[s0].word + '</span>');
      });
      Object.keys(SHAPE).forEach(function (k) {
        if (!(sp.nodes || []).some(function (n) { return shapeOf(n) === k; })) return;
        var g = el('g', { class: 'node keyshape' }); outline(g, k, { x: 3, y: 3, w: 104, h: 40 });
        rows.push('<svg viewBox="0 0 110 46">' + g.outerHTML + '</svg><span>' + SHAPE[k] + '</span>');
      });
      if ((sp.nodes || []).some(function (n) { return holdsOf(n).length; })) rows.push('<svg viewBox="0 0 44 14"><g class="nstat nholds"><rect x="0.5" y="1" width="43" height="12" rx="6"/>' +
        '<text x="22" y="7.4" text-anchor="middle" dominant-baseline="central">3 INSIDE</text></g></svg><span>How many things it holds; click the box to read them</span>');
      R.key.innerHTML = rows.join('');
    }
    function renderBadges() {
      var gb = S.layer.badges; gb.innerHTML = '';
      var perLane = [];
      S.bobs = [];
      flow().steps.forEach(function (st, si) {
        var hp = hops(st)[0];
        if (!hp || !hp.lane) return;
        var slot = perLane.filter(function (x) { return x.lane === hp.lane; })[0];
        if (!slot) perLane.push(slot = { lane: hp.lane, list: [] });
        slot.list.push({ st: st, si: si, back: hp.back, res: resultOf(st), single: hops(st).length === 1 });
      });
      perLane.forEach(function (slot) {
        var n = slot.list.length;
        slot.list.forEach(function (it, k) {
          /* one badge sits mid-lane (a response nearer its own start on a two-lane edge);
             several share the lane evenly, in step order, so none lands on another */
          var t = n === 1 ? (slot.lane.edge.both ? 0.3 : 0.5) : 0.3 + k * (0.4 / (n - 1));
          if (n === 1 && it.res === 'error') t = 0.62;                 // ⚠ sits at 15% of this lane
          else if (n === 1 && it.res === 'fail' && it.single) t = 0.3;  // ✕ sits at 62% of this lane
          if (it.back && n === 1) t = 1 - t;
          var pt = pointAt(slot.lane.pts, t);
          var g = el('g', { class: 'stepno' + (it.st.fail ? ' fail' : '') + (it.res ? ' r-' + it.res : ''), 'data-si': it.si,
            'data-edge': slot.lane.edge.id, tabindex: 0, role: 'button',
            'aria-label': 'Step ' + (it.si + 1) + (it.res ? ', ' + RES[it.res].step : '') + ': ' + (it.st.say || '') }, gb);
          el('circle', { cx: f(pt.x), cy: f(pt.y), r: 10.5 }, g);
          S.bobs.push(disc(pt.x, pt.y, 11.5));                         // its ink ring included
          var tx = el('text', { x: f(pt.x), y: f(pt.y) + 0.5 }, g);
          tx.textContent = it.si + 1;
          g.addEventListener('click', function (ev) { ev.stopPropagation(); goStep(it.si); });
          g.addEventListener('keydown', function (ev) {
            if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); ev.stopPropagation(); goStep(it.si); }
          });
          g.addEventListener('pointerenter', function () { if (S.step < 0 && !S.playing) mark(it.si); });
          g.addEventListener('pointerleave', function () { if (S.step < 0 && !S.playing) clearStep(); });
        });
      });
    }
    /* the chip on a connection: its protocol, its timing, or both. The steps and marks of
       the current flow are in the way too, so a new flow places the chips again. The chips
       with the fewest free places go first; each takes its cheapest place that covers
       nothing (chipSpots), and the cheapest of all when nothing is free. */
    function updateChips() {
      if (!S.obs) return;
      var u = ui(), todo = [], lines = [];
      Object.keys(S.eref).forEach(function (id) {
        var ref = S.eref[id], pad = (ref.both ? G.lane : 0) + 1;
        for (var i = 0; i < ref.pts.length - 1; i++) lines.push({ id: id, i: i, a: ref.pts[i], b: ref.pts[i + 1], pad: pad });
      });
      var fixed = S.obs.concat(S.bobs || [], S.mobs || []), taken = [];
      Object.keys(S.eref).forEach(function (id) {
        var e = S.edges[id], ref = S.eref[id], parts = [];
        if (u.labels || !u.times) parts.push(e.label);
        if (u.times && e.ms) parts.push(e.ms);
        var c = ref.chip, text = parts.filter(Boolean).join(' · ');
        c.text.textContent = text;
        if (!text) { c.g.setAttribute('visibility', 'hidden'); return; }
        c.g.removeAttribute('visibility');
        var w = (c.text.getComputedTextLength() || text.length * 6.3) + 14;
        var spots = chipSpots(id, ref.pts, ref.both, w, S.L.W, S.L.H, lines, fixed);
        todo.push({ c: c, spots: spots, free: spots.filter(function (s) { return !s.hard; }).length });
      });
      todo.sort(function (a, b) { return a.free - b.free; });
      todo.forEach(function (t) {
        var best = null, bk = Infinity;
        t.spots.forEach(function (s) {
          var hard = s.hard + taken.reduce(function (a, o) { return a + area(s.r, o, 2); }, 0);
          var k = s.cost + (hard ? 1000 + hard : 0);
          if (k < bk) { bk = k; best = s; }
        });
        var r = best.r, c = t.c;
        taken.push(r);
        c.rect.setAttribute('x', f(r.x)); c.rect.setAttribute('y', f(r.y)); c.rect.setAttribute('width', f(r.w));
        c.text.setAttribute('x', f(r.x + r.w / 2)); c.text.setAttribute('y', f(r.y + CHIP_H / 2 + 0.5));
        c.text.setAttribute('text-anchor', 'middle'); c.text.setAttribute('dominant-baseline', 'central');
        c.lead.setAttribute('d', best.lead);
      });
    }

    /* ── the sequence: the same flow, laid out in time ───────────────────── */
    function renderSeq() {
      var svg = R.seq; svg.innerHTML = '';
      S.seqRows = [];
      var fl = flow(), parts = [], rows = [];
      fl.steps.forEach(function (st, si) {
        hops(st).forEach(function (hp) {
          if (!hp.walked) return;
          [hp.a, hp.b].forEach(function (id) { if (parts.indexOf(id) < 0) parts.push(id); });
          rows.push({ st: st, si: si, h: hp });
        });
      });
      var left = 24, top = 50, headH = 46, rowH = 44;   // top clears the layers pill
      var W = Math.max(1000, left * 2 + parts.length * 158), cw = (W - left * 2) / Math.max(1, parts.length);
      var H = top + headH + 26 + rows.length * rowH + 18;
      function X(id) { return left + cw * parts.indexOf(id) + cw / 2; }
      svg.setAttribute('viewBox', '0 0 ' + W + ' ' + H);
      svg.setAttribute('aria-label', (fl.label || '') + ' as a sequence: ' + fl.steps.map(function (st, i) {
        return (i + 1) + '. ' + (st.say || ''); }).join(' '));
      var gRows = el('g', {}, svg), gLife = el('g', {}, svg), gMsg = el('g', {}, svg);
      S.layer.seqfx = el('g', { class: 'fx' }, svg);
      var visible = !R.viewSeq.hidden;
      parts.forEach(function (id) {
        var n = S.nodes[id] || { id: id, label: id, kind: 'service', icon: 'service' }, x = X(id), w = Math.min(cw - 18, 156);
        el('line', { class: 'life', x1: x, y1: top + headH, x2: x, y2: H - 8 }, gLife);
        var g = el('g', { class: 'node k-' + (KIND[n.kind] ? n.kind : 'service') + (n.ghost ? ' ghost' : ''), 'data-node': id,
          tabindex: 0, role: 'button', 'aria-label': n.label || id }, gLife);
        el('rect', { class: 'shape', x: x - w / 2, y: top, width: w, height: headH - 6, rx: 10 }, g);
        var hu = el('use', { class: 'ico', href: '#i-' + (n.icon || 'service'), y: top + 5, width: 30, height: 30 }, g);
        var t = el('text', { class: 'lbl', y: top + 24.5 }, g);
        t.textContent = n.label || id;
        if (visible) fit(t, w - 50);
        var hx = x - (36 + Math.min(textW(t), w - 50)) / 2;     // icon, gap and label, centred on the lifeline
        hu.setAttribute('x', f(hx)); t.setAttribute('x', f(hx + 36));
        wireHover(g, 'node', id, g);
      });
      rows.forEach(function (r, k) {
        var y = top + headH + 34 + k * rowH, x1 = X(r.h.a), x2 = X(r.h.b), dir = x2 > x1 ? 1 : -1;
        var band = el('rect', { class: 'band', x: 6, y: f(y - rowH / 2 + 3), width: W - 12, height: rowH - 6, rx: 9 }, gRows);
        var g = el('g', { class: 'msg ' + r.h.mode + (r.h.result ? ' r-' + r.h.result : '') }, gMsg);
        var xs = x1 + dir * 12;
        var xe = r.h.mode === 'fail' ? x1 + (x2 - x1) * 0.62 : r.h.mode === 'error' ? x1 + dir * 46 : x2 - dir * 3;
        var p = el('path', { class: 'line', d: 'M' + f(xs) + ' ' + y + 'H' + f(xe) }, g);
        if (r.h.mode === 'fail') {
          var xg = el('g', { transform: 'translate(' + f(xe) + ' ' + y + ')' }, g), xm = el('g', { class: 'xmark' }, xg);
          el('circle', { r: 8 }, xm); el('path', { d: 'M-3.2 -3.2L3.2 3.2M3.2 -3.2L-3.2 3.2' }, xm);
        } else if (r.h.mode === 'error') {
          resGlyph(el('g', { class: 'rmark r-error', transform: 'translate(' + f(xe) + ' ' + y + ')' }, g), 'error', 8.5);
        } else el('path', { class: 'head', d: 'M' + f(x2 - dir * 9.5) + ' ' + (y - 4.6) + 'L' + f(x2 - dir * 2.5) + ' ' + y +
          'L' + f(x2 - dir * 9.5) + ' ' + (y + 4.6) }, g);
        var tx = el('text', { x: f(r.h.mode === 'error' ? (xs + xe) / 2 : (x1 + x2) / 2), y: y - 8 }, g);
        tx.textContent = r.st.msg || '';
        if (r.h.i === 0) {
          var rr = resultOf(r.st);
          var bg = el('g', { class: 'stepno' + (r.st.fail ? ' fail' : '') + (rr ? ' r-' + rr : ''), 'data-si': r.si }, gMsg);
          el('circle', { cx: x1, cy: y, r: 10.5 }, bg);
          var bt = el('text', { x: x1, y: y + 0.5 }, bg); bt.textContent = r.si + 1;
          bg.addEventListener('click', function () { goStep(r.si); });
        }
        S.seqRows.push({ si: r.si, band: band, g: g, path: p, mode: r.h.mode });
      });
    }

    /* ── chrome: header, flows, views, layers, spec ──────────────────────── */
    function renderHeader() {
      var sp = S.spec, isSeg = !!S.seg || ROOT.kind === 'segment';
      R.crumbs.innerHTML = '<span class="fv-chip' + (isSeg ? ' seg' : '') + '">' + (isSeg ? 'Segment' : 'System') + '</span>';
      if (S.seg) {
        var b = h('button', null, icon('back') + ' ' + esc(ROOT.name || ROOT.title || 'Back'), R.crumbs);
        b.type = 'button'; b.title = 'Back to the whole system (Esc)';
        b.addEventListener('click', function () { leaveSegment(); });
        R.crumbs.insertAdjacentHTML('beforeend', '<span class="sep">›</span><span>' + esc(sp.name || '') + '</span>');
      } else if (sp.name) R.crumbs.insertAdjacentHTML('beforeend', '<span>' + esc(sp.name) + '</span>');
      R.title.textContent = sp.title || '';
      R.lede.textContent = sp.lede || '';
      R.lede.hidden = !sp.lede;
    }
    function renderFlows() {
      R.flows.innerHTML = '';
      S.spec.flows.forEach(function (fl, i) {
        var b = h('button', 'fv-flow', '<span class="fd"></span>' + esc(fl.label || 'Flow ' + (i + 1)) +
          '<span class="n">' + (fl.steps || []).length + '</span>', R.flows);
        b.type = 'button';
        b.setAttribute('role', 'radio');
        b.setAttribute('aria-checked', String(i === S.flow));
        b.style.setProperty('--fc', chipColor(i));
        var o = flowOutcome(fl);
        if (o) b.title = o === 'pass' ? 'Every step passed' : o === 'fail' ? 'A step failed' : 'A command was rejected';
        b.addEventListener('click', function () { setFlow(i); });
      });
      R.flows.hidden = S.spec.flows.length < 2;
    }
    function setFlow(i) {
      if (i === S.flow) return;
      rest(); hoverOff();
      S.flow = i;
      persistUi({ flow: i });
      renderFlows(); applyFlow();
      if (DR && DR.owner === self && DR.what) {
        if (DR.what.type === 'step') closeDrawer(); else openDrawer(DR.what.type, DR.what.id);
      }
    }
    function setView(v, init) {
      if (v === 'seq' && !hasFlows()) v = 'map';
      if (S.view !== v) { pause(); cancelRun(); }
      S.view = v;
      if (!init) persistUi({ view: v });
      R.tabs.seq.hidden = !hasFlows();
      R.viewMap.hidden = v !== 'map'; R.viewSeq.hidden = v !== 'seq'; R.viewSpec.hidden = v !== 'spec';
      Object.keys(R.tabs).forEach(function (k) { R.tabs[k].setAttribute('aria-selected', String(k === v)); });
      R.layers.hidden = v === 'spec';
      R.tg.labels.hidden = R.tg.times.hidden = v !== 'map';
      R.rail.hidden = v === 'spec' || !hasFlows();
      R.key.hidden = !ui().key || v === 'spec';
      hoverOff();
      if (v === 'seq') renderSeq();
      if (v === 'map') updateChips();
      if (v !== 'spec' && S.step >= 0) mark(S.step);
      setPlay();
    }
    function applyLayers() {
      var u = ui();
      R.map.classList.toggle('show-labels', !!u.labels);
      R.map.classList.toggle('show-times', !!u.times);
      ['labels', 'times', 'key'].forEach(function (k) { R.tg[k].setAttribute('aria-pressed', String(!!u[k])); });
      R.key.hidden = !u.key || S.view === 'spec';
      updateChips();
    }
    function specSource() { return S.seg ? ROOT.segments[S.seg] : ROOT; }
    function hl(json) {
      return esc(json).replace(/(&quot;(?:[^&]|&(?!quot;))*?&quot;)(\s*:)?|(-?\b\d+(?:\.\d+)?\b)|([{}\[\],])/g,
        function (m, s, colon, num, p) {
          if (s) return '<span class="' + (colon ? 'j-k' : 'j-s') + '">' + s + '</span>' + (colon || '');
          if (num) return '<span class="j-n">' + num + '</span>';
          return '<span class="j-p">' + p + '</span>';
        });
    }
    function renderSpec() { R.specPre.innerHTML = hl(JSON.stringify(specSource(), null, 2)); }
    function printSteps() {
      R.print.innerHTML = flow().steps.map(function (st) {
        var rr = resultOf(st);
        return '<li>' + (rr ? '<b class="fv-res r-' + rr + '">' + RES[rr].glyph + ' ' + esc(RES[rr].step) + '</b> — ' : '') + esc(st.say || '') + '</li>';
      }).join('');
      R.print.hidden = !hasFlows();
    }
    function renderAll() {
      /* the first paint is the resting state itself, never a transition into it —
         a screenshot, a print or an audit taken at once sees the real outcome */
      R.map.classList.add('fv-instant');
      renderHeader(); renderMap(); renderFlows(); applyFlow(); applyLayers(); renderSpec();
      requestAnimationFrame(function () { requestAnimationFrame(function () { R.map.classList.remove('fv-instant'); }); });
    }

    /* ── walking a flow: highlight, then send a packet down each hop ─────── */
    function cancelRun() {
      S.run++;
      if (S.raf) cancelAnimationFrame(S.raf);
      clearTimeout(S.timer);
      [S.layer.fx, S.layer.seqfx].forEach(function (g) { if (g) g.innerHTML = ''; });
    }
    function clearStep() {
      R.map.classList.remove('stepping');
      restLanes();
      $$('.hot, .now', R.map).forEach(function (x) { x.classList.remove('hot', 'now'); });
      S.seqRows.forEach(function (r) { r.band.classList.remove('now'); r.g.classList.remove('now'); });
      paintDots(-1);
      caption(-1);
    }
    function mark(si) {
      var st = flow().steps[si];
      if (!st) return;
      R.map.classList.remove('focus');
      restLanes();
      $$('.hot, .now', R.map).forEach(function (x) { x.classList.remove('hot', 'now'); });
      R.map.classList.add('stepping');
      hops(st).forEach(function (hp) {
        if (!hp.lane || !hp.walked) return;
        hp.lane.g.classList.add('hot');
        hp.lane.g.classList.toggle('rev', hp.back);
        if (hp.result || resultOf(st)) {
          hp.lane.g.classList.remove('r-pass', 'r-fail', 'r-error');
          if (hp.result) hp.lane.g.classList.add('r-' + hp.result);
        }
        if (hp.mode === 'fail') hp.lane.g.classList.add('failing');
        edgeOn(hp.edge.id, 'hot');
        [hp.a, hp.b].forEach(function (id) { if (S.nref[id]) S.nref[id].g.classList.add('hot'); });
      });
      $$('.stepno', R.map).forEach(function (b) {
        var on = +b.getAttribute('data-si') === si;
        b.classList.toggle('hot', on); b.classList.toggle('now', on);
      });
      $$('.rmark[data-si]', R.map).forEach(function (m) { m.classList.toggle('hot', +m.getAttribute('data-si') === si); });
      S.seqRows.forEach(function (r) {
        var on = r.si === si; r.band.classList.toggle('now', on); r.g.classList.toggle('now', on);
      });
      paintDots(si);
      caption(si);
    }
    function land(id) {
      if (!id || !S.nref[id]) return;
      var g = S.nref[id].g;
      g.classList.add('land');
      setTimeout(function () { g.classList.remove('land'); }, 380);
    }
    function fly(path, back, mode, msg, layer, cb, token, landId, stop, res, endAt) {
      var len = path.getTotalLength();
      var pk = el('g', { class: 'pkt' + (mode === 'fail' ? ' fail' : mode === 'error' ? ' error' : res === 'pass' ? ' pass' : '') }, layer);
      el('circle', { class: 'halo', r: 10 }, pk);
      el('circle', { class: 'core', r: 5 }, pk);
      var tag = null;
      if (msg) {
        tag = el('g', { class: 'ptag' }, layer);
        var r = el('rect', { rx: 9, height: 18, y: -9 }, tag), t = el('text', {}, tag);
        t.textContent = msg;
        var w = (t.getComputedTextLength() || msg.length * 6.4) + 16;
        r.setAttribute('x', f(-w / 2)); r.setAttribute('width', f(w));
      }
      var speed = mode === 'event' ? 150 : 240;
      var dur = still() ? 0 : Math.max(450, len * stop / speed * 1000), t0 = performance.now();
      function place(k) {
        var e = ease(k) * stop, p = path.getPointAtLength(len * (back ? 1 - e : e));
        pk.setAttribute('transform', 'translate(' + f(p.x) + ' ' + f(p.y) + ')');
        if (tag) tag.setAttribute('transform', 'translate(' + f(p.x) + ' ' + f(p.y - 21) + ')');
        return p;
      }
      function frame(now) {
        if (token !== S.run) return;
        var k = dur ? Math.min(1, (now - t0) / dur) : 1, p = place(k);
        if (k < 1) { S.raf = requestAnimationFrame(frame); return; }
        if (mode === 'fail' || mode === 'error') {
          var q = endAt || p;                              // land exactly on the resting ✕ or ⚠
          var at = el('g', { transform: 'translate(' + f(q.x) + ' ' + f(q.y) + ')' }, layer);
          el('circle', { class: 'burst' + (mode === 'error' ? ' warn' : ''), r: 7 }, at);
          if (mode === 'fail') {
            var xm = el('g', { class: 'xmark' }, at);
            el('circle', { r: 8.5 }, xm);
            el('path', { d: 'M-3.4 -3.4L3.4 3.4M3.4 -3.4L-3.4 3.4' }, xm);
          } else resGlyph(el('g', { class: 'rmark r-error pop' }, at), 'error', 8.5);
          pk.remove();
        } else {
          land(landId);
          setTimeout(function () { if (pk.parentNode) pk.remove(); }, 160);
        }
        if (tag) setTimeout(function () { if (tag.parentNode) tag.remove(); }, mode === 'fail' || mode === 'error' ? 1200 : 160);
        cb();
      }
      place(0);
      S.raf = requestAnimationFrame(frame);
    }
    function playStep(si, done) {
      cancelRun();
      var token = S.run, st = flow().steps[si];
      if (!st) return;
      var hs = hops(st), i = 0;
      S.step = si;
      mark(si);
      var rows = S.seqRows.filter(function (r) { return r.si === si; });
      hs = hs.filter(function (hp) { return hp.walked; });
      (function next() {
        if (token !== S.run) return;
        if (i >= hs.length) { if (done) done(token); return; }
        var hp = hs[i], row = rows[i];
        i++;
        var stop = hp.mode === 'fail' ? 0.62 : hp.mode === 'error' ? 0.15 : 1;
        if (S.view === 'seq' && row) fly(row.path, false, hp.mode, st.msg, S.layer.seqfx, next, token, null, 1, hp.result);
        else if (S.view === 'map' && hp.lane) {
          fly(hp.lane.path, hp.back, hp.mode, st.msg, S.layer.fx, next, token, hp.b, stop, hp.result,
            stop < 1 && resultOf(st) ? stopPoint(st, hp) : null);
        } else next();
      })();
    }
    function setPlay(ended) {
      var ic = S.playing ? 'pause' : ended ? 'replay' : 'play';
      var label = S.playing ? 'Pause' : ended ? 'Replay' : S.step >= 0 ? 'Continue' : 'Walk through';
      R.play.innerHTML = icon(ic) + '<span>' + label + '</span>';
    }
    function play() {
      if (S.playing) { pause(); return; }
      var n = flow().steps.length;
      if (!n) return;
      S.playing = true; setPlay();
      (function go(si) {
        if (!S.playing) return;
        playStep(si, function (token) {
          if (!S.playing || token !== S.run) return;
          var dwell = Math.max(1100, words(flow().steps[si].say) * 150);
          if (si + 1 < n) S.timer = setTimeout(function () { if (S.playing && token === S.run) go(si + 1); }, dwell);
          else { S.playing = false; setPlay(true); }
        });
      })(S.step < 0 || S.step >= n - 1 ? 0 : S.step + 1);
    }
    function pause() { S.playing = false; clearTimeout(S.timer); setPlay(); }
    function goStep(si) { active = self; pause(); playStep(si); setPlay(); }
    function stepBy(d) {
      var n = flow().steps.length;
      if (!n) return;
      goStep(S.step < 0 ? (d > 0 ? 0 : n - 1) : Math.min(n - 1, Math.max(0, S.step + d)));
    }
    function rest() { pause(); cancelRun(); S.step = -1; clearStep(); setPlay(); }

    function renderDots() {
      R.dots.innerHTML = '';
      flow().steps.forEach(function (st, si) {
        var rr = resultOf(st);
        var b = h('button', 'fv-dot' + (st.fail ? ' fail' : '') + (rr ? ' r-' + rr : ''), String(si + 1), R.dots);
        b.type = 'button';
        b.setAttribute('aria-label', 'Step ' + (si + 1) + (rr ? ', ' + RES[rr].step : '') + ': ' + (st.say || ''));
        b.addEventListener('click', function () { goStep(si); });
        b.addEventListener('mouseenter', function () { if (S.step < 0 && !S.playing) mark(si); });
        b.addEventListener('mouseleave', function () { if (S.step < 0 && !S.playing) clearStep(); });
      });
      setPlay();
    }
    function paintDots(si) {
      $$('.fv-dot', R.dots).forEach(function (b, i) {
        b.classList.toggle('now', i === si);
        b.classList.toggle('seen', si >= 0 && i < si);
      });
    }
    function caption(si) {
      var fl = flow();
      if (si < 0) { R.cap.textContent = fl.summary || ''; return; }
      var st = fl.steps[si], rr = resultOf(st);
      R.cap.innerHTML = '<b>' + (si + 1) + '.</b> ' +
        (rr ? '<span class="fv-res r-' + rr + '">' + RES[rr].glyph + ' ' + esc(RES[rr].step) + '</span> — ' : '') +
        esc(st.say || '') + ' <button class="fv-more" type="button">Details</button>';
      $('.fv-more', R.cap).addEventListener('click', function () { toggleDrawer('step', si); });
    }

    /* ── hover: dim what a box does not touch, and peek ──────────────────── */
    var hovT, peekT, warmT, warm = false;
    function wireHover(target, type, id, g) {
      target.addEventListener('pointerenter', function (ev) { if (ev.pointerType !== 'touch' && !unmoved(ev)) hoverOn(type, id, g); });
      target.addEventListener('pointerleave', hoverOff);
      target.addEventListener('click', function (ev) { ev.stopPropagation(); hoverOff(); activate(type, id, ev); });
      if (type === 'node') {
        g.addEventListener('keydown', function (ev) {
          if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); ev.stopPropagation(); activate(type, id); }
        });
        g.addEventListener('focus', function () { if (g.matches(':focus-visible')) hoverOn(type, id, g); });
        g.addEventListener('blur', hoverOff);
      }
    }
    function activate(type, id, ev) {
      active = self;
      var n = type === 'node' && S.nodes[id];
      if (n && n.ghost && S.seg) { leaveSegment(n.ghost); return; }
      toggleDrawer(type, id);
      if (DR && DR.owner === self) { DR.at = ev && ev.detail ? { x: ev.clientX, y: ev.clientY } : null; hoverOff(); }
    }
    /* the drawer already shows this element: a second click closes it, so nobody hunts for the ✕ */
    function shows(type, id) {
      return !!(DR && DR.owner === self && DR.what && DR.what.type === type && DR.what.id === id && DR.el.classList.contains('on'));
    }
    function toggleDrawer(type, id) { if (shows(type, id)) closeDrawer(); else openDrawer(type, id); }
    function hoverOn(type, id, g, quiet) {
      clearTimeout(hovT);
      var svg = g.ownerSVGElement;
      hovT = setTimeout(function () {
        if (svg !== R.map || svg.classList.contains('stepping')) return;
        $$('.near, .hov', svg).forEach(function (x) { x.classList.remove('near', 'hov'); });
        svg.classList.add('focus');
        var near = {}, ids = [];
        if (type === 'node') {
          near[id] = 1;
          S.spec.edges.forEach(function (e) {
            if ((e.from === id || e.to === id) && S.eref[e.id]) { ids.push(e.id); near[e.from] = near[e.to] = 1; }
          });
        } else {
          var e = S.edges[id];
          ids.push(id); near[e.from] = near[e.to] = 1;
          edgeOn(id, 'hov');
        }
        Object.keys(near).forEach(function (n) { if (S.nref[n]) S.nref[n].g.classList.add('near'); });
        ids.forEach(function (eid) {
          edgeOn(eid, 'near');
          $$('.edge[data-edge="' + eid + '"], .stepno[data-edge="' + eid + '"], .rmark[data-edge="' + eid + '"]', svg)
            .forEach(function (x) { x.classList.add('near'); });
        });
      }, 60);
      if (!quiet) showPeek(type, id, g);
    }
    function hoverOff() {
      clearTimeout(hovT);
      R.map.classList.remove('focus');
      $$('.near, .hov', R.map).forEach(function (x) { x.classList.remove('near', 'hov'); });
      hidePeek();
    }
    function factsHtml(list) {
      return list && list.length ? '<div class="facts">' + list.slice(0, 3).map(function (x) {
        return '<span>' + esc(x) + '</span>'; }).join('') + '</div>' : '';
    }
    function svgToScreen(svg, x, y) {
      var m = svg.getScreenCTM();
      return { x: m.a * x + m.c * y + m.e, y: m.b * x + m.d * y + m.f };
    }
    var peekAt = null;                       // what the peek is about: {type, id, anchor}
    function showPeek(type, id, anchor) {
      clearTimeout(peekT); clearTimeout(warmT);
      peekT = setTimeout(function () {
        if (!fillPeek(type, id)) return;
        peekAt = { type: type, id: id, anchor: anchor };
        var pk = R.peek;
        pk.hidden = false;
        pk.classList.remove('on', 'below');
        placePeek();
        requestAnimationFrame(function () { pk.classList.add('on'); });
        warm = true;
      }, warm ? 0 : 150);
    }
    function fillPeek(type, id) {
      var pk = R.peek, html, k;
      if (type === 'node') {
        var n = S.nodes[id]; if (!n) return false;
        k = n.ghost ? 'var(--dim2)' : kindVar(n.kind);
        html = '<div class="pk">' + esc(n.ghost ? 'In the whole system' : typeOf(n)) +
          (n.tech ? ' · ' + esc(n.tech) : '') + '</div><h4>' + esc(n.label || id) + statusTag(n) + '</h4>' +
          (resultOf(n) ? '<div class="res r-' + resultOf(n) + '">' + RES[resultOf(n)].glyph + ' ' + esc(RES[resultOf(n)].word) + '</div>' : '') +
          '<p>' + esc(n.peek || '') + '</p>' +
          factsHtml(n.facts) + '<div class="hint">' + (n.ghost && S.seg ? '<span>Click to go back to it</span>'
            : '<span>' + clickHint('node', id) + '</span>' + (n.segment && !n.ghost ? '<span>⤢ opens its inside</span>' : '')) + '</div>';
      } else {
        var e = S.edges[id]; if (!e || !S.eref[id]) return false;
        k = e.mode === 'async' ? 'var(--stream)' : 'var(--f1)';
        html = '<div class="pk">' + (e.mode === 'async' ? 'Message' : 'Call') + (e.both ? ' · both ways' : '') +
          (e.label ? ' · ' + esc(e.label) : '') + '</div><h4>' + esc((S.nodes[e.from] || {}).label || e.from) +
          (e.both ? ' ⇄ ' : ' → ') + esc((S.nodes[e.to] || {}).label || e.to) + '</h4>' +
          (resultOf(e) ? '<div class="res r-' + resultOf(e) + '">' + RES[resultOf(e)].glyph + ' ' + esc(RES[resultOf(e)].word) + '</div>' : '') +
          '<p>' + esc(e.peek || '') + '</p>' +
          factsHtml(e.ms ? [e.ms] : []) + '<div class="hint"><span>' + clickHint('edge', id) + '</span></div>';
      }
      pk.innerHTML = html;
      pk.style.setProperty('--k', k);
      return true;
    }
    function clickHint(type, id) { return shows(type, id) ? 'Click again to close' : 'Click for everything'; }
    function peekRect(p) {
      if (!p) return null;
      if (p.type === 'node') return p.anchor.isConnected ? p.anchor.getBoundingClientRect() : null;
      if (!S.eref[p.id]) return null;
      var m = pointAt(S.eref[p.id].pts, 0.5), s = svgToScreen(R.map, m.x, m.y);
      return { left: s.x, top: s.y, bottom: s.y, width: 0, height: 0 };
    }
    /* Above the box when that fits in the window, else below it when that fits, else
       on the roomier side; always inside the window, the one thing that can cut it. */
    function placePeek() {
      var pk = R.peek, r = peekRect(peekAt), M = 8, GAP = 12;
      var vw = document.documentElement.clientWidth, vh = window.innerHeight;
      if (!r || r.bottom < 0 || r.top > vh) { hidePeek(); return; }    // its box is gone or scrolled away
      var w = pk.offsetWidth, hh = pk.offsetHeight;
      var up = r.top - GAP - M, down = vh - r.bottom - GAP - M, below = up < hh && down > up;
      var top = below ? r.bottom + GAP : r.top - GAP - hh;
      pk.classList.toggle('below', below);
      pk.style.left = Math.max(M, Math.min(r.left + r.width / 2 - w / 2, vw - w - M)) + 'px';
      pk.style.top = Math.max(M, Math.min(top, vh - hh - M)) + 'px';
    }
    /* fixed to the window, it follows its box when the page or the canvas scrolls */
    function followPeek() { if (peekAt && !R.peek.hidden && R.peek.classList.contains('on')) placePeek(); }
    function hidePeek() {
      clearTimeout(peekT);
      var pk = R.peek;
      pk.classList.remove('on');
      clearTimeout(warmT);
      warmT = setTimeout(function () { warm = false; if (!pk.classList.contains('on')) pk.hidden = true; }, 380);
    }

    /* ── the drawer: layer 3 ─────────────────────────────────────────────── */
    function add(parent, html) { return h('div', null, html, parent); }
    function depth(key) {
      if (!DEPTH) return null;
      var s = null;
      $$('section[data-for]', DEPTH).some(function (x) { if (x.getAttribute('data-for') === key) { s = x; return true; } return false; });
      if (!s) return null;
      var c = s.cloneNode(true);
      c.removeAttribute('data-for');
      return c;
    }
    function openDrawer(type, id, back) {
      var D = drawer(), was = D.owner === self && D.what, fresh = !D.owner;
      if (DR.owner && DR.owner !== self) { DR.owner.select(null); D.trail = []; }
      if (!back) { if (was && D.hop) D.trail.push(was); else D.trail = []; }
      D.hop = false;
      D.body.innerHTML = ''; D.ft.innerHTML = ''; D.ico.innerHTML = ''; D.ico.className = 'dr-ico';
      D.body.className = 'dr-body'; D.tech.textContent = '';
      D.ico.style.removeProperty('--k'); D.kind.style.removeProperty('--k');
      D.el.style.setProperty('--flow', 'var(--' + tone(S.flow) + ')');
      select(type, id);
      if (type === 'node') nodeDrawer(S.nodes[id], D);
      else if (type === 'edge') edgeDrawer(S.edges[id], D);
      else stepDrawer(id, D);
      wrapTables(D.body);
      var dep = $('.dr-dep', D.body); D.body.classList.toggle('two', !!(dep || $('.dr-con', D.body)));
      D.back.hidden = !D.trail.length;
      D.el.classList.add('on'); D.el.setAttribute('aria-hidden', 'false');
      D.body.scrollTop = 0;
      D.owner = self; D.what = { type: type, id: id };
      if (fresh) D.home = window.scrollY;
      if (window.FVCHAT && window.FVCHAT.giveWay) window.FVCHAT.giveWay();     // too narrow for both: the chat steps aside
      if (S.view === 'map') dock(fig, self.mark(), fresh && !still() && !S.trying); else dock(fig, null, false);
    }
    function select(type, id) {
      $$('.sel', R.map).forEach(function (x) { x.classList.remove('sel'); });
      if (type === 'node' && S.nref[id]) S.nref[id].g.classList.add('sel');
      if (type === 'edge' && S.eref[id]) edgeOn(id, 'sel');
    }
    function stepsTouching(pred, body) {
      var fl = flow(), items = [];
      fl.steps.forEach(function (st, si) { if (pred(st)) items.push({ st: st, si: si }); });
      if (items.length) {
        var wrap = add(body, '<h3>In “' + esc(fl.label || 'this flow') + '”</h3><ol class="steplist"></ol>');
        wrap.style.setProperty('--fc', 'var(--' + tone(S.flow) + ')');
        items.forEach(function (it) {
          var li = h('li', null, '<button type="button"><span class="num' + (it.st.fail ? ' fail' : '') +
            (resultOf(it.st) ? ' r-' + resultOf(it.st) : '') + '">' + (it.si + 1) +
            '</span><span>' + esc(it.st.say || '') + '</span></button>', $('ol', wrap));
          $('button', li).addEventListener('click', function () {
            if (window.innerWidth < 760) closeDrawer();
            goStep(it.si);
          });
        });
      }
      var others = [];
      S.spec.flows.forEach(function (o, i) { if (i !== S.flow && (o.steps || []).some(pred)) others.push(i); });
      if (others.length) {
        var p = add(body, '<p class="alsoin">' + (items.length ? 'Also in' : 'Not in this flow. It appears in') + ' ' +
          others.map(function (i) { return '<button type="button" data-flow="' + i + '">' + esc(S.spec.flows[i].label) + '</button>'; }).join(' · ') + '</p>');
        $$('[data-flow]', p).forEach(function (b) {
          b.addEventListener('click', function () { setFlow(+b.getAttribute('data-flow')); });
        });
      }
    }
    /* a fact that is a number reads as a number: "p99 200 ms" -> 200 ms over p99 */
    function stat(x) {
      var m = /^([~<>≤≥]?\s?[$€£]?\d[\d.,:]*\s?(?:ms|s|min|h|%|k|K|M|GB|MB|KB|TB|x|×)?)(?=\s|$)\s*(.*)$/.exec(x) ||
              /^(.*?)\s·?\s?(\d[\d.,:]*\s?(?:ms|s|min|h|%|GB|MB|KB|TB))$/.exec(x);
      if (!m) return '<div class="w">' + esc(x) + '</div>';
      var lead = /^[~<>≤≥$€£\d]/.test(m[1]), big = lead ? m[1] : m[2], small = (lead ? m[2] : m[1]).replace(/^[·\s]+|[·\s]+$/g, '');
      return '<div><b>' + esc(big.trim()) + '</b>' + (small ? '<span>' + esc(small) + '</span>' : '') + '</div>';
    }
    function stats(list) { return list && list.length ? '<div class="dr-stats">' + list.map(stat).join('') + '</div>' : ''; }
    function zoneOf(n) {
      return (S.spec.zones || []).filter(function (z) {
        return n.at && z.label && n.at[0] >= z.cols[0] && n.at[0] <= z.cols[1] && n.at[1] >= z.rows[0] && n.at[1] <= z.rows[1]; })[0];
    }
    function tile(id, cls) {
      var n = S.nodes[id] || { id: id };
      return '<span class="dr-tile k-' + (KIND[n.kind] ? n.kind : 'service') + (cls ? ' ' + cls : '') + '">' + icon(n.icon || 'service') + '</span>';
    }
    function wire(e) {
      return '<svg class="dr-wire" viewBox="0 0 26 8" aria-hidden="true"><path d="M1 4H20" stroke-dasharray="' + (e.mode === 'async' ? '.1 4' : '4 3') +
        '"/><path d="M19 1l4 3-4 3" fill="none"/></svg>';
    }
    /* what the drawing already knows and the old drawer never said: who this box talks to,
       over what, and why. A row lights its line; a press moves the panel to that box. */
    function connections(n, D) {
      var g = { in: [], out: [], both: [] };
      S.spec.edges.forEach(function (e) {
        if (e.from !== n.id && e.to !== n.id) return;
        g[e.both ? 'both' : e.to === n.id ? 'in' : 'out'].push(e);
      });
      if (!g.in.length && !g.out.length && !g.both.length) return;
      var tight = !!depth(scope(n.id)), box = h('section', 'dr-con' + (tight ? ' tight' : ''), null, D.body);
      [['in', 'Comes in'], ['out', 'Goes out'], ['both', 'Both ways']].forEach(function (k) {
        if (!g[k[0]].length) return;
        h('h3', null, k[1] + ' <i>' + g[k[0]].length + '</i>', box);
        var ul = h('ul', 'dr-links', null, box);
        g[k[0]].forEach(function (e) {
          var o = e.from === n.id ? e.to : e.from, on = S.nodes[o] || {}, r = resultOf(e);
          var li = h('li', null, '<button type="button">' + tile(o) + '<span class="t"><b>' + esc(on.label || o) + '</b>' +
            (e.label || e.ms ? '<em>' + wire(e) + esc([e.label, e.ms].filter(Boolean).join(' · ')) + '</em>' : '') +
            (r ? '<em class="r-' + r + '">' + RES[r].glyph + ' ' + esc(RES[r].word) + '</em>' : '') +
            (e.peek && !tight ? '<span class="p">' + esc(e.peek) + '</span>' : '') + '</span></button>', ul);
          var b = $('button', li);
          b.addEventListener('click', function () { hoverOff(); D.hop = true; openDrawer('node', o); });
          b.addEventListener('pointerenter', function () { if (S.view === 'map' && S.eref[e.id]) hoverOn('edge', e.id, S.eref[e.id].set, !tight); });
          b.addEventListener('pointerleave', hoverOff);
          if (depth(scope('edge:' + e.id))) {
            var m = h('button', 'dr-more', 'more', li); m.type = 'button';
            m.addEventListener('click', function () { hoverOff(); D.hop = true; openDrawer('edge', e.id); });
          }
        });
      });
    }
    function details(key, D) {
      var dp = depth(scope(key)); if (!dp) return;
      var s = h('section', 'dr-dep', null, D.body);
      if (!$('h3', dp)) h('h3', null, 'Details', s);
      s.appendChild(dp);
    }
    function nodeDrawer(n, D) {
      var kv = n.ghost ? 'var(--dim2)' : kindVar(n.kind), z = zoneOf(n);
      D.ico.style.setProperty('--k', kv); D.kind.style.setProperty('--k', kv);
      D.ico.className = 'dr-ico illus k-' + (KIND[n.kind] ? n.kind : 'service');
      D.ico.innerHTML = icon(n.icon || 'service');
      D.kind.innerHTML = esc(n.ghost ? 'In the whole system' : typeOf(n)) + (z ? '<span>' + esc(z.label) + '</span>' : '');
      D.title.innerHTML = esc(n.label || n.id) + statusTag(n);
      var sum = h('section', 'dr-sum', '<p class="lead">' + esc(n.peek || '') + '</p>' + stats(n.facts), D.body);
      D.tech.textContent = n.tech || '';
      if (resultOf(n)) add(sum, resBox(resultOf(n)));
      if (n.segment && !n.ghost && ROOT.segments && ROOT.segments[n.segment]) {
        var b = add(sum, '<button class="segbtn" type="button">' + icon('zoom') + '<span>Open the inside of ' + esc(n.label || n.id) +
          '<small>' + esc(ROOT.segments[n.segment].title || '') + '</small></span></button>');
        $('button', b).addEventListener('click', function () { openSegment(n.segment, n.id); });
      }
      var inside = holdsOf(n);
      if (inside.length) add(sum, '<h3>Inside <i>' + inside.length + '</i></h3><ul class="dr-holds">' +
        inside.map(function (x) { return '<li>' + esc(x) + '</li>'; }).join('') + '</ul>');
      connections(n, D);
      details(n.id, D);
      var fl = h('section', 'dr-flow', null, null);
      stepsTouching(function (st) { return (st.path || []).indexOf(n.id) >= 0; }, fl);
      if (fl.childNodes.length) D.body.appendChild(fl);
      D.ft.appendChild(noteBox('node:' + n.id));
    }
    function edgeDrawer(e, D) {
      var kv = e.mode === 'async' ? 'var(--stream)' : 'var(--f1)';
      D.ico.style.setProperty('--k', kv); D.kind.style.setProperty('--k', kv);
      D.ico.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 12h14" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-dasharray="' +
        (e.mode === 'async' ? '.1 4.2' : '4 3') + '"/><path d="M15 7l5 5-5 5" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>';
      D.kind.textContent = (e.mode === 'async' ? 'Message: nobody waits' : 'Call: the sender waits') + (e.both ? ' · both ways' : '');
      D.title.textContent = e.label || 'Connection';
      var sum = h('section', 'dr-sum', '<div class="dr-ends"><button type="button" data-n="' + esc(e.from) + '">' + tile(e.from) + '<b>' + esc((S.nodes[e.from] || {}).label || e.from) + '</b></button>' +
        '<span class="mid">' + (e.both ? '⇄' : '→') + '</span><button type="button" data-n="' + esc(e.to) + '">' + tile(e.to) + '<b>' + esc((S.nodes[e.to] || {}).label || e.to) + '</b></button></div>' +
        '<p class="lead">' + esc(e.peek || '') + '</p>' + stats(e.ms ? [e.ms] : []), D.body);
      $$('[data-n]', sum).forEach(function (b) { b.addEventListener('click', function () { D.hop = true; openDrawer('node', b.getAttribute('data-n')); }); });
      if (resultOf(e)) add(sum, resBox(resultOf(e)));
      var fl = h('section', 'dr-flow', null, null);
      stepsTouching(function (st) { return hops(st).some(function (hp) { return hp.edge === e && hp.walked; }); }, fl);
      if (fl.childNodes.length) D.body.appendChild(fl);
      details('edge:' + e.id, D);
      D.ft.appendChild(noteBox('edge:' + e.id));
    }
    function stepDrawer(si, D) {
      var fl = flow(), st = fl.steps[si];
      if (!st) return;
      var rr = resultOf(st);
      var kv = rr ? 'var(--' + RES[rr].tone + ')' : st.fail ? 'var(--bad)' : 'var(--' + tone(S.flow) + ')';
      D.ico.style.setProperty('--k', kv); D.kind.style.setProperty('--k', kv);
      D.ico.innerHTML = '<b>' + (si + 1) + '</b>';
      D.kind.textContent = 'Step ' + (si + 1) + ' of ' + fl.steps.length + ' · ' + (rr ? RES[rr].step.split(':')[0] : (fl.label || ''));
      D.title.textContent = st.msg || 'Step ' + (si + 1);
      var sum = h('section', 'dr-sum', '<div class="dr-ends">' + (st.path || []).map(function (id) {
        return '<button type="button" data-n="' + esc(id) + '">' + tile(id) + '<b>' + esc((S.nodes[id] || {}).label || id) + '</b></button>'; }).join('<span class="mid">→</span>') + '</div>' +
        '<p class="lead">' + esc(st.say || '') + '</p>', D.body);
      $$('[data-n]', sum).forEach(function (b) { b.addEventListener('click', function () { rest(); D.hop = false; openDrawer('node', b.getAttribute('data-n')); }); });
      if (rr) add(sum, resBox(rr));
      details('step:' + st.id, D);
      var nav = h('div', 'stepnav', '<button class="fv-btn" type="button" data-go="-1"' + (si ? '' : ' disabled') +
        '>‹ Previous</button><button class="fv-btn" type="button" data-go="1"' + (si < fl.steps.length - 1 ? '' : ' disabled') +
        '>Next ›</button>', D.ft);
      $$('[data-go]', nav).forEach(function (b) {
        b.addEventListener('click', function () {
          var to = si + (+b.getAttribute('data-go'));
          if (to >= 0 && to < fl.steps.length) { goStep(to); openDrawer('step', to); }
        });
      });
      D.ft.appendChild(noteBox('step:' + st.id));
    }
    /* the drawing is an input device too: a note per element, keyed by its id */
    function noteBox(key) {
      var full = noteKey(key), wrap = h('div', 'notebox');
      wrap.innerHTML = '<button class="dr-note" type="button"><i>+</i><span>Note for the agent</span></button><div class="nb"><textarea id="fvnote-' + full.replace(/[^\w-]/g, '_') +
        '" placeholder="Wrong, missing or unclear? Say so here."></textarea><div class="row"><span>' + esc(full) +
        '</span><button class="fv-btn" type="button">copy all notes</button></div></div>';
      var ta = $('textarea', wrap);
      ta.value = noteText(notes()[full]);
      wrap.classList.toggle('open', !!ta.value.trim());
      $('.dr-note', wrap).addEventListener('click', function () { if (wrap.classList.toggle('open')) ta.focus(); });
      ta.addEventListener('input', function () {
        if (ta.value.trim()) notes()[full] = { text: ta.value, at: new Date().toISOString() };
        else delete notes()[full];
        save();
      });
      $('.fv-btn', wrap).addEventListener('click', function (ev) {
        var all = {}, ns = notes();
        Object.keys(ns).forEach(function (k) { var t = noteText(ns[k]); if (t.trim()) all[k] = { text: t, at: ns[k].at || null }; });
        var n = Object.keys(all).length;
        copyText('```json\n' + JSON.stringify({ doc: (window.FLOW && window.FLOW.doc) || ID,
          flowviz: (window.FLOW && window.FLOW.version) || '', at: new Date().toISOString(), notes: all }, null, 2) + '\n```',
          ev.currentTarget, n + ' note' + (n === 1 ? '' : 's') + ' copied for the agent');
      });
      return wrap;
    }

    /* ── segments: a box opens into its own drawing ──────────────────────── */
    function zoom(nodeId, dir, swap) {
      var wrap = R.wrap;
      if (still() || S.view !== 'map') { swap(); return; }
      var wr = wrap.getBoundingClientRect();
      if (nodeId && S.nref[nodeId]) {
        var r = S.nref[nodeId].g.getBoundingClientRect();
        wrap.style.transformOrigin = f(r.left + r.width / 2 - wr.left) + 'px ' + f(r.top + r.height / 2 - wr.top) + 'px';
      } else wrap.style.transformOrigin = '50% 50%';
      wrap.classList.add(dir === 'in' ? 'zoom-out' : 'zoom-back');
      setTimeout(function () {
        swap();
        wrap.classList.remove('zoom-out', 'zoom-back');
        wrap.style.transformOrigin = '50% 50%';
        wrap.classList.add(dir === 'in' ? 'zoom-in-start' : 'zoom-from-big');
        void wrap.offsetWidth;
        wrap.classList.remove('zoom-in-start', 'zoom-from-big');
      }, 280);
    }
    function openSegment(segId, fromId) {
      if (!ROOT.segments || !ROOT.segments[segId]) return;
      if (DR && DR.owner === self) closeDrawer();
      hoverOff(); rest();
      if (S.view === 'spec') setView('map');
      zoom(fromId, 'in', function () {
        var sp = ROOT.segments[segId];
        sp.nodes = sp.nodes || []; sp.edges = sp.edges || []; sp.flows = sp.flows || [];
        S.spec = sp; S.seg = segId; S.flow = 0; S.step = -1;
        renderAll();
      });
    }
    function leaveSegment(focusId) {
      if (!S.seg) return;
      var parent = S.spec.parent;
      if (DR && DR.owner === self) closeDrawer();
      hoverOff(); rest();
      zoom(null, 'out', function () {
        S.spec = ROOT; S.seg = null; S.step = -1;
        S.flow = Math.min(Math.max(0, +ui().flow || 0), Math.max(0, ROOT.flows.length - 1));
        renderAll();
        var id = typeof focusId === 'string' ? focusId : parent;
        if (S.nref[id]) {
          var g = S.nref[id].g;
          g.classList.add('sel');
          setTimeout(function () { if (!(DR && DR.owner === self)) g.classList.remove('sel'); }, 1600);
        }
      });
    }

    /* ── the audit: every canvas, measured from the routing itself ───────── */
    function audit(add) {
      /* the root canvas takes its slot's tier; a segment is always a whole canvas of its own */
      var detail = !!fig.closest('body > div.detail'), T = detail ? TIER.detail : fig.closest('.spine, .results') ? TIER.spine : TIER.page;
      var pre = (detail ? 'detail ' : 'drawing ') + ID + ': ';
      var canvases = [{ name: 'root', spec: ROOT, t: T }];
      Object.keys(ROOT.segments || {}).forEach(function (k) { canvases.push({ name: k, spec: ROOT.segments[k], t: TIER.page }); });
      var segMax = 0, zones = 0, flowsOk = true, flowsMax = 0, longest = 0, longOk = true, cross = [], thru = [], shrunk = [], zl = [];
      canvases.forEach(function (c, i) {
        var sp = c.spec, n = (sp.nodes || []).length, fl = (sp.flows || []).length;
        if (i) segMax = Math.max(segMax, n);
        zones = Math.max(zones, (sp.zones || []).length);
        flowsMax = Math.max(flowsMax, fl);
        if (fl > c.t.flows) flowsOk = false;
        (sp.flows || []).forEach(function (x) {
          var k = (x.steps || []).length;
          longest = Math.max(longest, k);
          if (k > c.t.steps) longOk = false;
        });
        var L = layout(sp);
        crossings(L).forEach(function (x) { cross.push(c.name + ': ' + x); });
        throughBoxes(L).forEach(function (x) { thru.push(c.name + ': ' + x); });
        shrunkLabels(sp, fig).forEach(function (x) { shrunk.push(c.name + ': ' + x); });
        zoneLabelHits(L, fig).forEach(function (x) { zl.push(c.name + ': ' + x); });
      });
      var nRoot = ROOT.nodes.length;
      add(pre + 'boxes', nRoot, '≤ ' + T.boxes, nRoot <= T.boxes);
      if (canvases.length > 1) add(pre + 'boxes in the largest segment', segMax, '≤ 12', segMax <= 12);
      add(pre + 'zones', zones, '≤ 4', zones <= 4);
      add(pre + 'flows', flowsMax, '0 – ' + T.flows, flowsOk);
      add(pre + 'longest flow', longest, '≤ ' + T.steps, longOk);
      var w = restWords(ROOT);
      add(pre + 'words on canvas at rest', w, '≤ 60', w <= 60);
      add(pre + 'crossings', cross.length ? cross.length + ' (' + cross.join('; ') + ')' : 0, '0', !cross.length);
      add(pre + 'connections through boxes', thru.length ? thru.length + ' (' + thru.join('; ') + ')' : 0, '0', !thru.length);
      add(pre + 'labels shrunk to fit', shrunk.length ? shrunk.length + ' (' + shrunk.join('; ') + ')' : 0, '0', !shrunk.length);
      add(pre + 'zone labels crossed', zl.length ? zl.length + ' (' + zl.join('; ') + ')' : 0, '0', !zl.length);
      /* "N of M classes changed" at a glance: reported, never a cap */
      var real = ROOT.nodes.filter(function (n) { return !n.ghost; }), byS = {};
      real.forEach(function (n) { var s0 = statusOf(n); if (s0) byS[s0] = (byS[s0] || 0) + 1; });
      var marked = Object.keys(byS).reduce(function (a, k) { return a + byS[k]; }, 0);
      if (marked) {
        add(pre + 'boxes with a status', marked + ' of ' + real.length + ' (' + Object.keys(STATUS).filter(function (k) { return byS[k]; })
          .map(function (k) { return byS[k] + ' ' + k; }).join(' · ') + ')', 'reported', true);
      }
      /* Copy image renders snapshotSvg() as a bare <img>, where no stylesheet reaches:
         anything still pointing at CSS (a var(), a class) or an icon whose symbol was
         not copied draws black or not at all. Checked in both themes.            */
      var pic = [];
      ['light', 'dark'].forEach(function (th) {
        var sv = snapshotSvg(embedCss(), th), doc = new DOMParser().parseFromString(sv, 'image/svg+xml');
        if (doc.getElementsByTagName('parsererror').length) { pic.push(th + ': not valid SVG'); return; }
        var vars = (sv.match(/var\(--[\w-]+/g) || []);
        if (vars.length) pic.push(th + ': ' + vars.length + ' unresolved (' + vars.slice(0, 3).join(', ') + ')');
        var ids = {};
        Array.prototype.forEach.call(doc.querySelectorAll('[id]'), function (x) { ids[x.getAttribute('id')] = 1; });
        var lost = Array.prototype.filter.call(doc.querySelectorAll('use'), function (u) {
          return !ids[(u.getAttribute('href') || '').replace(/^#/, '')];
        }).length;
        if (lost) pic.push(th + ': ' + lost + ' icon' + (lost === 1 ? '' : 's') + ' missing');
      });
      add(pre + 'picture copy: needs page styles', pic.length ? pic.join('; ') : 0, '0', !pic.length);
      gestures(add, pre);
    }
    /* The two gestures, tried for real on the root canvas: every box and connection is
       peeked, and every box is clicked at its middle through elementFromPoint, so a peek
       something cuts off, a box something covers, or a click that opens no drawer fails
       the audit instead of reaching the human. Then the Labels and Timings layers are
       turned on for every flow and every chip is read the same way (chipsCovered).
       Everything is put back as it was. */
    function what(x) { return !x ? 'nothing' : x.tagName.toLowerCase() + (x.classList && x.classList[0] ? '.' + x.classList[0] : ''); }
    function cutBy(node) {
      var r = node.getBoundingClientRect(), vw = document.documentElement.clientWidth, vh = window.innerHeight;
      if (r.left < -0.5 || r.top < -0.5 || r.right > vw + 0.5 || r.bottom > vh + 0.5) return 'the window';
      for (var a = node.parentElement; a && a !== document.body; a = a.parentElement) {
        var cs = window.getComputedStyle(a);
        if (cs.overflowX === 'visible' && cs.overflowY === 'visible') continue;
        var b = a.getBoundingClientRect();
        if (r.left < b.left - 0.5 || r.top < b.top - 0.5 || r.right > b.right + 0.5 || r.bottom > b.bottom + 0.5) return what(a);
      }
      return null;
    }
    function peekCut(type, id, anchor) {
      if (!fillPeek(type, id)) return null;
      var pk = R.peek;
      peekAt = { type: type, id: id, anchor: anchor };
      pk.hidden = false; pk.classList.add('on');
      placePeek();
      var why = pk.classList.contains('on') ? cutBy(pk) : 'its box being off screen';
      pk.hidden = true; pk.classList.remove('on', 'below'); peekAt = null;
      return why;
    }
    /* what a point on the canvas belongs to, in the words of the drawing */
    function part(x) {
      var g = x && x.closest && x.closest('.chiplbl, .stepno, .rmark, .node, .ztag, .edgeset, .zone');
      if (!g) return what(x);
      if (g.classList.contains('chiplbl')) return 'the chip of ' + g.getAttribute('data-edge');
      if (g.classList.contains('stepno')) return 'step ' + (+g.getAttribute('data-si') + 1);
      if (g.classList.contains('rmark')) return 'a result mark';
      if (g.classList.contains('node')) return 'box ' + g.getAttribute('data-node');
      if (g.classList.contains('ztag')) return 'a zone tag';
      if (g.classList.contains('edgeset')) return 'the line of ' + g.getAttribute('data-edge');
      return 'a zone';
    }
    /* Every chip, in every flow, with Labels, with Timings and with both on: a chip that
       anything is drawn over, that lands on a box, a step, a mark, a zone's tag or another
       chip, or that the canvas cuts, is a label the human turned on and cannot read. */
    function chipsCovered() {
      var u = ui(), l0 = u.labels, t0 = u.times, f0 = S.flow, out = {}, flows = Math.max(1, S.spec.flows.length);
      var solid = '.node .shape, .node .seg, .node .nres, .node .nstat, .stepno, .rmark, .ztag, .chiplbl:not([visibility]) rect';
      hoverOff();
      [[true, false], [false, true], [true, true]].forEach(function (lt) {
        u.labels = lt[0]; u.times = lt[1]; applyLayers();
        for (var fi = 0; fi < flows; fi++) {
          if (S.spec.flows.length) { S.flow = fi; applyFlow(); }
          Object.keys(S.eref).forEach(function (id) {
            var c = S.eref[id].chip, why = null;
            if (c.g.hasAttribute('visibility')) return;
            c.g.scrollIntoView({ block: 'center', inline: 'center' });
            var r = c.rect.getBoundingClientRect(), m = R.map.getBoundingClientRect();
            if (r.left < m.left - 0.5 || r.right > m.right + 0.5 || r.top < m.top - 0.5 || r.bottom > m.bottom + 0.5) why = 'cut by the canvas';
            c.g.style.pointerEvents = 'all';
            for (var a = 0.1; !why && a < 0.95; a += 0.2) {
              for (var b = 0.25; !why && b < 0.8; b += 0.25) {
                var hit = document.elementFromPoint(r.left + r.width * a, r.top + r.height * b);
                if (!hit || !c.g.contains(hit)) why = 'under ' + part(hit);
              }
            }
            c.g.style.pointerEvents = '';
            $$(solid, R.map).forEach(function (o) {
              if (why || c.g.contains(o)) return;
              var q = o.getBoundingClientRect();
              if (Math.min(r.right, q.right) - Math.max(r.left, q.left) > 1 && Math.min(r.bottom, q.bottom) - Math.max(r.top, q.top) > 1) why = 'on ' + part(o);
            });
            if (why) (out[id] = out[id] || {})[why] = 1;
          });
        }
      });
      u.labels = l0; u.times = t0; S.flow = f0; applyFlow(); applyLayers();
      return Object.keys(out).map(function (id) { return id + ' ' + Object.keys(out[id]).join(', '); });
    }
    function gestures(add, pre) {
      var D = drawer(), pk = R.peek, sc = $('.fv-scroll', R.viewMap), cut = [], dead = [], stay = [], under = [], lost = [], tried = 0, shut = [], hid = [];
      var v0 = S.view, k0 = R.key.hidden, a0 = active, x0 = window.scrollX, y0 = window.scrollY, sl0 = sc ? sc.scrollLeft : 0;
      for (var p = fig.parentElement; p; p = p.parentElement) {     // a drawing in a closed row is opened to be tried
        if (p.tagName === 'DETAILS' && !p.open) { p.open = true; shut.push(p); }
      }
      if (v0 !== 'map') setView('map', true);
      R.key.hidden = true;                                          // at rest: the Key is a layer the human turns on
      S.trying = true;
      pk.style.transition = D.el.style.transition = 'none';         // measured where they land, not mid-slide
      var shown = !!R.map.getBoundingClientRect().width;
      if (shown) {
        Object.keys(S.nref).forEach(function (id) {
          var g = S.nref[id].g, b = S.nref[id].b;
          g.scrollIntoView({ block: 'center', inline: 'center' });
          var why = peekCut('node', id, g);
          if (why) cut.push(id + ' by ' + why);
          if (S.nodes[id].ghost) return;
          var s = svgToScreen(R.map, b.cx, b.cy), hit = document.elementFromPoint(s.x, s.y);
          if (!hit || !g.contains(hit) || hit.closest('.seg')) { dead.push(id + ' (under ' + what(hit) + ')'); return; }
          hit.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, view: window, clientX: s.x, clientY: s.y }));
          var dr = D.el.getBoundingClientRect(), top = document.elementFromPoint(dr.left + dr.width / 2, dr.top + Math.min(dr.height / 2, 80));
          if (!shows('node', id)) dead.push(id + ' (no drawer)');
          else if (!top || !D.el.contains(top)) dead.push(id + ' (drawer under ' + what(top) + ')');
          else {
            // the same box again closes it; a box the drawer now covers is closed by the canvas or Esc instead
            s = svgToScreen(R.map, b.cx, b.cy);                    // where the box is now: the page made room
            var again = document.elementFromPoint(s.x, s.y);
            if (!again || D.el.contains(again)) under.push(id + ' (panel at the ' + (D.el.getAttribute('data-side') === 'right' ? 'side' : 'foot') + ')');
            if (window.FLOW && !D.side && D.el.getAttribute('data-side') === 'right') {      // and where a narrower window puts it
              ['#flowPill', '.filep', '.todo-quick'].forEach(function (q) {     // the page's own floating controls moved in too
                var c = $(q), was = c && c.hidden; if (!c || lost.indexOf(q) >= 0) return;
                c.hidden = false; if (c.getBoundingClientRect().right > dr.left + 1) lost.push(q); c.hidden = was;
              });
              D.side = 'bottom'; dock();
              var s1 = svgToScreen(R.map, b.cx, b.cy), low = document.elementFromPoint(s1.x, s1.y);
              if (!low || D.el.contains(low)) under.push(id + ' (panel at the foot)');
              D.side = null; dock();
              s = svgToScreen(R.map, b.cx, b.cy); again = document.elementFromPoint(s.x, s.y);
            }
            if (again && g.contains(again) && !again.closest('.seg')) {
              tried++;
              again.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, view: window, clientX: s.x, clientY: s.y }));
              if (D.owner || D.el.classList.contains('on')) stay.push(id);
            }
          }
          closeDrawer();
        });
        Object.keys(S.eref).forEach(function (id) {
          S.eref[id].set.scrollIntoView({ block: 'center', inline: 'center' });
          var why = peekCut('edge', id);
          if (why) cut.push(id + ' by ' + why);
        });
        hid = chipsCovered();
      }
      void D.el.offsetWidth;                                        // the closes land before the slides come back
      pk.style.transition = D.el.style.transition = ''; S.trying = false;
      R.key.hidden = k0;
      if (v0 !== 'map') setView(v0, true);
      shut.forEach(function (d) { d.open = false; });
      if (sc) sc.scrollLeft = sl0;
      window.scrollTo(x0, y0);
      active = a0;
      add(pre + 'peeks cut off', !shown ? 'not on screen' : cut.length ? cut.length + ' (' + cut.join('; ') + ')' : 0, '0', !cut.length);
      add(pre + 'clicks that open no drawer', !shown ? 'not on screen' : dead.length ? dead.length + ' (' + dead.join('; ') + ')' : 0, '0', !dead.length);
      add(pre + 'boxes covered by their own click', !shown ? 'not on screen' : under.length ? under.length + ' (' + under.join('; ') + ')' : 0, '0', !under.length);
      add(pre + 'page controls covered by the panel', !shown ? 'not on screen' : lost.length ? lost.length + ' (' + lost.join('; ') + ')' : 0, '0', !lost.length);
      add(pre + 'second clicks that keep it open', !shown ? 'not on screen' : stay.length ? stay.length + ' (' + stay.join('; ') + ')'
        : tried ? 0 : 'none tried', '0', !stay.length);
      add(pre + 'labels covered or covering', !shown ? 'not on screen' : hid.length ? hid.length + ' (' + hid.join('; ') + ')' : 0, '0', !hid.length);
    }

    /* ── Copy HTML: this drawing as one paste-able, self-contained snippet ── */
    function depthHtml(key) {
      if (!DEPTH) return '';
      var s0 = null;
      $$('section[data-for]', DEPTH).some(function (x) { if (x.getAttribute('data-for') === key) { s0 = x; return true; } return false; });
      if (!s0) return '';
      var c = s0.cloneNode(true);
      $$('button', c).forEach(function (b) { b.remove(); });   // a still page has nothing to press
      return c.innerHTML;
    }
    function resWords(x) { var r = resultOf(x); return r ? ' · ' + RES[r].glyph + ' ' + esc(RES[r].word) : ''; }
    function detailsHtml() {
      var sp = ROOT, nodes = {}, out = ['<div class="fvx-details">'];
      (sp.nodes || []).forEach(function (n) { nodes[n.id] = n; });
      out.push('<p class="fvx-cap"><strong>' + esc(sp.title || sp.name || ID) + '</strong>' + (sp.lede ? ' ' + esc(sp.lede) : '') + '</p>');
      (sp.nodes || []).forEach(function (n) {
        if (n.ghost) return;
        out.push('<details><summary><strong>' + esc(n.label || n.id) + '</strong> · ' + esc(typeOf(n)) +
          (n.tech ? ' · ' + esc(n.tech) : '') + (statusOf(n) ? ' · ' + STATUS[statusOf(n)].tag.toLowerCase() : '') + resWords(n) + '</summary>');
        if (n.peek) out.push('<p>' + esc(n.peek) + '</p>');
        if (n.facts && n.facts.length) out.push('<ul>' + n.facts.map(function (x) { return '<li>' + esc(x) + '</li>'; }).join('') + '</ul>');
        if (holdsOf(n).length) out.push('<p>Inside: ' + holdsOf(n).map(esc).join(', ') + '.</p>');
        out.push(depthHtml(n.id));
        if (n.segment && sp.segments && sp.segments[n.segment]) {
          out.push('<p><em>Inside: ' + esc(sp.segments[n.segment].title || n.segment) + '.</em> The live drawing opens it.</p>');
        }
        out.push('</details>');
      });
      (sp.edges || []).forEach(function (e) {
        var d = depthHtml('edge:' + e.id);
        if (!e.peek && !d) return;
        out.push('<details><summary><strong>' + esc((nodes[e.from] || {}).label || e.from) + (e.both ? ' ⇄ ' : ' → ') +
          esc((nodes[e.to] || {}).label || e.to) + '</strong>' + (e.label ? ' · ' + esc(e.label) : '') + (e.ms ? ' · ' + esc(e.ms) : '') +
          resWords(e) + '</summary>' + (e.peek ? '<p>' + esc(e.peek) + '</p>' : '') + d + '</details>');
      });
      (sp.flows || []).forEach(function (fl) {
        var o = flowOutcome(fl);
        out.push('<details><summary><strong>' + esc(fl.label || 'Flow') + '</strong> · ' + (fl.steps || []).length + ' steps' +
          (o ? ' · ' + RES[o].glyph + ' ' + esc(o === 'pass' ? 'every step passed' : o === 'fail' ? 'a step failed' : 'a command was rejected') : '') +
          '</summary>' + (fl.summary ? '<p>' + esc(fl.summary) + '</p>' : '') + '<ol>' + (fl.steps || []).map(function (st) {
            var r = resultOf(st);
            return '<li>' + (r ? '<strong>' + RES[r].glyph + ' ' + esc(RES[r].step) + '</strong> — ' : '') + esc(st.say || '') + '</li>';
          }).join('') + '</ol></details>');
      });
      out.push('</div>');
      return out.join('\n');
    }
    /* The still picture: the root canvas rendered at rest in a hidden light-themed
       copy, every look baked in as SVG attributes — sanitisers keep attributes far
       more often than style="" — and the icons it uses copied into its own defs. */
    var PAINTS = ['i1', 'i2', 'i3', 'iw', 'ion', 'igold', 'ired', 'imetal', 'imetal2', 'iline'];
    var ATTRS = {
      shape: [['fill', 'fill'], ['stroke', 'stroke'], ['strokeWidth', 'stroke-width'], ['strokeDasharray', 'stroke-dasharray'],
              ['strokeLinecap', 'stroke-linecap'], ['strokeLinejoin', 'stroke-linejoin']],
      text: [['fill', 'fill'], ['fontFamily', 'font-family'], ['fontSize', 'font-size'], ['fontWeight', 'font-weight'],
             ['letterSpacing', 'letter-spacing'], ['textAnchor', 'text-anchor'], ['dominantBaseline', 'dominant-baseline']],
      use: [['color', 'color']]
    };
    function snapshotSvg(css, theme) {
      var host = h('div', 'fvx', null, document.body);
      host.setAttribute('data-theme', theme === 'dark' ? 'dark' : 'light'); host.setAttribute('data-fvx-snap', ''); host.setAttribute('aria-hidden', 'true');
      host.style.cssText = 'position:absolute;left:-20000px;top:0;width:1400px;visibility:hidden;pointer-events:none';
      var st = document.createElement('style'); st.textContent = css; host.appendChild(st);
      var tf = h('figure', 'fv-drawing', null, host);
      tf.setAttribute('data-fv-snap', '');
      var sc = document.createElement('script'); sc.type = 'application/json'; sc.textContent = JSON.stringify(ROOT); tf.appendChild(sc);
      Drawing(tf);
      var svg = $('svg.fv-map', tf), bg = window.getComputedStyle($('.fv-stage', tf)).backgroundColor;
      $$('.hit, .fx, .chiplbl, .seg, .tech', svg).forEach(function (x) { x.remove(); });
      var els = $$('*', svg), looks = els.map(function (x) {
        var cs = window.getComputedStyle(x), tag = x.tagName.toLowerCase(), set = [];
        var list = tag === 'text' ? ATTRS.text : tag === 'use' ? ATTRS.use : /^(rect|circle|path|line|ellipse|polygon|polyline)$/.test(tag) ? ATTRS.shape : [];
        list.forEach(function (p) {
          var v = cs[p[0]];
          if (!v || v === 'normal' || (p[1] === 'stroke-dasharray' && v === 'none') || (p[1] === 'dominant-baseline' && v === 'auto')) return;
          if (/^stroke-/.test(p[1]) && cs.stroke === 'none') return;
          set.push([p[1], v]);
        });
        if (cs.opacity !== '1') set.push(['opacity', cs.opacity]);
        /* an icon's fills are paints its box sets: carry the resolved values into the picture */
        var paint = tag === 'use' ? PAINTS.map(function (v) { return cs.getPropertyValue('--' + v).trim(); }) : null;
        return { set: set, filter: cs.filter && cs.filter !== 'none' ? cs.filter : '', paint: paint };
      });
      var used = {};
      els.forEach(function (x, i) {
        Array.prototype.slice.call(x.attributes).forEach(function (a) {
          if (a.name === 'class' || a.name === 'style' || a.name === 'tabindex' || a.name === 'role' ||
              /^(data-|aria-)/.test(a.name)) x.removeAttribute(a.name);
        });
        looks[i].set.forEach(function (p) { x.setAttribute(p[0], p[1]); });
        if (looks[i].filter) x.setAttribute('style', 'filter:' + looks[i].filter);
        if (x.tagName.toLowerCase() === 'use') {
          var ref = (x.getAttribute('href') || '').replace(/^#/, ''), key = ref + '|' + (looks[i].paint || []).join(',');
          if (ref) {
            if (!used[key]) used[key] = { ref: ref, paint: looks[i].paint, id: 'fvxs-' + ID + '-' + ref + '-' + Object.keys(used).length };
            x.setAttribute('href', '#' + used[key].id);
          }
        }
      });
      var vb = (svg.getAttribute('viewBox') || '0 0 1000 600').split(/\s+/);
      var defs = '<defs>' + Object.keys(used).map(function (key) {
        var u = used[key], sy = document.getElementById(u.ref);
        if (!sy) return '';
        var c = sy.cloneNode(true); c.setAttribute('id', u.id);
        return c.outerHTML.replace(/var\(--([a-z0-9]+)\)/g, function (m, v) {
          var k = PAINTS.indexOf(v);
          return k >= 0 && u.paint && u.paint[k] ? u.paint[k] : m;
        });
      }).join('') + '</defs>';
      var inner = svg.innerHTML;
      host.remove();
      return '<svg xmlns="http://www.w3.org/2000/svg" viewBox="' + vb.join(' ') + '" width="' + vb[2] + '" height="' + vb[3] +
        '" role="img" aria-label="' + esc((ROOT.title || ROOT.name || ID) + '. ' + ROOT.nodes.length + ' boxes, ' +
        ROOT.edges.length + ' connections.') + '" style="display:block;max-width:100%;height:auto">' + defs +
        '<rect x="0" y="0" width="' + vb[2] + '" height="' + vb[3] + '" rx="18" fill="' + bg + '"/>' + inner + '</svg>';
    }
    /* ── Copy image: the same still picture, as a PNG on the clipboard ──────
       snapshotSvg() already bakes every look into attributes and copies the icons
       it uses into its own defs, with their paints resolved, so the SVG renders
       alone as an <img>: drawn onto a canvas at 2× (capped at 8192 px a side) and
       put on the clipboard as image/png. The picture is the root canvas at rest,
       in the theme the page shows. ClipboardItem gets a promise, so Safari still
       sees the click as the gesture. Where the clipboard refuses, or on
       Shift-click, the PNG downloads as <id>.png instead.                     */
    function pageTheme() { return document.documentElement.getAttribute('data-theme') === 'dark' ? 'dark' : 'light'; }
    function stillPng() {
      var svg = snapshotSvg(embedCss(), pageTheme());
      var m = /viewBox="0 0 ([\d.]+) ([\d.]+)"/.exec(svg) || [0, 1000, 600];
      var w = +m[1], hh = +m[2], k = Math.min(2, 8192 / Math.max(w, hh));
      return new Promise(function (res, rej) {
        var img = new Image();
        img.onload = function () {
          var c = document.createElement('canvas');
          c.width = Math.round(w * k); c.height = Math.round(hh * k);
          c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
          c.toBlob(function (b) { if (b) res({ blob: b, w: c.width, h: c.height }); else rej(new Error('no PNG')); }, 'image/png');
        };
        img.onerror = function () { rej(new Error('the picture did not render')); };
        img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
      });
    }
    function savePng(r) {
      var a = document.createElement('a');
      a.href = URL.createObjectURL(r.blob); a.download = ID + '.png';
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(function () { URL.revokeObjectURL(a.href); }, 4000);
    }
    function copyImage(btn, save) {
      var p = stillPng(), size = function (r) { return r.w + '×' + r.h + ' PNG'; };
      function fail() { toast('The picture did not render — Copy HTML still has it'); }
      function saveIt(why) {
        p.then(function (r) { savePng(r); toast((why ? why + ', so ' : '') + 'saved ' + ID + '.png (' + size(r) + ')'); }, fail);
      }
      if (save || !(window.ClipboardItem && navigator.clipboard && navigator.clipboard.write)) {
        saveIt(save ? '' : 'No image clipboard here'); return;
      }
      var item;
      try { item = new ClipboardItem({ 'image/png': p.then(function (r) { return r.blob; }) }); }
      catch (e) { saveIt('The clipboard refused the picture'); return; }
      navigator.clipboard.write([item]).then(function () {
        p.then(function (r) {
          toast('Copied a ' + size(r) + ' of this drawing — paste it anywhere');
          if (FV && FV.flash) FV.flash(btn, 'copied');
        });
      }, function () { saveIt('The clipboard refused the picture'); });
    }
    function embedHtml() {
      var css = embedCss(), ver = (window.FLOW && window.FLOW.version) || '', T = 'script';
      var depth = DEPTH ? DEPTH.outerHTML : '<div class="fv-depth" hidden></div>';
      var parts = [
        '<!-- FLOW_VIZ drawing "' + String(ID).replace(/-{2,}/g, '-') + '" · v' + ver +
          ' · interactive where scripts are allowed; the picture and details show where they are not -->',
        '<div class="fvx" data-fvx="' + esc(ID) + '">',
        '<style>' + css + '</style>',
        spriteHtml(),
        '<div class="fvx-static">', snapshotSvg(css), detailsHtml(), '</div>',
        '<figure class="fv-drawing" data-embed>',
        '<' + T + ' type="application/json">' + JSON.stringify(ROOT).replace(/<\//g, '<\\/') + '</' + T + '>',
        depth,
        '</figure>',
        '<' + T + '>' + SRC + '</' + T + '>',
        '</div>'];
      /* no blank lines anywhere: a markdown wiki ends an HTML block at the first one */
      return parts.join('\n').split(/\r?\n/).filter(function (l) { return l.trim() !== ''; }).join('\n');
    }

    /* ── the instance API: what the page-level code may call ─────────────── */
    self.embedded = EMBED;
    self.embedHtml = embedHtml;
    self.id = ID;
    self.select = select;
    self.fig = fig;
    self.open = openDrawer;
    self.mark = function () {
      var w = DR && DR.what; if (!w) return null;
      return w.type === 'node' ? (S.nref[w.id] || {}).g : w.type === 'edge' ? (S.eref[w.id] || {}).hit : null;
    };
    self.view = function () { return S.view; };
    /* the chat's side: an element by its key, in the words the human sees */
    self.playing = function () { return !!S.playing; };
    self.about = function (w) {
      var n = w.type === 'node' ? S.nodes[w.id] : null, e = w.type === 'edge' ? S.edges[w.id] : null;
      var t = !n && !e ? flow().steps[w.id] : null, nm = function (id) { return (S.nodes[id] || {}).label || id; };
      return { key: noteKey(w.type + ':' + (t ? t.id || w.id : w.id)),
               label: n ? n.label || n.id : e ? nm(e.from) + ' → ' + nm(e.to) : 'step ' + (w.id + 1) + (t && t.msg ? ', ' + t.msg : '') };
    };
    function find(key) {
      var m = /^(.*\/)?(node|edge|step):(.+)$/.exec(key || '');
      if (!m || (m[1] || '').indexOf(ID + '/') !== 0) return null;
      var seg = m[1].slice(ID.length + 1).replace(/\/$/, '') || null, id = m[3];
      if (seg && !(ROOT.segments || {})[seg]) return null;
      var sp = seg ? ROOT.segments[seg] : ROOT, fl = null;
      if (m[2] === 'step') {
        (sp.flows || []).some(function (x, i) { return (x.steps || []).some(function (y, j) { if (y.id === id) { fl = [i, j]; return true; } return false; }); });
        return fl && { type: 'step', seg: seg, flow: fl[0], id: fl[1] };
      }
      return ((m[2] === 'node' ? sp.nodes : sp.edges) || []).some(function (x) { return x.id === id; }) ? { type: m[2], seg: seg, id: id } : null;
    }
    function enter(seg) {                             // at once: no zoom, nobody clicked
      if ((S.seg || null) === seg) return;
      if (DR && DR.owner === self) closeDrawer();
      rest(); S.spec = seg ? ROOT.segments[seg] : ROOT; S.seg = seg; S.step = -1;
      ['nodes', 'edges', 'flows'].forEach(function (k) { S.spec[k] = S.spec[k] || []; });
      S.flow = seg ? 0 : Math.min(Math.max(0, +ui().flow || 0), Math.max(0, ROOT.flows.length - 1));
      renderAll();
    }
    /* how: 'open' goes there and opens it; 'glow' only marks it, where it is on the canvas now */
    self.show = function (key, how) {
      var w = find(key);
      if (!w) return false;
      if (how === 'glow') {
        if ((S.seg || null) !== w.seg) return true;
        var g = w.type === 'node' ? (S.nref[w.id] || {}).g : w.type === 'edge' ? (S.eref[w.id] || {}).set : null;
        if (g) { g.classList.add('upd'); setTimeout(function () { g.classList.remove('upd'); }, 6000); }
        return true;
      }
      for (var p = fig.parentElement; p; p = p.parentElement) if (p.tagName === 'DETAILS') p.open = true;
      if (S.view !== 'map') setView('map', true);
      enter(w.seg);
      if (w.type === 'step') { if (S.flow !== w.flow) setFlow(w.flow); fig.scrollIntoView({ block: 'nearest' }); goStep(w.id); return true; }
      if (DR && DR.owner && !(DR.owner === self && DR.what && DR.what.id === w.id)) closeDrawer();
      var at = w.type === 'node' ? (S.nref[w.id] || {}).g : (S.eref[w.id] || {}).set;
      if (at) at.scrollIntoView({ block: 'center', inline: 'center' });
      openDrawer(w.type, w.id);
      return true;
    };
    self.keep = function () { return { id: ID, seg: S.seg || null, step: S.step, flow: S.flow }; };
    self.back = function (k) {
      if (k.seg && (ROOT.segments || {})[k.seg]) enter(k.seg);
      if (k.step >= 0 && k.flow < S.spec.flows.length && k.step < S.spec.flows[k.flow].steps.length) {
        if (S.flow !== k.flow) setFlow(k.flow);
        goStep(k.step);
      }
    };
    self.hasFlows = hasFlows;
    self.stepBy = stepBy;
    self.play = play;
    self.escape = function () {
      if (S.step >= 0 || S.playing) rest();
      else if (S.seg) leaveSegment();
    };
    self.motionChanged = function () { if (still() && S.playing) { /* packets now jump; the walk goes on */ } setPlay(); };
    self.audit = audit;
    self.refreshNotes = function () {
      if (!(DR && DR.owner === self)) return;
      $$('.notebox textarea', DR.body).forEach(function (ta) {
        if (document.activeElement === ta) return;
        var k = ta.id.replace(/^fvnote-/, '');
        Object.keys(notes()).forEach(function (full) {
          if (full.replace(/[^\w-]/g, '_') === k) ta.value = noteText(notes()[full]);
        });
      });
    };

    build();
    renderAll();
    setView(S.view, true);
    fig._fvd = self;
    if (EMBED) {
      var wrap = fig.closest('.fvx');
      if (wrap) Array.prototype.forEach.call(wrap.children, function (c) {
        if (c.classList && c.classList.contains('fvx-static')) c.style.display = 'none';   // scripts ran: the live drawing takes over
      });
    }
    return self;
  }

  /* ═════════════════════════ mount ═══════════════════════════════════════ */
  var hooked = { load: false, hydrate: false, audit: false };
  function mount() {
    if (!FV && window.FLOWVIZ) FV = window.FLOWVIZ;
    $$('figure.fv-drawing').forEach(function (fig) {
      if (fig._fvd || fig.hasAttribute('data-fv-snap')) return;
      var d = Drawing(fig);
      if (d) INST.push(d);
    });
    applyStill(); paintEmbedTheme();
    if (!INST.length) return;
    if (!motionIntoPill() && !hooked.load) {
      hooked.load = true;
      window.addEventListener('load', function () {
        if (motionIntoPill() || $('.fv-motion')) return;
        /* no pill on this page: the switch goes into the first drawing's own chrome */
        var host = $('.fv-drawing .fv-tools') || $('.fv-drawing .fv-layers');
        if (!host) return;
        var b = h('button', host.classList.contains('fv-tools') ? 'fv-tbtn fv-motion' : 'fv-motion', null, host);
        b.type = 'button'; paintMotion(b); b.addEventListener('click', toggleMotion);
      });
    }
    if (FV && FV.onHydrate && !hooked.hydrate) {
      hooked.hydrate = true;
      FV.onHydrate(function () {
        applyStill();
        $$('.fv-motion').forEach(paintMotion);
        INST.forEach(function (d) { d.refreshNotes(); });
      });
    }
    if (FV && Array.isArray(FV.auditHooks) && !hooked.audit) {
      hooked.audit = true;
      FV.auditHooks.push(function (add) { INST.forEach(function (d) { d.audit(add); }); });
    }
  }
  window.__fvDraw = { mount: mount, embedHtml: function (i) { var d = INST[i || 0]; return d ? d.embedHtml() : ''; } };
  applyStill();
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', mount);
  else mount();
})();
