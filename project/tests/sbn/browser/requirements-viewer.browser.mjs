import test, { before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { resolve, join, relative } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { profileSource } from '../profiles/fixtures.mjs';

// Behaviour that the utility requirements (standard/utilities/contracts/requirements.json)
// ask of the viewer. Each test name starts with the number of its requirement.
const root = fileURLToPath(new URL('../../../../', import.meta.url));
const build = process.env.SBN_BUILD_ROOT ?? resolve(root, '.work/builds/sbn');
const modules = join(build, 'sbn/packages');
const distribution = process.env.SBN_SBN_DISTRIBUTION ?? resolve(root, '.work/builds/sbn-distribution');
const tool = process.env.SBN_PLAYWRIGHT_ROOT ?? resolve(root, '.work/tools/browser/node_modules/playwright');
const { chromium } = await import(pathToFileURL(join(tool, 'index.mjs')));
const language = await import(pathToFileURL(join(modules, 'language/src/index.js')));
let server, browser, page, origin;
const errors = [], requests = [];

before(async () => {
    server = createServer(async (request, response) => {
        try {
            const pathname = new URL(request.url, 'http://localhost').pathname;
            if (pathname === '/') { response.setHeader('content-type', 'text/html'); response.end('<!doctype html><html><head></head><body style="margin:0"><main style="height:720px" id="host"></main></body></html>'); return; }
            const file = resolve(modules, '.' + pathname.replace(/^\/modules/, ''));
            if (!pathname.startsWith('/modules/') || relative(modules, file).startsWith('..') || !file.endsWith('.js')) { response.writeHead(404); response.end(); return; }
            response.setHeader('content-type', 'text/javascript'); response.end(await readFile(file));
        } catch { response.writeHead(404); response.end(); }
    });
    await new Promise(done => server.listen(0, '127.0.0.1', done));
    origin = `http://127.0.0.1:${server.address().port}`;
    browser = await chromium.launch({ headless: true });
    page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
    page.on('pageerror', error => errors.push(error.message));
    // Everything the page asks for, except its own modules and its own in-memory addresses.
    page.on('request', request => { if (!request.url().startsWith(origin + '/') && !/^(blob|data):/.test(request.url())) requests.push(request.url()); });
});
after(async () => { await browser?.close(); await new Promise(done => server?.close(done)); assert.deepEqual(errors, []); });

/** A fresh page with small helpers. Only the native modules are loaded. */
beforeEach(async () => {
    requests.length = 0;
    await page.goto(origin);
    await page.evaluate(async () => {
        const api = await import('/modules/runtime/src/native.js'), view = await import('/modules/viewer/src/core.js');
        const file = (id, text, revision = '1') => ({ id, text, revision, encoding: 'utf-8', writable: true });
        window.T = {
            api, view, file,
            sources: (text, ...more) => ({ entry: 'main.sbnd', files: [file('main.sbnd', text), ...more] }),
            runtime: (extra = {}) => api.createRuntime({ ...api.createNativeRuntimeOptions(), ...extra }),
            mount({ runtime = T.runtime(), host = document.getElementById('host'), ...options } = {}) {
                const viewer = view.createViewer(host, { runtime, ...options });
                return { runtime, viewer, host, handle: view.getViewerHandle(viewer) };
            },
            async open(f, input) {
                const result = await f.viewer.open(typeof input === 'string' ? T.sources(input) : input);
                await f.handle.whenRendered();
                if (!result.snapshot) throw Error(JSON.stringify(result.diagnostics));
                return result;
            },
            async update(f, change, base = f.runtime.snapshot().revision) {
                const result = await f.runtime.ingest({ base, origin: 'test-provider', ...change });
                await f.handle.whenRendered();
                return result;
            },
            async edit(f, change, id = 'main.sbnd') {
                const old = f.runtime.sources().files.find(item => item.id === id);
                return T.update(f, { sources: [{ ...old, text: change(old.text), revision: old.revision + '+' }] });
            },
            entry: (f, name) => f.handle.scene().entries.find(item => item.definition.record.name === name),
            words: entry => entry.item.primitives.filter(part => part.kind === 'text').flatMap(part => part.runs.map(run => run.text)),
            groups: f => [...f.handle.surface.querySelectorAll('[data-occurrence]')],
            group: (f, occurrence) => T.groups(f).find(item => item.getAttribute('data-occurrence') === occurrence),
            status: f => f.host.querySelector('.sbn-viewer-status').textContent,
            capture: (f, options = {}) => f.viewer.capture({ scope: { kind: 'workarea' }, format: 'svg', extent: 'content', includePreview: false, partial: 'reject', stale: 'reject', ...options }),
            text: result => result.artifacts[0].blob.text(),
            parse: text => new DOMParser().parseFromString(text, 'image/svg+xml'),
        };
    });
});

const live = 'source Feed as host\n    with\n        channel feed\n        update keyed\ndata Rows from Feed\n    with\n        key id\nerd Board\n    Customer from Rows\n';

test('VW01: selected entry, include and picture files open from the page on disk without any other read', async () => {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, offline: true });
    try {
        const disk = await context.newPage(), read = [], failures = [];
        disk.on('pageerror', error => failures.push(error.message));
        await disk.goto(pathToFileURL(join(distribution, 'sbn-viewer.html')).href);
        await disk.locator('.app-status').filter({ hasText: /ready/ }).waitFor();
        disk.on('request', request => { if (!/^(blob|data):/.test(request.url())) read.push(request.url()); });
        const file = (name, text, mimeType = 'text/plain') => ({ name, mimeType, buffer: Buffer.from(text) });
        const main = 'include "shared.sbnd"\nasset Pic as resource from "pic.svg"\n    with\n        media_type "image/svg+xml"\nelement Art as object : Art\n    with\n        symbol.image Pic\nview Main as sbn@1 : Main\n    use "shared.sbnd"::Customer\n    use Art\n';
        await disk.locator('input[type=file]').first().setInputFiles([file('main.sbnd', main), file('shared.sbnd', 'element Customer as object : Shared customer\n'), file('pic.svg', '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="20"><rect width="40" height="20" fill="green"/></svg>', 'image/svg+xml')]);
        await disk.locator('.sbn-viewer-stage [data-ref][aria-label="Shared customer"]').waitFor();
        await disk.locator('.sbn-viewer-stage image[href^="data:image/svg+xml"]').waitFor({ state: 'attached' });
        assert.equal(await disk.locator('.sbn-viewer-status').innerText(), '1 view · 2 elements');
        assert.deepEqual(read, [], 'nothing else is read from the disk or the network');
        assert.deepEqual(failures, []);
    } finally { await context.close(); }
});

