#!/usr/bin/env node
/* FLOW_VIZ · the chat with the listening agent, and the page that updates itself (3.12.0).

   Nothing is stubbed but the browser's speech engine: each case copies a real page into a scratch
   folder, serves it with `flowviz serve`, listens with `flowviz wait`, answers with `--say` and
   `flowviz say`, and drives it in headless Chrome. The cases share nothing, so they run together:
     door     another site, a borrowed name, a form post and a missing picture are all refused;
     talk     a message wakes `flowviz wait` with the words alone, and the answer comes back; what the
              page says about the agent is true at every step; what was sent with nobody there is kept;
     context  the open box and the selected words go with the message; a pasted picture reaches disk;
     live     a rebuild shows by itself, in place, with what changed named; never under someone who is
              typing; the draft survives; nothing in an answer runs as markup;
     down     the server gone, back, and one from before the chat;
     voice    no microphone where the browser cannot listen on the device; the download is asked for;
              the server engine is never used; typing takes over; a late correction never comes back;
     wide     the chat, a box's panel and the pill side by side at 1760 px, one at a time at 900.
   --voice  adds a real one: a sentence spoken by `say`, heard by Chrome's own on-device engine
            (the first run fetches its speech pack).

   Needs node and puppeteer (looked up where a global mermaid-cli keeps it), and Google Chrome.
   Usage: node test/live-chat.cjs [--voice] [--only NAME] [--keep]      exit 1 when a check fails */
'use strict';
const fs = require('fs'), path = require('path'), os = require('os'), http = require('http'), net = require('net');
const { spawn, execFileSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..'), BIN = path.join(ROOT, 'bin', 'flowviz');
const ONLY = process.argv.includes('--only') ? process.argv[process.argv.indexOf('--only') + 1] : null;
const TOP = fs.mkdtempSync(path.join(os.tmpdir(), 'fvchat-'));
const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAoAAAAKCAYAAACNMs+9AAAAFUlEQVR42mNk+M9Qz0AEYBxVSF+FAAhKDveksOjmAAAAAElFTkSuQmCC';

function puppeteer() {
  for (const t of ['puppeteer', '/opt/homebrew/lib/node_modules/@mermaid-js/mermaid-cli/node_modules/puppeteer',
                   '/usr/local/lib/node_modules/@mermaid-js/mermaid-cli/node_modules/puppeteer']) { try { return require(t); } catch (e) {} }
  console.error('puppeteer not found: npm i -g @mermaid-js/mermaid-cli, or npm i puppeteer');
  process.exit(2);
}
const sleep = ms => new Promise(r => setTimeout(r, ms));
const until = async (fn, ms = 8000) => { const t = Date.now(); for (;;) { const v = await fn(); if (v || Date.now() - t > ms) return v; await sleep(60); } };
const freePort = () => new Promise(r => { const s = net.createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)); }); });

let failed = 0;
const procs = new Set(), WORLDS = {};
function run(args, input) {                       // a flowviz command, to its end
  const p = spawn(BIN, args, { stdio: ['pipe', 'pipe', 'pipe'] }); procs.add(p);
  let out = '';
  p.stdout.on('data', d => out += d); p.stderr.on('data', d => out += d);
  if (input !== undefined) p.stdin.end(input); else p.stdin.end();
  const done = new Promise(r => p.on('close', code => { procs.delete(p); r({ code, out }); }));
  return { p, done, out: () => out };
}

