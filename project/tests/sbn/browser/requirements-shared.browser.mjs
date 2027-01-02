// SPDX-License-Identifier: GPL-2.0-or-later
// Evidence for the offline distribution requirements (UTIL-SH02, UTIL-SH03, UTIL-SH10) in
// standard/utilities/contracts/requirements.json. Each test names the requirement it supports.
import test, {before, after} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {resolve, join, relative, extname} from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
const root = fileURLToPath(new URL('../../../../', import.meta.url));
const distribution = process.env.SBN_SBN_DISTRIBUTION ?? resolve(root, '.work/builds/sbn-distribution');
const tool = process.env.SBN_PLAYWRIGHT_ROOT ?? resolve(root, '.work/tools/browser/node_modules/playwright');
const {chromium} = await import(pathToFileURL(join(tool, 'index.mjs')));
const profiles = Object.keys(JSON.parse(await readFile(join(root, 'standard/codex/profile-contracts.json'), 'utf8'))).sort();
const native = 'erd Sales\n    Customer\n    Order\n    connect Customer to Order\n', foreign = 'view Classes as "uml.structure@2"\n    element Invoice as uml.class\n';
let browser;
before(async () => { browser = await chromium.launch({headless: true}); });
after(async () => { await browser?.close(); });

/** A page that may use no network except `origin`, with a count of what scripts leave behind. */
async function open(url, {origin, init} = {}) {
    const context = await browser.newContext({viewport: {width: 1440, height: 900}}), network = [], errors = [];
    await context.route(/^https?:\/\//, route => { const target = new URL(route.request().url()); if (target.origin === origin) return route.continue(); network.push(target.href); return route.abort(); });
    if (init) await context.addInitScript(init);
    const page = await context.newPage(); page.setDefaultTimeout(15000); page.on('pageerror', error => errors.push(error.message));
    await page.goto(url);
    return {context, page, network, errors};
}
const utility = (edition, mode) => pathToFileURL(join(distribution, edition, 'sbn-' + mode + '.html')).href;
const ready = (page, mode) => page.locator('.app-status').filter({hasText: mode === 'verifier' ? /^Verification / : /ready/}).waitFor();

test('SH02: all three utilities of both editions open a local file from disk with no network', async () => {
    for (const edition of ['.', 'complete']) for (const mode of ['viewer', 'visual-designer', 'verifier']) {
        const {context, page, network, errors} = await open(utility(edition, mode)), label = edition + '/' + mode;
        try {
            await ready(page, mode);
            // The verifier gets a file with one fault, so that its answer cannot be the one for the starting example.
            const named = edition === 'complete' ? 'view Classes as "uml.structure@2"\n    element LocalItem as uml.class\n' : 'erd Sales\n    LocalItem\n';
            const text = mode !== 'verifier' ? named : edition === 'complete' ? 'view Entities as "chen.basic@1"\n    element LocalItem as chen.entity\n' : 'view Ideas as mindmap.basic@1\n    element LocalItem as object\n    element Another as object\n';
            if (mode === 'verifier') await page.waitForFunction(() => /^valid\b/.test(document.querySelector('.app-report h2')?.textContent ?? ''));
            await page.locator('input[type=file]').first().setInputFiles({name: 'local.sbnd', mimeType: 'text/plain', buffer: Buffer.from(text)});
            await page.waitForFunction(text => [...document.querySelectorAll('textarea')].some(area => area.value === text), text);
            if (mode === 'verifier') {
                await page.waitForFunction(() => /^invalid\b/.test(document.querySelector('.app-report h2')?.textContent ?? ''));
                assert.match(await page.locator('.app-report').innerText(), edition === 'complete' ? /SBN-PROFILE-ROLE/ : /SBN-MINDMAP-ROOT/);
            } else await page.locator(`.sbn-viewer-stage [data-ref][aria-label="LocalItem"]`).first().waitFor();
            assert.deepEqual(network, [], label); assert.deepEqual(errors, [], label);
        } finally { await context.close(); }
    }
});

test('SH02: each utility of the complete edition holds every adopted profile with its rules, and the viewer and designer with its drawing', async () => {
    for (const mode of ['viewer', 'visual-designer', 'verifier']) {
        const {context, page, network, errors} = await open(utility('complete', mode));
        try {
            await ready(page, mode);
            const found = await page.evaluate(() => {
                const packs = (SBN.createBrowserRuntimeOptions ?? SBN.createCompleteRuntimeOptions)().packs, all = (kind, ids) => [...new Set(packs.flatMap(pack => (pack.registrations[kind] ?? []).flatMap(ids)))];
                const described = packs.flatMap(pack => pack.registrations.profiles ?? []), rules = new Set(all('rules', rule => rule.id));
                return {profiles: all('profiles', profile => profile.id), ruled: described.filter(profile => profile.ruleIds.length && profile.ruleIds.every(id => rules.has(id))).map(profile => profile.id), drawn: all('projections', projection => projection.profiles)};
            });
            assert.deepEqual(found.profiles.sort(), profiles, mode); assert.deepEqual(found.ruled.sort(), profiles, mode);
            if (mode !== 'verifier') assert.deepEqual(found.drawn.sort(), profiles, mode);
            assert.deepEqual(network, []); assert.deepEqual(errors, []);
        } finally { await context.close(); }
    }
});

test('SH02: the ES module entries of both editions work inside another page', async () => {
    const types = {'.js': 'text/javascript', '.json': 'application/json', '.woff2': 'font/woff2'};
    const server = createServer(async (request, response) => {
        const name = decodeURIComponent(new URL(request.url, 'http://localhost').pathname), path = resolve(distribution, '.' + name);
        try {
            if (name === '/host') { response.writeHead(200, {'Content-Type': 'text/html'}); response.end('<!doctype html><html lang="en"><meta charset="utf-8"><title>Host</title><h1>Host page</h1><div id="place" style="width:1000px;height:700px"></div></html>'); return; }
            if (relative(distribution, path).startsWith('..')) throw Error('Outside the distribution');
            const data = await readFile(path); response.writeHead(200, {'Content-Type': types[extname(path)] ?? 'application/octet-stream'}); response.end(data);
        } catch { response.writeHead(404); response.end(); }
    });
    await new Promise(done => server.listen(0, '127.0.0.1', done)); const origin = 'http://127.0.0.1:' + server.address().port;
    try {
        for (const edition of ['', 'complete/']) {
            const {context, page, network, errors} = await open(origin + '/host', {origin}), text = edition ? foreign : native, item = edition ? 'Invoice' : 'Customer';
            try {
                const result = await page.evaluate(async ({edition, text, item}) => {
                    const [viewing, designing, verifying] = await Promise.all(['viewer', 'visual-designer', 'verifier'].map(name => import('/' + edition + 'sbn-' + name + '.js')));
                    const input = {entry: 'main.sbnd', files: [{id: 'main.sbnd', text, revision: '1', encoding: 'utf-8', writable: true}]}, place = document.querySelector('#place');
                    const settings = module => edition ? module.createCompleteRuntimeOptions() : module.createNativeRuntimeOptions();
                    const verifier = verifying.createVerifier(settings(verifying)), report = await verifier.verifySources(input, {scope: {kind: 'workarea'}, level: 'review', purpose: 'design'}); verifier.destroy();
                    const shown = async (module, edit) => {
                        const options = settings(module), runtime = module.createRuntime({...options, packs: edition ? [...options.packs, module.createCompletePresentationPack()] : options.packs}), viewer = module.createViewer(place, {runtime});
                        try {
                            await viewer.open(input); await viewer.navigate({kind: 'fit-workarea'});
                            const designer = edit ? module.createDesigner(viewer, {authority: {authorize: async action => ({allowed: true, principal: 'host', grants: [action, 'model.edit']})}}) : undefined;
                            const until = performance.now() + 5000; while (!place.querySelector(`svg [data-ref][aria-label="${item}"]`) && performance.now() < until) await new Promise(done => setTimeout(done, 20));
                            const evidence = {drawn: !!place.querySelector(`svg [data-ref][aria-label="${item}"]`), designer: !!place.querySelector('[data-sbn-designer]')};
                            designer?.destroy(); return evidence;
                        } finally { viewer.destroy(); runtime.destroy(); }
                    };
                    return {outcome: report.outcome, diagnostics: report.diagnostics, viewer: await shown(viewing, false), designer: await shown(designing, true), host: document.querySelector('h1').textContent, shell: document.querySelectorAll('.app-bar,.app-tools').length};
                }, {edition, text, item});
                assert.equal(result.outcome, 'valid', JSON.stringify(result.diagnostics));
                assert.deepEqual(result.viewer, {drawn: true, designer: false}); assert.deepEqual(result.designer, {drawn: true, designer: true});
                assert.equal(result.host, 'Host page'); assert.equal(result.shell, 0); assert.deepEqual(network, []); assert.deepEqual(errors, []);
            } finally { await context.close(); }
        }
    } finally { await new Promise(done => server.close(done)); }
});

test('SH03: a browser worker that fails in the middle of a job is replaced by the fallback with the same result', async () => {
    const results = [];
    for (const failing of [false, true]) {
        // The failing worker takes its first job and then stops with an error before it can answer.
        const {context, page, network} = await open(utility('.', 'visual-designer'), {init: failing ? () => {
            const create = URL.createObjectURL.bind(URL), NativeWorker = Worker; window.workerEvents = [];
            URL.createObjectURL = blob => create(blob.type === 'text/javascript' ? new Blob(['addEventListener("message",event=>{event.stopImmediatePropagation();setTimeout(()=>{throw Error("worker stopped");},20);});\n', blob], {type: blob.type}) : blob);
            window.Worker = class extends NativeWorker { constructor(...args) { super(...args); this.addEventListener('error', event => { event.preventDefault(); window.workerEvents.push('error'); }); } postMessage(message, ...rest) { if (message?.type === 'run') window.workerEvents.push('run'); return super.postMessage(message, ...rest); } };
        } : undefined});
        try {
            await ready(page, 'visual-designer');
            results.push(await page.evaluate(async text => {
                const runtime = SBN.createRuntime(SBN.createBrowserRuntimeOptions()), file = (text, revision) => ({entry: 'main.sbnd', files: [{id: 'main.sbnd', text, revision, encoding: 'utf-8', writable: true}]});
                try {
                    if (window.workerEvents) window.workerEvents.length = 0;
                    const opened = await runtime.open(file(text, '1')), {requestId, stats, ...report} = await runtime.verifier.verifyModel(runtime.snapshot(), {scope: {kind: 'workarea'}, level: 'review', purpose: 'design'});
                    const next = await runtime.open(file(text + '    Later\n', '2'));
                    return {value: {snapshot: opened.snapshot, diagnostics: opened.diagnostics, report, next: next.snapshot, source: runtime.sources().files[0].text}, events: window.workerEvents};
                } finally { runtime.destroy(); }
            }, native));
            assert.deepEqual(network, []);
        } finally { await context.close(); }
    }
    assert.deepEqual(results[1].events.slice(0, 2), ['run', 'error'], 'the worker had the job when it failed');
    assert.equal(results[0].value.report.outcome, 'valid'); assert.ok(results[0].value.next);
    assert.deepEqual(results[1].value, results[0].value);
});

/** Counts what scripts put on the window or document, and workers, object URLs, observers and intervals. */
function countLeftovers() {
    const live = window.leftovers = {listeners: new Set(), workers: new Set(), urls: new Set(), observers: new Set(), intervals: new Set(), started: 0};
    const {addEventListener: add, removeEventListener: remove} = EventTarget.prototype, ids = new WeakMap(); let last = 0;
    const key = (target, type, listener, options) => { if (!ids.has(listener)) ids.set(listener, ++last); return [target === window ? 'window' : 'document', type, ids.get(listener), !!(options && typeof options === 'object' ? options.capture : options)].join(' '); };
    EventTarget.prototype.addEventListener = function (type, listener, options) { const target = this ?? window; if (listener && (target === window || target === document)) live.listeners.add(key(target, type, listener, options)); return add.call(target, type, listener, options); };
    EventTarget.prototype.removeEventListener = function (type, listener, options) { const target = this ?? window; if (listener && (target === window || target === document)) live.listeners.delete(key(target, type, listener, options)); return remove.call(target, type, listener, options); };
    const NativeWorker = Worker; window.Worker = class extends NativeWorker { constructor(...args) { super(...args); live.started++; live.workers.add(this); } terminate() { live.workers.delete(this); return super.terminate(); } };
    const create = URL.createObjectURL.bind(URL), revoke = URL.revokeObjectURL.bind(URL);
    URL.createObjectURL = value => { const url = create(value); live.urls.add(url); return url; }; URL.revokeObjectURL = url => { live.urls.delete(url); return revoke(url); };
    for (const name of ['ResizeObserver', 'MutationObserver', 'IntersectionObserver']) { const Native = window[name]; window[name] = class extends Native { observe(...args) { live.observers.add(this); return super.observe(...args); } disconnect() { live.observers.delete(this); return super.disconnect(); } }; }
    const start = window.setInterval, stop = window.clearInterval; window.setInterval = (...args) => { const id = start(...args); live.intervals.add(id); return id; }; window.clearInterval = id => { live.intervals.delete(id); return stop(id); };
}
test('SH10: viewers, a designer and verifiers destroyed in any order leave nothing behind, and a shared runtime keeps serving the rest', async () => {
    const {context, page, network, errors} = await open(utility('.', 'visual-designer'), {init: countLeftovers});
    try {
        await ready(page, 'visual-designer');
        const results = await page.evaluate(async text => {
            const count = () => ({listeners: [...leftovers.listeners].sort(), workers: leftovers.workers.size, urls: leftovers.urls.size, observers: leftovers.observers.size, intervals: leftovers.intervals.size, head: document.head.children.length, body: document.body.children.length});
            const file = (text, revision) => ({entry: 'main.sbnd', files: [{id: 'main.sbnd', text, revision, encoding: 'utf-8', writable: true}]}), wait = time => new Promise(done => setTimeout(done, time)), names = handle => handle.scene().entries.map(entry => entry.definition.record.name);
            const settings = {scope: {kind: 'workarea'}, level: 'review', purpose: 'design'}, output = [];
            for (const order of ['designer first second verifier runtime', 'first designer verifier second runtime', 'second verifier designer first runtime', 'runtime verifier first designer second', 'verifier runtime designer second first']) {
                const before = count(), started = leftovers.started, runtime = SBN.createRuntime(SBN.createBrowserRuntimeOptions());
                const places = [0, 1].map(() => { const place = document.createElement('div'); place.style.cssText = 'width:900px;height:600px'; document.body.append(place); return place; });
                const [first, second] = places.map(place => SBN.createViewer(place, {runtime})), handles = [first, second].map(SBN.getViewerHandle), verifier = SBN.createVerifier(SBN.createNativeRuntimeOptions());
                await first.open(file(text, '1')); for (const handle of handles) await handle.whenRendered();
                const designer = SBN.createDesigner(first, {authority: {authorize: async action => ({allowed: true, principal: 'tester', grants: [action, 'model.edit']})}}); await wait(100);
                const during = count(), parts = {first, second, designer, verifier, runtime}, alive = new Set(Object.keys(parts)), served = [], failures = [];
                let revision = 1;
                for (const name of order.split(' ')) {
                    try { parts[name].destroy(); parts[name].destroy(); } catch (error) { failures.push(name + ': ' + error.message); }
                    alive.delete(name);
                    if (alive.has('verifier')) served.push((await verifier.verifySources(file(text, '1'), settings)).outcome === 'valid');
                    if (!alive.has('runtime')) continue;
                    const added = 'After' + (++revision), current = runtime.sources().files[0];
                    const update = await runtime.ingest({base: runtime.snapshot().revision, origin: 'test', sources: [{...current, text: current.text + '    ' + added + '\n', revision: String(revision)}]});
                    served.push(!!update.snapshot && runtime.snapshot().revision.sources['main.sbnd'] === String(revision));
                    for (const [viewer, handle] of [['first', handles[0]], ['second', handles[1]]]) if (alive.has(viewer)) { await handle.whenRendered(); served.push(names(handle).includes(added)); }
                }
                const empty = places.every(place => place.childNodes.length === 0); for (const place of places) place.remove(); await wait(150);
                output.push({order, before, during, after: count(), started: leftovers.started - started, served, failures, empty});
            }
            return output;
        }, native);
        assert.equal(results.length, 5);
        for (const result of results) {
            assert.equal(result.started, 1, result.order + ': one worker for the shared runtime'); assert.equal(result.during.workers, result.before.workers + 1);
            assert.ok(result.during.listeners.length > result.before.listeners.length && result.during.observers > result.before.observers, 'the counters see live instances');
            assert.deepEqual(result.failures, [], result.order); assert.ok(result.served.length > 0 && result.served.every(Boolean), result.order + JSON.stringify(result.served));
            assert.equal(result.empty, true, result.order); assert.deepEqual(result.after, result.before, result.order);
        }
        // The page's own document was never touched by the other instances.
        await ready(page, 'visual-designer'); assert.deepEqual(network, []); assert.deepEqual(errors, []);
    } finally { await context.close(); }
});