test('VW01: opening checks the structure once, and drawing again does not check', async () => {
    const result = await page.evaluate(async () => {
        const { createComputeExecutor } = await import('/modules/execution/src/compute.js');
        const local = createComputeExecutor(T.api.createNativeRuntimeOptions()), jobs = [];
        const executor = { async run(request, task) { jobs.push([request.kind, request.payload.options?.level].filter(Boolean).join(' ')); return local.run(request, task); }, destroy() { local.destroy(); } };
        const f = T.mount({ runtime: T.runtime({ executor }) });
        await T.open(f, 'erd Sales\n    Customer\n');
        const opening = jobs.splice(0);
        await f.handle.refresh(); f.viewer.setPreview({ 'text.color': '#aa1100' }); await f.handle.whenRendered();
        const drawing = jobs.splice(0);
        await T.edit(f, text => text + '    Order\n');
        return { opening, drawing, receiving: jobs };
    });
    assert.deepEqual(result.opening, ['decode', 'verify structural']);
    assert.deepEqual(result.drawing, []);
    assert.deepEqual(result.receiving, ['decode', 'verify structural']);
});

test('VW02: among 100 placed views only the four in sight are mounted, and an off-screen link opens its view', { timeout: 60000 }, async () => {
    const result = await page.evaluate(async () => {
        let text = '';
        for (let v = 0; v < 100; v++) for (let i = 0; i < 2; i++) text += `element E${v}_${i} as object : Item ${v}.${i}\n`;
        text += 'connect E0_0 to E99_0 as assoc\n    with\n        id far\n        title "far"\n';
        for (let v = 0; v < 100; v++) text += `view V${v} as sbn@1 : View ${v}\n    with\n        id v${v}\n${v ? '' : '        selection\n            continuations show\n'}    use E${v}_0\n    use E${v}_1\n${v ? '' : '    use far\n        with\n            route\n                continue V99\n'}`;
        const decoded = T.runtime(), first = await decoded.open(T.sources(text));
        if (!first.snapshot) throw Error(JSON.stringify(first.diagnostics));
        // The views stand on a grid of ten by ten.
        const input = structuredClone(first.snapshot), at = {};
        for (const placement of input.normalized.files[0].document.placements) {
            const v = Number(placement.target.id.slice(1));
            placement.position = at[placement.target.id] = { x: v % 10 * 1600, y: Math.floor(v / 10) * 900 };
            placement.size = { width: 1300, height: 600 };
        }
        decoded.destroy();
        const f = T.mount(); await T.open(f, input);
        const scene = f.handle.scene(), model = f.runtime.snapshot(), frozen = JSON.stringify(scene.items.map(item => [item.occurrence, item.bounds]));
        const owner = new Map(scene.entries.map(entry => [entry.item.occurrence, entry.view.ref.id]));
        const mounted = () => [...new Set(T.groups(f).map(group => owner.get(group.getAttribute('data-occurrence'))))].sort();
        const frames = scene.entries.filter(entry => entry.definition.owner === 'view').every(entry => { const p = at[entry.view.ref.id], b = entry.item.bounds; return p.x === b.x && p.y === b.y; });
        f.viewer.setViewport({ bounds: { x: 0, y: 0, width: 2900, height: 1500 }, zoom: 1 });
        const four = mounted(), camera = f.handle.viewport();
        const link = scene.entries.find(entry => entry.continueTo), group = T.group(f, link.item.occurrence), key = group.getAttribute('data-occurrence');
        group.dispatchEvent(new MouseEvent('dblclick', { bubbles: true })); await f.handle.whenRendered(); await new Promise(done => setTimeout(done));
        const opened = { view: f.handle.expanded()?.id, mounted: mounted() };
        await f.viewer.navigate({ kind: 'restore' });
        return {
            views: scene.views.length, frames, four, opened, restored: JSON.stringify(f.handle.viewport()) === JSON.stringify(camera), expanded: f.handle.expanded() ?? null,
            again: mounted(), sameLink: T.group(f, key)?.getAttribute('data-ref') === JSON.stringify(link.definition.ref),
            sameModel: f.runtime.snapshot() === model, sameScene: frozen === JSON.stringify(f.handle.scene().items.map(item => [item.occurrence, item.bounds])),
        };
    });
    assert.equal(result.views, 100); assert.equal(result.frames, true, 'every view stands where it was placed');
    assert.deepEqual(result.four, ['v0', 'v1', 'v10', 'v11']);
    assert.equal(result.opened.view, 'v99'); assert.ok(result.opened.mounted.includes('v99')); assert.ok(!result.opened.mounted.includes('v0'));
    assert.equal(result.restored, true); assert.equal(result.expanded, null); assert.deepEqual(result.again, result.four);
    assert.equal(result.sameLink, true); assert.equal(result.sameModel, true); assert.equal(result.sameScene, true);
});