/* one case: its own folder, server, listener and tab */
async function world(browser, name, src) {
  const dir = path.join(TOP, name), lines = [];
  fs.mkdirSync(dir);
  const base = path.basename(src).replace('.src.html', ''), S = path.join(dir, base + '.src.html'), H = path.join(dir, base + '.html');
  fs.copyFileSync(path.join(ROOT, src), S);
  await run(['build', S]).done;
  const doc = /flowviz-doc" content="([^"]+)"/.exec(fs.readFileSync(S, 'utf8'))[1];
  const w = { dir, S, H, doc, port: await freePort(), errors: [] };
  WORLDS[name] = lines;                            // a case that stops half-way still says what it had found
  w.check = (what, ok, detail) => {
    if (!ok) failed++;
    lines.push((ok ? 'ok    ' : 'FAIL  ') + what + (ok || detail === undefined ? '' : '  — ' + (typeof detail === 'string' ? detail : JSON.stringify(detail))));
  };
  w.serve = async () => {
    w.srv = spawn(BIN, ['serve', dir, '--port', String(w.port)], { stdio: ['ignore', 'pipe', 'pipe'] }); procs.add(w.srv);
    w.srvOut = ''; w.srv.stdout.on('data', d => w.srvOut += d); w.srv.stderr.on('data', d => w.srvOut += d);
    await until(() => /http:\/\//.test(w.srvOut));
  };
  w.wait = async (...more) => { const r = run(['wait', H, ...more]); await until(() => /listening to/.test(r.out()) || r.p.exitCode !== null); return r; };
  w.log = () => { try { return fs.readFileSync(path.join(dir, doc + '.chat.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l)); } catch (e) { return []; } };
  w.edit = async (a, b) => {                       // the agent's edit: the source, then a build
    const s = fs.readFileSync(S, 'utf8');
    if (!s.includes(a)) throw new Error('the fixture no longer says: ' + a);
    fs.writeFileSync(S, s.replace(a, b)); return run(['build', S]).done;
  };
  w.tab = async (o = {}) => {
    const ctx = await browser.createBrowserContext(), g = await ctx.newPage();
    await g.setViewport({ width: o.w || 1440, height: o.h || 900 });
    g.on('pageerror', e => w.errors.push(String(e.message || e)));
    if (o.before) await g.evaluateOnNewDocument(o.before);
    await g.goto('http://127.0.0.1:' + w.port + '/' + base + '.html', { waitUntil: 'load' });
    g.head = () => g.$eval('#flowChatPanel .fvc-hd p', e => e.innerText).catch(() => '');
    g.text = s => g.$eval(s, e => e.innerText).catch(() => '');
    g.chat = async () => { await g.waitForSelector('#flowChat', { timeout: 6000 }); await g.click('#flowChat'); await g.waitForSelector('#flowChatPanel:not([hidden])'); };
    g.said = async t => { await g.focus('#flowChatPanel textarea'); await g.keyboard.type(t); await g.keyboard.press('Enter'); };
    g.shown = re => until(async () => re.test(await g.text('.fvc-log')));
    return g;
  };
  w.end = () => { w.check('no page errors', !w.errors.length, w.errors.slice(0, 3)); if (w.srv) w.srv.kill(); console.log('\n' + name + '\n' + lines.join('\n')); };
  await w.serve();
  return w;
}

const REPORT = 'examples/deploy/DEPLOY.src.html', DRAWING = 'examples/checkout/checkout.src.html';
const CASES = {
  async door(browser) {
    const w = await world(browser, 'door', REPORT);
    const ask = (method, url, headers, body) => new Promise((ok, no) => {
      const q = http.request({ host: '127.0.0.1', port: w.port, method, path: url, headers }, r => { let b = ''; r.on('data', d => b += d); r.on('end', () => ok({ code: r.statusCode, body: b })); });
      q.on('error', no); if (body) q.write(body); q.end();
    });
    const own = 'http://127.0.0.1:' + w.port, J = { 'Content-Type': 'application/json' }, msg = JSON.stringify({ text: 'run this' });
    const chat = '/_flow/chat/' + w.doc, state = JSON.stringify({ doc: w.doc });
    let r = await ask('POST', chat, { ...J, Origin: 'https://evil.example', 'Content-Length': msg.length }, msg);
    w.check('another site cannot write in the chat', r.code === 403, r);
    r = await ask('POST', '/_flow/send/' + w.doc, { 'Content-Type': 'text/plain', Origin: 'https://evil.example', 'Content-Length': state.length }, state);
    w.check('… nor press send to agent', r.code === 403, r);
    r = await ask('PUT', '/_flow/state/' + w.doc, { ...J, Origin: 'null', 'Content-Length': state.length }, state);
    w.check('… nor a sandboxed frame write the state', r.code === 403, r);
    r = await ask('POST', chat, { ...J, Host: 'evil.example:' + w.port, Origin: 'http://evil.example:' + w.port, 'Content-Length': msg.length }, msg);
    w.check('a name pointed at this Mac is refused', r.code === 403, r);
    r = await ask('GET', '/_flow/live/' + w.doc, { Host: 'evil.example:' + w.port });
    w.check('… and cannot read the chat', r.code === 403, r);
    r = await ask('POST', chat, { 'Content-Type': 'text/plain', Origin: own, 'Content-Length': msg.length }, msg);
    w.check('a form post is refused', r.code === 415, r);
    const pic = JSON.stringify({ text: 'x', images: [{ file: '../../../etc/passwd' }] });
    r = await ask('POST', chat, { ...J, Origin: own, 'Content-Length': pic.length }, pic);
    w.check('a picture that is no saved picture is refused', r.code === 400, r);
    r = await ask('POST', chat, { ...J, Origin: own, 'Content-Length': 11 }, '{"text":""}');
    w.check('an empty message is refused', r.code === 400, r);
    w.check('nothing of it reached the log', !w.log().length, w.log());
    r = await ask('POST', chat, { ...J, Origin: own, 'Content-Length': msg.length }, msg);
    w.check('the page itself is let in', r.code === 200 && w.log().length === 1, r);
    const two = JSON.stringify({ text: 'once', cid: 'abc' });
    await ask('POST', chat, { ...J, Origin: own, 'Content-Length': two.length }, two); await ask('POST', chat, { ...J, Origin: own, 'Content-Length': two.length }, two);
    w.check('a send tried twice is one message', w.log().length === 2, w.log().length);
    r = await ask('GET', '/_flow/live/' + w.doc + '?page=../DEPLOY.html', { Host: '127.0.0.1:' + w.port });
    w.check('the live answer never reads outside the folder', r.code === 200 && JSON.parse(r.body).built === null, r.body);
    w.check('the polling is not logged', !/_flow\/live/.test(w.srvOut), w.srvOut.slice(-300));
    w.end();
  },

  async talk(browser) {
    const w = await world(browser, 'talk', REPORT), g = await w.tab();
    await g.chat();
    w.check('nobody listening: it says so', /No agent is listening/.test(await until(async () => { const h = await g.head(); return /No agent/.test(h) && h; }) || ''), await g.head());
    await g.said('Are you there?');
    w.check('… and the message is kept, unread', await g.shown(/not read yet/) && w.log().length === 1, await g.text('.fvc-log'));
    let r = run(['wait', w.H]), d = await r.done;
    w.check('the next flowviz wait takes it at once', d.code === 0 && /Are you there\?/.test(d.out), d.out);
    w.check('… printed alone: no captures readout', !/capture/i.test(d.out) && d.out.length < 1300, d.out.length);
    w.check('… with how to answer', /wait .*DEPLOY\.html --say/.test(d.out) && /DEPLOY\.src\.html/.test(d.out), d.out);
    w.check('the page: working, and read', await until(async () => /working/.test(await g.head())) && await g.shown(/Read/), await g.head());
    await g.said('Also, what is row b for?');
    w.check('a message sent meanwhile is next in line', await g.shown(/Next in line/), await g.text('.fvc-log'));
    d = await run(['say', w.H, 'Reading row b now.']).done;
    w.check('a note while working hands the agent what came meanwhile', /what is row b for/.test(d.out), d.out);
    w.check('… and the page still says working', await g.shown(/Reading row b now/) && /working/.test(await g.head()), await g.head());
    r = await w.wait('--say', 'Row b is the rollout. `kubectl` runs in **b2**. <img src=x onerror="window.owned=1"> it\'s fine');
    w.check('the answer arrives, and the agent is listening again', await g.shown(/Row b is the rollout/) && await until(async () => /is listening/.test(await g.head())), await g.head());
    w.check('… as text: no markup of its own', await g.evaluate(() => !window.owned && !document.querySelector('.fvc-log img') && document.querySelector('.fvc-log .agent code').textContent === 'kubectl'));
    // the panel shut: the answer is announced, counted, and opens the chat
    await g.keyboard.press('Escape');
    w.check('Esc shuts it, and the page gets its room back', await g.evaluate(() => document.querySelector('#flowChatPanel').hidden && !document.documentElement.classList.contains('fv-chatting')));
    await g.click('#flowChat'); await g.said('Thanks'); d = await r.done;
    w.check('a waiting agent has it within two seconds', d.code === 0 && /Thanks/.test(d.out) && !/Are you there/.test(d.out), d.out);
    await g.keyboard.press('Escape');
    r = await w.wait('--say', 'Any time.');
    w.check('shut: the answer is announced', await until(async () => /The agent answered/.test(await g.text('.fv-live'))), await g.text('.fv-live'));
    w.check('… and counted on the button and in the title', await g.text('#flowChat b') === '1' && /^\(1\) /.test(await g.title()), await g.title());
    await g.click('.fv-live button');
    w.check('… and one press opens it, and it counts as read', await g.shown(/Any time/) && await g.text('#flowChat b') === '' && !/^\(1\)/.test(await g.title()));
    // shortcuts of the page stay asleep while typing
    await g.focus('#flowChatPanel textarea'); await g.keyboard.type('t t');
    w.check('the page\'s shortcuts sleep while the chat has the keys', await g.evaluate(() => { const q = document.querySelector('.todo-quick'); return (!q || q.hidden) && document.querySelector('#flowChatPanel textarea').value === 't t'; }));
    await g.evaluate(() => { const t = document.querySelector('#flowChatPanel textarea'); t.value = ''; t.dispatchEvent(new Event('input')); });
    // send to agent still hands over the captures, and shows as work picked up
    await g.click('#flowSend'); d = await r.done;
    w.check('send to agent still prints the captures', /pressed send to agent/.test(d.out) && /capture/i.test(d.out), d.out.slice(0, 300));
    w.check('… and the chat shows the agent has it', await until(async () => /working/.test(await g.head())), await g.head());
    d = await run(['say', w.H]).done;
    w.check('flowviz say alone prints the talk', /Are you there/.test(d.out) && /Any time/.test(d.out) && !/not read yet/.test(d.out), d.out);
    // the state file never holds the talk
    w.check('the talk is not in the page\'s state', !/Any time/.test(fs.existsSync(path.join(w.dir, w.doc + '.flow.json')) ? fs.readFileSync(path.join(w.dir, w.doc + '.flow.json'), 'utf8') : ''));
    w.end();
  },

  async context(browser) {
    const w = await world(browser, 'context', DRAWING), g = await w.tab(), r = await w.wait();
    await g.chat();
    const id = await g.evaluate(() => { const n = document.querySelector('.fv-drawing .node'); n.dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: 5, clientY: 5 })); return JSON.parse(document.querySelector('figure.fv-drawing script').textContent).id; });
    const label = await until(() => g.text('.fvc-chip:not([hidden]) span'));
    w.check('a click on a box puts it on the message', !!label, label);
    w.check('the box\'s panel opens beside the chat, not under it', await g.evaluate(() => { const a = document.querySelector('.fv-drawer.on').getBoundingClientRect(), b = document.querySelector('.fv-chat').getBoundingClientRect(); return a.right <= b.left + 1; }));
    await g.said('Why is this here?');
    let d = await r.done;
    w.check('the agent is told which box, by its key', new RegExp('about: .+\\(' + id + '/node:').test(d.out) && w.log()[0].about.label === label, d.out);
    // take it off
    const r2 = await w.wait('--say', 'ok');
    await g.click('.fvc-chip button'); await g.said('Never mind the box');
    d = await r2.done;
    w.check('taken off the message, it is not sent', !w.log().slice(-1)[0].about, w.log().slice(-1)[0]);
    // words
    const r3 = await w.wait('--say', 'ok');
    await g.keyboard.press('Escape');
    await g.evaluate(() => { const p = document.querySelector('.fv-lede'), s = getSelection(), n = document.createRange(); n.selectNodeContents(p); s.removeAllRanges(); s.addRange(n); });
    await sleep(350);
    const lede = await g.text('.fv-lede');
    await g.click('#flowChat'); await until(() => g.$('.fvc-chip:not([hidden])'));
    w.check('selected words are quoted, even from before the chat was open', (await g.text('.fvc-chip span')).includes(lede.slice(0, 20)), await g.text('.fvc-chip span'));
    // a pasted picture
    await g.evaluate(b64 => {
      const f = new File([Uint8Array.from(atob(b64), c => c.charCodeAt(0))], 'image.png', { type: 'image/png' }), t = new DataTransfer();
      t.items.add(f); document.querySelector('#flowChatPanel textarea').dispatchEvent(new ClipboardEvent('paste', { clipboardData: t, bubbles: true, cancelable: true }));
    }, PNG);
    w.check('a pasted picture shows before it is sent', await until(() => g.$('.fvc-th figure:not(.up)')));
    await g.said('Like this');
    d = await r3.done;
    const file = (/image: (\S+\.png)/.exec(d.out) || [])[1];
    w.check('the agent gets the words selected', /they selected: "/.test(d.out), d.out);
    w.check('… and the picture as a file it can open', !!file && fs.existsSync(file) && fs.readFileSync(file).equals(Buffer.from(PNG, 'base64')), d.out);
    w.check('the picture shows in the talk', await until(() => g.$eval('.fvc-pics img', i => i.naturalWidth === 10).catch(() => false)));
    // dropped, and a file that is no picture
    await g.evaluate(b64 => {
      const t = new DataTransfer(); t.items.add(new File([Uint8Array.from(atob(b64), c => c.charCodeAt(0))], 'shot.png', { type: 'image/png' }));
      document.querySelector('.fvc-log').dispatchEvent(new DragEvent('drop', { dataTransfer: t, bubbles: true, cancelable: true }));
      const u = new DataTransfer(); u.items.add(new File(['x'], 'a.txt', { type: 'text/plain' }));
      document.querySelector('.fvc-log').dispatchEvent(new DragEvent('drop', { dataTransfer: u, bubbles: true, cancelable: true }));
    }, PNG);
    w.check('a dropped picture is taken, another file is not', await until(async () => (await g.$$('.fvc-th figure')).length === 1) && /Only pictures/.test(await g.text('.fvc-say')), await g.text('.fvc-say'));
    w.end();
  },

  async live(browser) {
    const w = await world(browser, 'live', REPORT), g = await w.tab();
    await g.chat();
    await g.evaluate(() => { document.querySelector('details.row[data-row="b"]').open = true; document.querySelector('li.step[data-step="b2"] details.sd').open = true; });
    await sleep(900);
    const at = () => g.evaluate(() => Math.round(document.querySelector('li.step[data-step="b2"]').getBoundingClientRect().top));
    await g.evaluate(() => document.querySelector('li.step[data-step="b2"]').scrollIntoView({ block: 'start' }));
    await g.evaluate(() => window.scrollBy(0, -80));
    const y = await at(), t0 = Date.now();
    await g.evaluate(() => { window.before = 1; });
    await w.edit('Confirm staging runs a healthy v2.2 before anything changes.', 'Confirm that staging runs a healthy v2.2 on all three of its pods, before anything at all is changed by hand.');
    const fresh = () => until(() => g.evaluate(() => !window.before && !!document.querySelector('.fvc-up')).catch(() => false), 9000);
    w.check('a rebuild shows by itself', await fresh());
    w.took = Date.now() - t0;
    w.check('… within four seconds of the edit', w.took < 4000, w.took + ' ms');
    w.check('… the row and the step are still open', await g.evaluate(() => document.querySelector('details.row[data-row="b"]').open && document.querySelector('li.step[data-step="b2"] details.sd').open));
    const y2 = await until(async () => { const v = await at(); return Math.abs(v - y) < 4 ? v : 0; }, 1500) || await at();
    w.check('… what was being read has not moved', Math.abs(y2 - y) < 4, { before: y, after: y2 });
    w.check('… the chat is still open and names the step', /Page updated/.test(await g.text('.fvc-up')) && /Step b1/.test(await g.text('.fvc-up')), await g.text('.fvc-up'));
    w.check('… and nothing that did not change', !/Step b2|Row|Verdict|Drawing/.test(await g.text('.fvc-up')), await g.text('.fvc-up'));
    await g.click('.fvc-up button');
    w.check('… a press goes there', await until(() => g.evaluate(() => { const r = document.querySelector('li.step[data-step="b1"]').getBoundingClientRect(); return r.top > 0 && r.bottom < innerHeight; })));
    // typing: it waits
    await g.focus('#flowChatPanel textarea'); await g.keyboard.type('half a thou');
    await g.evaluate(() => { window.before = 1; });
    await w.edit('"label": "Notify API", "kind": "service", "icon": "api", "at": [1, 0], "tech": "HTTP · 2 pods",\n', '"label": "Notify API", "kind": "service", "icon": "api", "at": [1, 0], "tech": "HTTP · 4 pods",\n');
    w.check('typing: it waits, and says it is ready', await until(async () => /Update ready/.test(await g.text('.fv-live'))) && await g.evaluate(() => window.before === 1), await g.text('.fv-live'));
    await sleep(1600);
    w.check('… for as long as it takes', await g.evaluate(() => window.before === 1));
    await g.click('.fv-live button');
    w.check('… until asked: then the box is named, and the draft is still there', await until(() => g.evaluate(() => !window.before && /Notify API/.test((document.querySelector('.fvc-up') || {}).innerText || '')).catch(() => false)) &&
      await g.$eval('#flowChatPanel textarea', t => t.value) === 'half a thou', await g.text('.fvc-log'));
    // sending ends the wait
    const l = await w.wait(); await g.evaluate(() => { window.before = 1; });
    await w.edit('Send one test email end to end and wait up to 30 seconds for delivery.', 'Send one test email end to end and wait up to 40 seconds for delivery.');
    await until(async () => /Update ready/.test(await g.text('.fv-live')));
    await g.focus('#flowChatPanel textarea'); await g.keyboard.type('ght'); await g.keyboard.press('Enter');
    w.check('… or until the message is sent', await until(() => g.evaluate(() => !window.before && /Step b4/.test(document.querySelector('.fvc-log').innerText)).catch(() => false)), await g.text('.fvc-log'));
    w.check('the message sent just before is in the talk', /half a thought/.test(await g.text('.fvc-log')) && /half a thought/.test((await l.done).out));
    // a paste box of the page with the caret in it
    await g.evaluate(() => { const t = document.querySelector('textarea[data-cap="b2"]'); t.focus(); window.before = 1; });
    await g.keyboard.type('deployment');
    await w.edit('across the three pods and wait for all of them', 'across the three pods and wait for each of them');
    await until(async () => /Update ready/.test(await g.text('.fv-live')));
    w.check('a paste box with the caret in it holds the update too', await g.evaluate(() => window.before === 1));
    await g.evaluate(() => document.activeElement.blur());
    w.check('… and what was typed there is kept', await until(() => g.evaluate(() => !window.before && document.querySelector('textarea[data-cap="b2"]').value === 'deployment').catch(() => false)));
    // an open box, across an update
    await g.evaluate(() => { document.querySelector('#flowChat').click(); });
    await until(() => g.$('#flowChatPanel[hidden]'));
    await g.evaluate(() => FVDRAW.show('spine/node:worker', 'open')); await sleep(300);
    await g.evaluate(() => { window.before = 1; });
    await w.edit('Check the new pods report v2.3 and a configured provider client.', 'Check the new pods report v2.3 and a working provider client.');
    w.check('the box that was open is open again', await until(() => g.evaluate(() => !window.before && FVDRAW.current() && FVDRAW.current().key === 'spine/node:worker').catch(() => false)), await g.evaluate(() => FVDRAW.current()));
    w.check('chat shut: the change is announced with a way there', /Page updated: Step b3/.test(await until(() => g.text('.fv-live')) || ''), await g.text('.fv-live'));
    // the same page built again is no news
    await g.evaluate(() => { document.querySelector('.fv-live').hidden = true; window.before = 1; });
    await sleep(1100); await run(['build', w.S]).done;
    w.check('a rebuild that changes nothing says nothing', await until(() => g.evaluate(() => !window.before).catch(() => false)) && (await sleep(500), !(await g.text('.fv-live'))), await g.text('.fv-live'));
    w.end();
    console.log('      (an edit was on screen ' + w.took + ' ms after the build started)');
  },

  async down(browser) {
    const w = await world(browser, 'down', REPORT), g = await w.tab();
    await g.chat(); await until(async () => /No agent/.test(await g.head()));
    w.srv.kill();
    w.check('the server gone: it says so', await until(async () => /Not connected/.test(await g.head())), await g.head());
    await g.said('Lost?');
    w.check('… nothing is lost', await until(async () => /Not sent/.test(await g.text('.fvc-say'))) && await g.$eval('#flowChatPanel textarea', t => t.value) === 'Lost?', await g.text('.fvc-say'));
    await sleep(300); await w.serve();
    w.check('… and it finds the server again by itself', await until(async () => /No agent/.test(await g.head()), 9000), await g.head());
    await g.focus('#flowChatPanel textarea'); await g.keyboard.press('Enter');
    w.check('… and the message goes out', await until(() => w.log().length === 1) && await g.shown(/Lost\?/));
    // a serve from before the chat, and a server that is no serve at all
    const html = fs.readFileSync(w.H);
    const other = name => new Promise(r => { const s = http.createServer((q, a) => { if (name) a.setHeader('Server', name); if (/\.html$/.test(q.url)) { a.setHeader('Content-Type', 'text/html'); a.end(html); } else { a.statusCode = 404; a.end('{}'); } }).listen(0, '127.0.0.1', () => r(s)); });
    const old = await other('flowviz-serve/0.6'), none = await other('');
    const h = await w.tab(); await h.goto('http://127.0.0.1:' + old.address().port + '/DEPLOY.html'); await h.waitForSelector('#flowChat'); await h.click('#flowChat');
    w.check('a serve from before the chat: the button says to restart it', /start it again/.test(await until(() => h.text('.flow-toast')) || '') && !(await h.$('#flowChatPanel:not([hidden])')), await h.text('.flow-toast'));
    await h.goto('http://127.0.0.1:' + none.address().port + '/DEPLOY.html'); await sleep(700);
    w.check('any other server: no chat at all', !(await h.$('#flowChat')));
    await h.goto('file://' + w.H); await sleep(500);
    w.check('from Finder: no chat at all', !(await h.$('#flowChat')));
    old.close(); none.close(); w.end();
  },

  async voice(browser) {
    const w = await world(browser, 'voice', REPORT);
    /* a speech engine that does what Chrome's does, and records how it was asked */
    const stub = state => `(function(){ window.asked=[]; window.installs=0; var have=${JSON.stringify(state)};
      function S(){ window.sr=this; } S.prototype.processLocally=false;
      S.prototype.start=function(){ asked.push(this.processLocally); this.live=true; };
      S.prototype.stop=function(){ var me=this; me.live=false; setTimeout(function(){ if(me.last) me.onresult({results:[[{transcript:me.last}]]}); me.onend(); },120); };
      S.prototype.hear=function(t,last){ this.last=last||t; this.onresult({results:[[{transcript:t}]]}); };
      S.available=function(o){ window.optsOk=o.processLocally===true; return Promise.resolve(have); };
      S.install=function(o){ installs++; have='available'; return Promise.resolve(o.processLocally===true); };
      window.SpeechRecognition=S; window.webkitSpeechRecognition=S; })();`;
    const val = g => g.$eval('#flowChatPanel textarea', t => t.value);
    let g = await w.tab({ before: 'window.SpeechRecognition=undefined;window.webkitSpeechRecognition=function(){};' });
    await g.chat(); await sleep(200);
    w.check('a browser that cannot listen on the device: no microphone', await g.$eval('.mic', b => b.hidden));
    g = await w.tab({ before: stub('downloadable') });
    await g.chat(); await g.waitForSelector('.mic:not([hidden])');
    await g.click('.mic');
    w.check('the speech pack is asked for, never fetched unasked', /60 MB/.test(await g.text('.fvc-say')) && await g.evaluate(() => installs === 0 && !asked.length), await g.text('.fvc-say'));
    await g.click('.fvc-say button');
    w.check('… and fetched on a yes', await until(async () => /Ready/.test(await g.text('.fvc-say'))) && await g.evaluate(() => installs === 1));
    await g.click('.mic');
    w.check('it listens on this Mac only', await g.evaluate(() => asked.length === 1 && asked[0] === true && optsOk) && /Listening/.test(await g.text('.fvc-row .sp')));
    await g.evaluate(() => sr.hear('move the backup'));
    w.check('the words appear as they are said', await val(g) === 'move the backup', await val(g));
    await g.evaluate(() => { const s = sr; s.onend(); }); await g.evaluate(() => sr.hear('before the migration'));
    w.check('a silence does not end it, and nothing said is lost', await val(g) === 'move the backup before the migration', await val(g));
    await g.evaluate(() => { sr.last = 'before the migrations'; }); await g.click('.mic'); await sleep(250);
    w.check('the last correction lands after the stop', await val(g) === 'move the backup before the migrations' && !(await g.text('.fvc-row .sp')), await val(g));
    await g.click('.mic'); await g.evaluate(() => sr.hear('and', 'and then')); await g.focus('#flowChatPanel textarea'); await g.keyboard.press('End'); await g.keyboard.type('!'); await sleep(250);
    w.check('typing takes over from talking', await val(g) === 'move the backup before the migrations and!' && await g.$eval('#flowChatPanel', p => !p.classList.contains('talking')), await val(g));
    await g.click('.mic'); await g.evaluate(() => sr.hear('please', 'please do'));
    await g.evaluate(() => { window.before = 1; }); await w.edit('Confirm staging runs', 'Confirm that staging runs');
    w.check('an update waits while the microphone is on', await until(async () => /Update ready/.test(await g.text('.fv-live'))) && await g.evaluate(() => window.before === 1));
    await g.focus('#flowChatPanel textarea'); await g.keyboard.press('Enter');
    w.check('Enter sends what was said, and it does not come back', await until(() => w.log().length === 1) && (await sleep(400), await until(() => val(g).then(v => v === '').catch(() => false))) && /and! please$/.test(w.log()[0].text), w.log());
    g = await w.tab({ before: stub('available') }); await g.chat(); await g.waitForSelector('.mic:not([hidden])'); await g.click('.mic');
    await g.evaluate(() => { sr.onerror({ error: 'not-allowed' }); sr.onend(); });
    w.check('a blocked microphone says how to allow it', /address bar/.test(await g.text('.fvc-say')) && await g.$eval('#flowChatPanel', p => !p.classList.contains('talking')), await g.text('.fvc-say'));
    w.end();
  },

  async wide(browser) {
    const w = await world(browser, 'wide', DRAWING);
    const look = g => g.evaluate(() => {
      const q = s => { const e = document.querySelector(s); return e && !e.hidden && e.getBoundingClientRect(); }, c = q('.fv-chat'), d = q('.fv-drawer.on'), p = q('#flowPill');
      const x = (a, b) => !!a && !!b && a.left < b.right - 1 && b.left < a.right - 1 && a.top < b.bottom - 1 && b.top < a.bottom - 1;
      const n = document.querySelector('.fv-drawing .node.sel'), r = n && n.getBoundingClientRect();
      return { side: document.querySelector('.fv-drawer.on') && document.querySelector('.fv-drawer').dataset.side, chat: !!c, drawer: !!d, cd: x(c, d), cp: x(c, p), dp: x(d, p), box: r ? x(r, c) || x(r, d) : null,
               scroll: document.documentElement.scrollWidth > innerWidth + 1 };
    });
    let g = await w.tab({ w: 1760, h: 950 });
    await g.chat(); await g.evaluate(() => FVDRAW.show(JSON.parse(document.querySelector('figure.fv-drawing script').textContent).id + '/node:' + JSON.parse(document.querySelector('figure.fv-drawing script').textContent).nodes[0].id, 'open')); await sleep(400);
    let l = await look(g);
    w.check('1760 px: page, box panel and chat side by side, nothing covered', l.side === 'right' && l.chat && !l.cd && !l.cp && !l.dp && !l.box && !l.scroll, l);
    g = await w.tab({ w: 1280, h: 800 });
    await g.chat(); await g.evaluate(() => FVDRAW.show(JSON.parse(document.querySelector('figure.fv-drawing script').textContent).id + '/node:' + JSON.parse(document.querySelector('figure.fv-drawing script').textContent).nodes[0].id, 'open')); await sleep(400);
    l = await look(g);
    w.check('1280 px: the box panel takes the foot, nothing covered', l.side === 'bottom' && l.chat && !l.cd && !l.cp && !l.box && !l.scroll, l);
    g = await w.tab({ w: 900, h: 800 });
    await g.chat(); l = await look(g);
    w.check('900 px: the chat is a sheet at the foot', l.chat && !l.cp && !l.scroll && await g.evaluate(() => document.documentElement.dataset.chat === 'foot'), l);
    await g.evaluate(() => { const s = JSON.parse(document.querySelector('figure.fv-drawing script').textContent); FVDRAW.show(s.id + '/node:' + s.nodes[0].id, 'open'); }); await sleep(300);
    l = await look(g);
    w.check('… and gives way to a box', !l.chat && l.drawer, l);
    await g.emulateMediaType('print');
    w.check('none of it is printed', await g.evaluate(() => getComputedStyle(document.querySelector('.fv-chat')).display === 'none' && getComputedStyle(document.documentElement).paddingRight === '0px'));
    w.end();
  },

  /* the real engine: a sentence spoken by macOS, handed to Chrome's own on-device recognition */
  async heard() {
    if (!process.argv.includes('--voice')) return;
    const wav = path.join(TOP, 'say.wav');
    execFileSync('say', ['-o', wav, '--data-format=LEI16@48000', 'Please move the backup step before the migration.']);
    const b = await puppeteer().launch({ executablePath: CHROME, headless: true, userDataDir: path.join(os.tmpdir(), 'flowviz-voice-profile'),
      ignoreDefaultArgs: ['--disable-component-update', '--disable-background-networking', '--mute-audio'],
      args: ['--use-fake-ui-for-media-stream', '--autoplay-policy=no-user-gesture-required'] });
    const w = await world(b, 'heard', REPORT);
    fs.copyFileSync(wav, path.join(w.dir, 'say.wav'));
    const g = await w.tab({ before: `(function(){ var S=window.SpeechRecognition, go=S.prototype.start;
      S.prototype.start=function(){ var me=this, c=new AudioContext(); fetch('say.wav').then(function(r){return r.arrayBuffer()}).then(function(x){return c.decodeAudioData(x)}).then(function(buf){
        var d=c.createMediaStreamDestination(), s=c.createBufferSource(); s.buffer=buf; s.connect(d); window.local=me.processLocally; go.call(me,d.stream.getAudioTracks()[0]); setTimeout(function(){s.start()},600); }); }; })();` });
    await g.chat(); await g.waitForSelector('.mic:not([hidden])', { timeout: 8000 }); await g.click('.mic');
    if (await g.$('.fvc-say:not([hidden]) button')) { await g.click('.fvc-say button'); await until(async () => /Ready/.test(await g.text('.fvc-say')), 40000); await g.click('.mic'); }
    const v = await until(() => g.$eval('#flowChatPanel textarea', t => /migration/i.test(t.value) && t.value), 14000);
    w.check('a spoken sentence is written down, on this Mac', /move the backup step before the migration/i.test(v || '') && await g.evaluate(() => local === true), v || await g.text('.fvc-say'));
    w.end(); await b.close();
  }
};

(async () => {
  const t0 = Date.now(), browser = await puppeteer().launch({ executablePath: CHROME, headless: true });
  await Promise.all(Object.keys(CASES).filter(k => !ONLY || k === ONLY).map(k => CASES[k](browser).catch(e => { failed++; console.log('\n' + k + '\n' + (WORLDS[k] || []).join('\n') + '\nFAIL  stopped: ' + String(e && e.message || e).split('\n')[0]); })));
  await browser.close();
  procs.forEach(p => p.kill());
  if (process.argv.includes('--keep')) console.log('\nkept: ' + TOP); else fs.rmSync(TOP, { recursive: true, force: true });
  console.log('\n' + (failed ? failed + ' FAILED' : 'all passed') + ' in ' + Math.round((Date.now() - t0) / 1000) + ' s');
  process.exit(failed ? 1 : 0);
})();