test('VW03: equal names and titles in two included files stay separate, and only the first file sets the workarea', async () => {
    const result = await page.evaluate(async () => {
        const shared = (id, colour) => T.file(id, `workarea Own as sbn\n    with\n        background.color "${colour}"\nelement Customer as object : Client\n`);
        const main = head => `include "a.sbnd"\ninclude "b.sbnd"\n${head}view Both as sbn@1 : Both\n    use "a.sbnd"::Customer\n    use "b.sbnd"::Customer\n    connect "a.sbnd"::Customer to "b.sbnd"::Customer as assoc\n`;
        const f = T.mount(), paper = [];
        for (const head of ['', 'workarea Main as sbn\n    with\n        background.color "#fedcba"\n']) {
            await T.open(f, T.sources(main(head), shared('a.sbnd', '#ff0000'), shared('b.sbnd', '#00ff00')));
            paper.push(getComputedStyle(f.handle.stage).backgroundColor);
        }
        const scene = f.handle.scene(), clients = scene.entries.filter(entry => entry.definition.record.name === 'Customer');
        const ends = scene.entries.find(entry => entry.definition.record.endpoints).definition.record.endpoints.map(end => end.definition.file);
        const buttons = [...f.host.querySelectorAll('.sbn-viewer-outline button[data-ref]')].filter(button => button.textContent === 'Client');
        const chosen = [];
        for (const button of buttons) { button.click(); chosen.push([f.handle.selected().file, (await f.viewer.inspect(f.handle.selected())).target.file, f.handle.surface.querySelectorAll('[data-selected=true]').length]); }
        return { paper, root: f.runtime.snapshot().rootFile, files: clients.map(entry => entry.definition.ref.file), titles: clients.map(entry => entry.definition.record.title), occurrences: new Set(clients.map(entry => entry.item.occurrence)).size, ends, hints: buttons.map(button => button.title.split(' ')[0]), chosen };
    });
    assert.deepEqual(result.paper, ['rgb(242, 244, 247)', 'rgb(254, 220, 186)'], 'an included workarea is never active');
    assert.equal(result.root, 'main.sbnd');
    assert.deepEqual(result.files, ['a.sbnd', 'b.sbnd']); assert.deepEqual(result.titles, ['Client', 'Client']); assert.equal(result.occurrences, 2);
    assert.deepEqual(result.ends, ['a.sbnd', 'b.sbnd']); assert.deepEqual(result.hints, ['a.sbnd', 'b.sbnd']);
    assert.deepEqual(result.chosen, [['a.sbnd', 'a.sbnd', 1], ['b.sbnd', 'b.sbnd', 1]]);
});

test('VW04: unnamed, title-only, free-form and structured entities are shown together', async () => {
    const result = await page.evaluate(async () => {
        const f = T.mount();
        await T.open(f, 'erd Board\n    element as entity\n    element as entity : Only a title\n    Free\n        draft fields\n            identifier to discuss\n    Structured\n        data\n            field.type\n            id.int\n');
        return { items: f.handle.scene().entries.filter(entry => entry.definition.owner !== 'view').map(entry => ({ name: entry.definition.record.name ?? null, body: entry.effective.body, words: T.words(entry), mounted: !!T.group(f, entry.item.occurrence) })), complete: f.handle.scene().coverage.complete };
    });
    assert.equal(result.complete, true); assert.deepEqual(result.items.map(item => item.name), [null, null, 'Free', 'Structured']);
    assert.deepEqual(result.items.map(item => item.body), ['title', 'title', 'draft', 'columns']); assert.ok(result.items.every(item => item.mounted));
    assert.ok(result.items[1].words.includes('Only a title')); assert.ok(result.items[2].words.includes('identifier to discuss')); assert.ok(result.items[3].words.includes('id'));
});

test('VW04: status, style, shown details and body mode change one at a time', async () => {
    const result = await page.evaluate(async () => {
        const f = T.mount(), looks = {};
        const source = ({ state = 'draft', extra = '' }) => `erd Board\n    Customer : Customer\n        with\n            design.state ${state}\n${extra}        draft fields\n            loose idea\n        data\n            field.type\n            id.int\n`;
        for (const [name, options] of Object.entries({ plain: {}, status: { state: 'in-progress' }, style: { extra: '            font mono\n' }, details: { extra: '            column_visibility\n                type shown\n' }, body: { extra: '            body draft\n' } })) {
            await T.open(f, source(options));
            const entry = T.entry(f, 'Customer'), words = T.words(entry);
            looks[name] = { status: entry.item.primitives.flatMap(part => part.paint?.['sbn-design-status'] ?? []).join(), style: entry.effective.style.font, details: words.includes('int'), body: words.includes('loose idea') ? 'draft' : words.includes('id') ? 'columns' : 'title' };
        }
        return looks;
    });
    const plain = { status: 'draft', style: 'sans', details: false, body: 'columns' };
    assert.deepEqual(result, { plain, status: { ...plain, status: 'in-progress' }, style: { ...plain, style: 'mono' }, details: { ...plain, details: true }, body: { ...plain, body: 'draft' } });
});

test('VW05: two appearances share content, keep their own settings, and the chosen one stays chosen while out of sight', async () => {
    const result = await page.evaluate(async () => {
        const f = T.mount();
        await T.open(f, 'element Customer as entity : Customer\n    data\n        field.type\n        id.int\nview Main as sbn@1 : Main\n    use Customer named Left\n        with\n            position.x 20\n            position.y 80\n            body columns\n    use Customer named Right\n        with\n            position.x 4000\n            position.y 80\n            body title\n');
        const pair = () => f.handle.scene().entries.filter(entry => entry.definition.record.name === 'Customer');
        const look = () => pair().map(entry => ({ body: entry.effective.body, title: T.words(entry).includes(entry.definition.record.title), rows: T.words(entry).includes('id') }));
        const [, right] = pair().map(entry => entry.item.occurrence), near = { bounds: { x: 3800, y: 0, width: 900, height: 500 }, zoom: 1 }, away = { bounds: { x: 0, y: 0, width: 900, height: 500 }, zoom: 1 };
        f.viewer.setViewport(near); T.group(f, right).dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
        const drawn = T.group(f, right).textContent;
        f.viewer.setViewport(away); const hidden = { mounted: !!T.group(f, right), chosen: f.handle.selectedEntry().item.occurrence === right, marked: f.handle.surface.querySelectorAll('[data-selected=true]').length };
        f.viewer.setViewport(near); const back = { same: T.group(f, right).textContent === drawn, marked: T.group(f, right).getAttribute('data-selected') };
        const before = look(); await T.edit(f, text => text.replace('entity : Customer', 'entity : Client'));
        return { before, after: look(), titles: pair().map(entry => entry.definition.record.title), hidden, back, chosen: f.handle.selectedEntry().item.occurrence === right };
    });
    assert.deepEqual(result.before, [{ body: 'columns', title: true, rows: true }, { body: 'title', title: true, rows: false }]);
    assert.deepEqual(result.after, result.before); assert.deepEqual(result.titles, ['Client', 'Client']);
    assert.deepEqual(result.hidden, { mounted: false, chosen: true, marked: 0 }); assert.deepEqual(result.back, { same: true, marked: 'true' }); assert.equal(result.chosen, true);
});

test('VW06: replacements with a new column and keyed updates in order show every row with one revision vector', async () => {
    const result = await page.evaluate(async live => {
        const f = T.mount(); await T.open(f, live);
        const frames = []; f.viewer.subscribe(event => { if (event.kind === 'ready') frames.push({ feed: event.revision.data.feed, words: T.words(T.entry(f, 'Customer')) }); });
        const good = async data => { const r = await T.update(f, { data: [data] }); if (r.diagnostics.length) throw Error(JSON.stringify(r.diagnostics)); };
        await good({ kind: 'replace', source: 'feed', next: 'd1', schema: [{ id: 'id' }, { id: 'value' }], rows: [[1, 'One'], [2, 'Two']] });
        await good({ kind: 'replace', source: 'feed', next: 'd2', schema: [{ id: 'id' }, { id: 'value' }, { id: 'region' }], rows: [[1, 'One', 'North'], [2, 'Two', 'South']] });
        const keyed = (base, next, key, value) => ({ kind: 'keyed', source: 'feed', base, next, operations: [{ op: 'upsert', key: String(key), row: [key, value, 'East'] }] });
        await good(keyed('d2', 'd3', 3, 'Three')); await good(keyed('d3', 'd4', 4, 'Four'));
        // Two updates sent at once: each is either applied or refused with an error, and a refused one can be sent again.
        const base = f.runtime.snapshot().revision, five = keyed('d4', 'd5', 5, 'Five'), six = keyed('d5', 'd6', 6, 'Six'), silent = [];
        for (const r of await Promise.all([T.update(f, { data: [five] }, base), T.update(f, { data: [six] }, base)]))
            if (!r.diagnostics.some(d => d.severity === 'error') && !(r.snapshot.revision.data.feed > 'd4')) silent.push(r);
        if (f.runtime.snapshot().revision.data.feed === 'd4') await good(five);
        if (f.runtime.snapshot().revision.data.feed === 'd5') await good(six);
        return { frames, silent: silent.length, controls: f.handle.stage.querySelectorAll('input,textarea,select,[contenteditable]').length, designer: f.host.querySelectorAll('[data-sbn-designer]').length, api: Object.keys(f.viewer).sort(), source: f.runtime.sources().files[0].text === live };
    }, live);
    const at = revision => result.frames.filter(frame => frame.feed === revision).at(-1)?.words ?? [];
    assert.ok(at('d1').includes('Two') && !at('d1').includes('region')); assert.ok(at('d2').includes('region') && at('d2').includes('South'));
    assert.ok(at('d3').includes('Three') && !at('d3').includes('Four')); assert.ok(at('d4').includes('Four'));
    for (const word of ['One', 'Two', 'Three', 'Four', 'Five', 'Six']) assert.ok(at('d6').includes(word), word);
    assert.equal(result.silent, 0, 'no update disappears without an error');
    assert.equal(result.controls, 0); assert.equal(result.designer, 0); assert.equal(result.source, true);
    assert.deepEqual(result.api, ['capture', 'destroy', 'inspect', 'navigate', 'open', 'setPreview', 'setReaderTheme', 'setViewport', 'subscribe']);
});

test('VW07: new data marks an accepted view as needing a new check, and an older check result does not clear the mark', async () => {
    const result = await page.evaluate(async live => {
        const { createComputeExecutor } = await import('/modules/execution/src/compute.js');
        const local = createComputeExecutor(T.api.createNativeRuntimeOptions()); let hold = false, release;
        const executor = { async run(request, task) { const value = await local.run(request, task); if (hold && request.kind === 'verify') { hold = false; await new Promise(done => { release = done; }); } return value; }, destroy() { local.destroy(); } };
        const f = T.mount({ runtime: T.runtime({ executor }) }); await T.open(f, live);
        const rows = (next, value) => ({ data: [{ kind: 'replace', source: 'feed', next, schema: [{ id: 'id' }, { id: 'value' }], rows: [[1, value]] }] });
        await T.update(f, rows('d1', 'One'));
        const accepted = structuredClone(f.runtime.snapshot()), view = accepted.normalized.files[0].document.views[0];
        view.design = { state: 'accepted' }; view.acceptance = { at: '2026-10-23T12:00:00Z', by: 'tester', semantic_digest: accepted.semanticFingerprint };
        await T.open(f, accepted);
        const look = () => { const record = T.entry(f, 'Board').definition.record; return { state: record.design.state, acceptance: JSON.stringify(record.acceptance) === JSON.stringify(view.acceptance), marked: f.handle.diagnostics().filter(d => d.code === 'runtime.acceptance-stale').map(d => d.target.id === view.id), said: /requires fresh verification/.test(T.status(f)) }; };
        const start = look(); hold = true;
        const job = f.runtime.verifier.verifyModel(f.runtime.snapshot(), { scope: { kind: 'workarea' }, purpose: 'design', level: 'review' });
        while (!release) await new Promise(done => setTimeout(done, 1));
        await T.update(f, rows('d2', 'Two')); const waiting = look();
        release(); const report = await job; await f.handle.refresh();
        return { start, waiting, after: look(), report: [report.outcome, report.revision.data.feed], shown: T.words(T.entry(f, 'Customer')).includes('Two') };
    }, live);
    assert.deepEqual(result.start, { state: 'accepted', acceptance: true, marked: [], said: false });
    assert.deepEqual(result.waiting, { state: 'accepted', acceptance: true, marked: [true], said: true });
    assert.deepEqual(result.report, ['valid', 'd1'], 'the older result is good, but for the older data'); assert.deepEqual(result.after, result.waiting); assert.equal(result.shown, true);
});

test('VW08: an unknown profile is named and kept, and installing its pack draws it without opening again', async () => {
    const result = await page.evaluate(async text => {
        const f = T.mount(); await T.open(f, text);
        const words = () => [...f.handle.surface.querySelectorAll('text')].map(item => item.textContent);
        const model = f.runtime.snapshot(), before = { words: words(), missing: f.handle.scene().coverage.unavailable, said: T.status(f), capture: (await T.capture(f)).reason };
        const inspected = (await f.viewer.inspect(f.handle.scene().views[0].ref)).properties.find(item => item.path === 'profile').effective;
        await import('/modules/profiles/src/shards/charts-relationships.js'); await import('/modules/standalone/src/shards/charts-relationships.js');
        const { loadedProfilePacks } = await import('/modules/profiles/src/family-packs.js'), pack = loadedProfilePacks().find(item => item.manifest.profiles.includes('chart.arc@1'));
        let refused = ''; try { f.runtime.registry.install({ ...pack, manifest: { ...pack.manifest, languages: ['another'] } }); } catch (error) { refused = error.message; }
        await f.handle.refresh(); const still = f.handle.scene().coverage.complete;
        f.runtime.registry.install(pack); await f.handle.whenRendered();
        return { before, inspected, refused, still, words: words(), complete: f.handle.scene().coverage.complete, left: f.handle.diagnostics().length, profile: f.handle.scene().views[0].record.profile, sameModel: f.runtime.snapshot() === model, sameSource: f.runtime.sources().files[0].text === text, capture: (await T.capture(f)).ok };
    }, profileSource('chart.arc@1', language));
    assert.ok(result.before.words.includes('Unsupported profile: chart.arc@1')); assert.ok(!result.before.words.includes('root.A')); assert.deepEqual(result.before.missing, ['profile:chart.arc@1']);
    assert.match(result.before.said, /chart\.arc@1/); assert.equal(result.before.capture, 'incomplete'); assert.equal(result.inspected, 'chart.arc@1');
    assert.match(result.refused, /Unsupported pack contract/); assert.equal(result.still, false);
    assert.equal(result.complete, true); assert.equal(result.left, 0); assert.ok(result.words.includes('root.A')); assert.ok(!result.words.some(word => word.startsWith('Unsupported')));
    assert.equal(result.profile, 'chart.arc@1'); assert.equal(result.sameModel, true); assert.equal(result.sameSource, true); assert.equal(result.capture, true);
});

test('VW09: the keyboard finds an entity that is out of sight and reads its cut cell and hidden field in full', async () => {
    const long = 'A very long comment that cannot fit in the narrow box and is not drawn in full';
    await page.evaluate(async long => {
        const f = window.f = T.mount();
        await T.open(f, `element Near as object : Near\nelement Far as entity : Far entity\n    data\n        field.type.comment\n        id."${long}"."hidden words"\nview Main as sbn@1 : Main\n    use Near\n    use Far named There\n        with\n            position.x 9000\n            position.y 9000\n            size\n                width 200\n                height 120\n            column_visibility\n                type shown\n                comment hidden\n`);
        f.viewer.setViewport({ bounds: { x: 0, y: 0, width: 900, height: 500 }, zoom: 1 });
        window.far = T.entry(f, 'Far').item.occurrence;
        // Away again, so that the details are read while the entity has no drawing.
        window.away = () => f.viewer.setViewport({ bounds: { x: 0, y: 0, width: 900, height: 500 }, zoom: 1 });
    }, long);
    const mounted = () => page.evaluate(() => !!T.group(f, far));
    assert.equal(await mounted(), false);
    const drawn = await page.evaluate(() => T.words(T.entry(f, 'Far'))); assert.ok(!drawn.includes(long) && drawn.some(word => word.includes('…')), JSON.stringify(drawn)); assert.ok(!drawn.join(' ').includes('hidden words'));
    const search = page.locator('.sbn-viewer-outline input[type=search]'); await search.focus(); await page.keyboard.type('far ent');
    for (let i = 0; i < 12 && await page.evaluate(() => document.activeElement.textContent) !== 'Far entity'; i++) await page.keyboard.press('Tab');
    assert.equal(await page.evaluate(() => document.activeElement.textContent), 'Far entity'); await page.keyboard.press('Enter');
    await page.waitForFunction(() => !!T.group(f, far)); assert.equal(await page.evaluate(() => f.handle.selected().id === T.entry(f, 'Far').definition.ref.id), true);
    await page.evaluate(() => away()); assert.equal(await mounted(), false);
    await page.getByRole('button', { name: 'Item details', exact: true }).focus(); await page.keyboard.press('Enter');
    const details = page.locator('.sbn-viewer-inspector'); await details.locator('summary').focus(); await page.keyboard.press('Enter');
    const read = await details.innerText(); assert.ok(read.includes(long)); assert.ok(read.includes('hidden words')); assert.equal(await mounted(), false);
});

test('VW09: a focused item on the canvas keeps the keyboard focus when its text changes', async () => {
    const result = await page.evaluate(async () => {
        const f = T.mount(); await T.open(f, 'erd Sales\n    Customer : Before\n');
        const group = T.group(f, T.entry(f, 'Customer').item.occurrence); group.focus();
        await T.edit(f, text => text.replace('Before', 'After'));
        return { focus: document.activeElement === group, label: group.getAttribute('aria-label') };
    });
    assert.deepEqual(result, { focus: true, label: 'After' });
});

test('VW10: a capture holds the whole document while the screen shows a corner, and a missing format is refused', async () => {
    const result = await page.evaluate(async () => {
        const f = T.mount(); await T.open(f, 'erd Sales\n    Customer\n    Order\n    connect Customer to Order as assoc\nerd Two\n    Far\n');
        f.viewer.setViewport({ bounds: { x: 0, y: 0, width: 40, height: 30 }, zoom: 1 });
        const scene = f.handle.scene(), whole = await T.capture(f), svg = T.parse(await T.text(whole)), refused = [];
        for (const format of ['pdf', 'docx', 'odt']) { const r = await T.capture(f, { format }); refused.push([r.ok, r.reason, 'artifacts' in r, r.diagnostics[0].message.includes(format)]); }
        return {
            captured: [...svg.querySelectorAll('[data-occurrence]')].map(item => item.getAttribute('data-occurrence')).sort(), all: scene.items.map(item => item.occurrence).sort(), onScreen: T.groups(f).length,
            box: svg.documentElement.getAttribute('viewBox').split(' ').map(Number), bounds: Object.values(scene.bounds), viewport: T.parse(await T.text(await T.capture(f, { extent: 'viewport' }))).documentElement.getAttribute('viewBox'),
            manifest: whole.manifest.revision, revision: f.runtime.snapshot().revision, versions: [whole.manifest.versions.language, whole.manifest.versions.defaults], complete: whole.manifest.coverage.complete, scope: whole.manifest.coverage.scope, refused,
        };
    });
    assert.ok(result.onScreen < result.all.length); assert.deepEqual(result.captured, result.all); assert.deepEqual(result.box, result.bounds); assert.equal(result.viewport, '0 0 40 30');
    assert.deepEqual(result.manifest, result.revision); assert.deepEqual(result.versions, ['sbnd_v1.00', 'sbnd_v1.00']); assert.equal(result.complete, true); assert.deepEqual(result.scope, { kind: 'workarea' });
    assert.deepEqual(result.refused, Array(3).fill([false, 'unsupported', false, true]));
});

test('VW11: viewers on one runtime have their own camera, other packs stay in their runtime, and closing one leaves the others', async () => {
    const result = await page.evaluate(async text => {
        const host = () => { const box = document.createElement('div'); box.style.cssText = 'height:400px;width:600px'; document.body.append(box); return box; };
        const paragraph = document.createElement('p'); paragraph.textContent = 'host'; document.body.append(paragraph);
        const look = () => { const style = getComputedStyle(paragraph); return [style.fontFamily, style.fontSize, style.color, style.margin, style.backgroundColor]; }, plain = look();
        const shared = T.runtime(), a = T.mount({ runtime: shared, host: host() }), b = T.mount({ runtime: shared, host: host() });
        await T.open(a, text); await b.handle.whenRendered();
        const camera = JSON.stringify(b.handle.viewport()); a.viewer.setViewport({ bounds: { x: 5, y: 6, width: 70, height: 80 }, zoom: 2 }); a.handle.select(a.handle.scene().views[0].ref);
        a.viewer.setPreview({ 'text.color': '#aa1100' }); await a.handle.whenRendered(); await b.handle.whenRendered();
        const own = { camera: JSON.stringify(b.handle.viewport()) === camera, selection: b.handle.selected() ?? null, preview: [a, b].map(f => f.handle.surface.outerHTML.includes('#aa1100')) };
        await import('/modules/profiles/src/shards/charts-relationships.js'); await import('/modules/standalone/src/shards/charts-relationships.js');
        const { loadedProfilePacks } = await import('/modules/profiles/src/family-packs.js'), other = T.runtime(); other.registry.install(loadedProfilePacks().find(pack => pack.manifest.profiles.includes('chart.arc@1')));
        const c = T.mount({ runtime: other, host: host() }); await T.open(c, text); a.viewer.setPreview(); await a.handle.whenRendered(); await a.handle.refresh();
        const packs = { c: c.handle.scene().coverage.complete, a: a.handle.scene().coverage.unavailable, shared: shared.registry.describe().map(pack => pack.id) };
        a.viewer.destroy(); await T.update(b, { sources: [T.file('main.sbnd', 'erd Later\n    Thing\n', '2')] });
        const alive = { b: !!T.entry(b, 'Thing') && (await T.capture(b)).ok, c: (await T.capture(c)).ok }; c.viewer.destroy(); other.destroy();
        return { own, packs, alive, last: (await T.capture(b)).ok, host: JSON.stringify(look()) === JSON.stringify(plain) };
    }, profileSource('chart.arc@1', language));
    assert.deepEqual(result.own, { camera: true, selection: null, preview: [true, false] });
    assert.deepEqual(result.packs, { c: true, a: ['profile:chart.arc@1'], shared: ['sbn-native'] });
    assert.deepEqual(result.alive, { b: true, c: true }); assert.equal(result.last, true); assert.equal(result.host, true, 'the host page keeps its own look');
});

test('VW12: reading, previewing and capturing change nothing, and closing twice releases everything', async () => {
    const result = await page.evaluate(async () => {
        // Count what the viewer registers on things that outlive it.
        const held = new Map(), add = EventTarget.prototype.addEventListener, remove = EventTarget.prototype.removeEventListener, name = (type, o) => type + (typeof o === 'boolean' ? o : !!o?.capture);
        EventTarget.prototype.addEventListener = function (type, listener, o) { if (listener) { const of = held.get(this) ?? held.set(this, new Map()).get(this), key = name(type, o); (of.get(key) ?? of.set(key, new Set()).get(key)).add(listener); } return add.call(this, type, listener, o); };
        EventTarget.prototype.removeEventListener = function (type, listener, o) { held.get(this)?.get(name(type, o))?.delete(listener); return remove.call(this, type, listener, o); };
        const listeners = () => [...held].filter(([target]) => !(target instanceof Node) || target.isConnected || target === document).flatMap(([, of]) => [...of.values()]).reduce((sum, set) => sum + set.size, 0);
        const observers = new Set(); for (const kind of ['ResizeObserver', 'MutationObserver', 'IntersectionObserver']) window[kind] = class extends window[kind] { observe(...a) { observers.add(this); return super.observe(...a); } disconnect() { observers.delete(this); return super.disconnect(); } };
        const timers = new Set(), set = window.setTimeout, clear = window.clearTimeout; window.setTimeout = (run, ms, ...a) => { const id = set(() => { timers.delete(id); run(...a); }, ms); timers.add(id); return id; }; window.clearTimeout = id => { timers.delete(id); clear(id); };
        const urls = new Set(), make = URL.createObjectURL, drop = URL.revokeObjectURL; URL.createObjectURL = blob => { const url = make.call(URL, blob); urls.add(url); return url; }; URL.revokeObjectURL = url => { urls.delete(url); drop.call(URL, url); };
        const runtime = T.runtime(), subscribe = runtime.subscribe; let leases = 0; runtime.subscribe = listener => { leases++; const stop = subscribe(listener); return () => { leases--; stop(); }; };
        const count = () => ({ listeners: listeners(), observers: observers.size, timers: timers.size, urls: urls.size, leases }), before = count(), body = document.body.innerHTML;
        const text = 'erd Sales\n    with\n        design.state in-progress\n    Customer\n    Order\n    connect Customer to Order as assoc\n', f = T.mount({ runtime }); await T.open(f, text);
        const model = runtime.snapshot(), view = f.handle.scene().views[0].ref; let closed = 0; f.viewer.subscribe(event => { if (event.kind === 'disposed') closed++; });
        for (const request of [{ kind: 'fit-view', target: view }, { kind: 'expand-view', target: view }, { kind: 'restore' }, { kind: 'back' }, { kind: 'forward' }]) await f.viewer.navigate(request);
        f.handle.select(T.entry(f, 'Customer').definition.ref); [...f.host.querySelectorAll('button')].find(button => button.textContent === 'Item details').click();
        f.handle.surface.dispatchEvent(new WheelEvent('wheel', { deltaY: 5, bubbles: true, cancelable: true })); f.viewer.setPreview({ 'text.color': '#aa1100' }); await f.handle.whenRendered();
        const captures = [(await T.capture(f)).ok, (await T.capture(f, { format: 'png' })).ok];
        // Turned again right before counting: the timer of the first turn has run out by now on a slow computer.
        f.handle.surface.dispatchEvent(new WheelEvent('wheel', { deltaY: 5, bubbles: true, cancelable: true })); const used = count();
        const same = runtime.snapshot() === model && runtime.sources().files[0].text === text, state = T.entry(f, 'Sales').definition.record.design.state;
        f.viewer.destroy(); f.viewer.destroy(); let refused = ''; try { f.viewer.setViewport(f); } catch (error) { refused = error.message; }
        return { before, used, after: count(), same, state, captures, closed, refused, body: document.body.innerHTML === body, runtime: runtime.snapshot() === model };
    });
    assert.deepEqual(result.captures, [true, true]); assert.equal(result.same, true); assert.equal(result.state, 'in-progress');
    for (const kind of ['listeners', 'observers', 'timers', 'leases']) assert.ok(result.used[kind] > result.before[kind], 'the test sees the ' + kind);
    assert.deepEqual(result.after, result.before); assert.equal(result.closed, 1); assert.match(result.refused, /destroyed/); assert.equal(result.body, true); assert.equal(result.runtime, true, 'the shared runtime stays open');
});

test('SH05: a stylesheet font changes measured sizes, an explicit file font wins, and a late font is measured again', async () => {
    const font = (await readFile(join(root, 'project/tests/sbn/fixtures/fonts/DejaVuSans.ttf'))).toString('base64');
    const result = await page.evaluate(async font => {
        const css = (name, revision) => T.file('t.css', `.method-sbn.role-object { --sbn-style-font: "${name}"; }`, revision), f = T.mount();
        await T.open(f, T.sources('style "t.css"\nelement Plain as object : A fairly long descriptive title\nelement Fixed as object : A fairly long descriptive title\n    with\n        font serif\nview Main as sbn@1 : Main\n    use Plain\n    use Fixed\n', css('mono', '1')));
        const look = () => Object.fromEntries(['Plain', 'Fixed'].map(name => { const entry = T.entry(f, name); return [name, { font: entry.effective.style.font, width: entry.item.bounds.width }]; }));
        const mono = look(); await T.update(f, { sources: [css('serif', '2')] }); const serif = look(); await T.update(f, { sources: [css('Late Face', '3')] }); const waiting = look(), generation = (await T.capture(f)).manifest.fontGeneration;
        await T.view.installFontResources(document, [{ family: 'Late Face', dataURL: 'data:font/ttf;base64,' + font }]); await new Promise(done => setTimeout(done, 50)); await f.handle.whenRendered();
        const context = document.createElement('canvas').getContext('2d'); context.font = '16px "Late Face"';
        return { mono, serif, waiting, arrived: look(), generation: [generation, (await T.capture(f)).manifest.fontGeneration] };
    }, font);
    assert.deepEqual([result.mono, result.serif, result.waiting, result.arrived].map(look => look.Plain.font), ['mono', 'serif', 'Late Face', 'Late Face']);
    assert.notEqual(result.mono.Plain.width, result.serif.Plain.width); assert.notEqual(result.waiting.Plain.width, result.arrived.Plain.width);
    for (const look of [result.serif, result.waiting, result.arrived]) assert.deepEqual(look.Fixed, result.mono.Fixed);
    assert.equal(result.mono.Fixed.font, 'serif'); assert.notEqual(result.generation[0], result.generation[1]);
});

test('SH06: scripts, unsafe links and remote addresses in a document stay text or are refused', async () => {
    const result = await page.evaluate(async () => {
        window.ran = 0;
        const payload = '<img src=x onerror="window.ran=1"><scr' + 'ipt>window.ran=2</scr' + 'ipt>', bad = 'https://evil.invalid/';
        const f = T.mount(); await T.open(f, `asset Pic as resource from "${bad}a.png"\n    with\n        media_type "image/png"\nelement Art as object\n    with\n        symbol.image Pic\nelement Note as note : Note\n    notes Detail : ##Detail\n        [run](javascript:window.ran=3) ![i](${bad}i.png) ${payload}\n    draft text\n        ${payload} [run](javascript:window.ran=4) ![q](${bad}q.png)\nview Main as sbn@1 : Main\n    use Art\n    use Note\n`);
        f.handle.select(T.entry(f, 'Note').definition.ref); [...f.host.querySelectorAll('button')].find(button => button.textContent === 'Item details').click(); await new Promise(done => setTimeout(done, 100));
        const active = 'script,img,iframe,object,embed,foreignObject,a', screen = f.host.querySelectorAll(active).length, shown = T.words(T.entry(f, 'Note')).join(' ').includes('<img');
        const capture = await T.capture(f, { partial: 'label' }), svg = T.parse(await T.text(capture));
        const attributes = [...svg.querySelectorAll('*')].flatMap(item => [...item.attributes]).filter(item => /^on/i.test(item.name) || /javascript:|evil\.invalid/.test(item.value)).length;
        const g = T.mount(), remote = await g.viewer.open(T.sources(`include "${bad}inc.sbnd"\nerd Main\n    Customer\n`));
        const h = T.mount(); await T.open(h, T.sources('style "t.css"\nerd Main\n    Customer\n', T.file('t.css', `@import url("${bad}x.css");\n.method-sbn.role-entity { background-image: url(${bad}b.png); }`)));
        return { ran: window.ran, screen, shown, exported: svg.querySelectorAll(active).length, attributes, missing: f.handle.diagnostics().map(d => d.code), remote: [!!remote.snapshot, remote.diagnostics.map(d => d.code)], css: h.handle.diagnostics().map(d => d.code), address: h.handle.surface.outerHTML.includes('evil.invalid') };
    });
    assert.equal(result.ran, 0); assert.equal(result.screen, 0); assert.equal(result.shown, true, 'the payload is drawn as text'); assert.equal(result.exported, 0); assert.equal(result.attributes, 0);
    assert.ok(result.missing.includes('asset-unavailable')); assert.equal(result.remote[0], false); assert.ok(result.remote[1].includes('SBN-INCLUDE-PATH')); assert.ok(result.css.includes('SBN-CSS')); assert.equal(result.address, false);
    assert.deepEqual(requests, []);
});

test('SH07: includes and pictures come only from the supplied files, and what is missing is named', async () => {
    const result = await page.evaluate(async () => {
        const reads = [], f = T.mount({ assets: { async read(id) { reads.push(id); throw Error('not supplied'); } } });
        const text = 'include "parts/shared.sbnd"\ninclude "gone.sbnd"\nview Main as sbn@1 : Main\n    use "parts/shared.sbnd"::Art\n';
        const opened = await T.open(f, T.sources(text, T.file('parts/shared.sbnd', 'asset Pic as resource from "pic.svg"\nelement Art as object : Art\n    with\n        symbol.image Pic\n')));
        const rejected = await T.capture(f);
        return { identity: T.entry(f, 'Art').definition.ref.file, asked: reads.map(id => JSON.parse(id)[0]), complete: opened.coverage.complete, unavailable: opened.coverage.unavailable, said: T.status(f), codes: f.handle.diagnostics().map(d => d.code), rejected: rejected.reason };
    });
    assert.equal(result.identity, 'parts/shared.sbnd'); assert.deepEqual(result.asked, ['parts/shared.sbnd']);
    assert.equal(result.complete, false); assert.match(result.unavailable.join(), /gone\.sbnd/); assert.match(result.said, /Partial display: .*gone\.sbnd/); assert.ok(result.codes.includes('asset-unavailable')); assert.equal(result.rejected, 'incomplete');
    assert.deepEqual(requests, []);
});

test('SH08: captures of old content or with a missing picture are refused or labelled, as asked', async () => {
    const downloads = []; const listen = download => downloads.push(download.suggestedFilename()); page.on('download', listen);
    try {
        const result = await page.evaluate(async () => {
            const f = T.mount(); await T.open(f, 'asset Pic as resource from "pic.svg"\nelement Art as object : Art\n    with\n        symbol.image Pic\nview Main as sbn@1 : Main\n    use Art\n');
            const brief = r => ({ ok: r.ok, reason: r.reason ?? null, missing: r.manifest?.coverage.unavailable.length ?? null, complete: r.manifest?.coverage.complete ?? null, warnings: r.manifest?.warnings.map(w => w.code) ?? null });
            const picture = [brief(await T.capture(f)), brief(await T.capture(f, { partial: 'label' }))];
            const g = T.mount(); await T.open(g, 'erd Sales\n    Customer\n'); const good = g.runtime.snapshot().revision;
            await T.edit(g, () => 'erd "unfinished\n');
            const labelled = await T.capture(g, { stale: 'label' }), corner = await T.capture(g, { stale: 'label', extent: 'viewport' });
            return { picture, old: [brief(await T.capture(g)), brief(labelled)], revision: JSON.stringify(labelled.manifest.revision) === JSON.stringify(good), corner: corner.ok, mime: labelled.artifacts.map(item => item.mime) };
        });
        assert.deepEqual(result.picture[0], { ok: false, reason: 'incomplete', missing: null, complete: null, warnings: null });
        assert.equal(result.picture[1].ok, true); assert.equal(result.picture[1].complete, false); assert.equal(result.picture[1].missing, 1); assert.ok(result.picture[1].warnings.includes('asset-unavailable'));
        assert.equal(result.old[0].reason, 'stale'); assert.equal(result.old[1].ok, true); assert.ok(result.old[1].warnings.includes('capture-stale')); assert.equal(result.revision, true, 'the manifest names the revision that is shown');
        assert.equal(result.corner, true); assert.deepEqual(result.mime, ['image/svg+xml']);
        assert.deepEqual(downloads, [], 'a capture is handed to the caller and goes nowhere else'); assert.deepEqual(requests, []);
    } finally { page.off('download', listen); }
});

test('SH11: a viewer follows revisions that a host supplies, with no collaboration part installed', async () => {
    const result = await page.evaluate(async live => {
        const f = T.mount(); await T.open(f, live);
        await T.update(f, { data: [{ kind: 'replace', source: 'feed', next: 's1', schema: [{ id: 'id' }, { id: 'value' }], rows: [[1, 'From the server']] }] });
        await T.edit(f, text => text.replace('Customer from Rows', 'Customer from Rows : Renamed by another person'));
        const entry = T.entry(f, 'Customer');
        return { words: T.words(entry).join(' '), title: entry.definition.record.title, packs: f.runtime.registry.describe().map(pack => pack.id), controls: f.handle.stage.querySelectorAll('input,textarea,select').length };
    }, live);
    assert.match(result.words, /From the server/); assert.equal(result.title, 'Renamed by another person'); assert.deepEqual(result.packs, ['sbn-native']); assert.equal(result.controls, 0); assert.deepEqual(requests, []);
});

/** The two viewer pages as built, to read what code they contain. */
const viewerPages = () => Promise.all(['sbn-viewer.html', 'complete/sbn-viewer.html'].map(async name => [name, await readFile(join(distribution, name), 'utf8')]));

test('VW12: the viewer pages do not contain the command service', async () => {
    // Messages that only the command service has. The designer page shows that the check can find them.
    const designer = await readFile(join(distribution, 'sbn-visual-designer.html'), 'utf8');
    for (const mark of ['Another command or history operation is committing', 'Authority or principal changed since preparation']) {
        assert.ok(designer.includes(mark), 'the designer page has the command service');
        for (const [name, text] of await viewerPages()) assert.ok(!text.includes(mark), name);
    }
});

test('SH11: the viewer pages contain no network or collaboration client', async () => {
    for (const [name, text] of await viewerPages())
        for (const api of ['WebSocket', 'EventSource', 'RTCPeerConnection', 'XMLHttpRequest', 'sendBeacon', 'fetch(', 'serviceWorker'])
            assert.ok(!text.includes(api), `${name} contains ${api}`);
});
