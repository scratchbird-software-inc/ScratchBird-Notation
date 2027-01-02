// Evidence for the visual designer requirements (UTIL-DS01 to UTIL-DS13 in
// standard/utilities/contracts/requirements.json) that need a real browser.
// Each name starts with the requirement it belongs to.
import {allProperties, moreAction} from './ux-test-helpers.mjs';
import test, {before, after} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {resolve, join} from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';

const root = fileURLToPath(new URL('../../../../', import.meta.url));
const distribution = process.env.SBN_SBN_DISTRIBUTION ?? resolve(root, '.work/builds/sbn-distribution');
const tool = process.env.SBN_PLAYWRIGHT_ROOT ?? resolve(root, '.work/tools/browser/node_modules/playwright');
const {chromium} = await import(pathToFileURL(join(tool, 'index.mjs')));
const url = pathToFileURL(join(distribution, 'sbn-visual-designer.html')).href;
let browser;
before(async () => {browser = await chromium.launch({headless: true});});
after(async () => {await browser?.close();});

async function newPage(t, options = {}, init) {
    const context = await browser.newContext({viewport: {width: 1440, height: 1000}, acceptDownloads: true, ...options}), errors = [];
    if (init) await context.addInitScript(init);
    const page = await context.newPage(); page.setDefaultTimeout(8000);
    page.on('pageerror', error => errors.push(error.message));
    t.after(async () => {await context.close(); assert.deepEqual(errors, []);});
    await page.goto(url); await page.waitForFunction(() => typeof window.SBN?.createViewer === 'function');
    return {page, context};
}
/** A viewer on its own runtime, with a designer unless the test attaches one itself. */
async function session(t, text, {designer = true, ...options} = {}) {
    const {page, context} = await newPage(t, options);
    await page.evaluate(async ({text, designer}) => {
        const element = document.createElement('div'); element.id = 'requirement-fixture'; element.style.cssText = 'position:fixed;inset:0;background:white;z-index:10000;padding:12px'; document.body.append(element);
        const runtime = SBN.createRuntime(SBN.createNativeRuntimeOptions()), viewer = SBN.createViewer(element, {runtime});
        const opened = await viewer.open({entry: 'main.sbnd', files: [{id: 'main.sbnd', text, revision: 'r1', encoding: 'utf-8', writable: true}]});
        if (!opened.snapshot) throw Error(JSON.stringify(opened.diagnostics));
        const authority = {authorize: async action => ({allowed: true, principal: 'reviewer', grants: [action, 'model.edit', 'lifecycle.review', 'lifecycle.accept', 'lifecycle.reopen']})};
        window.fx = {element, runtime, viewer, authority, handle: SBN.getViewerHandle(viewer), revisions: 0,
            entry: name => fx.handle.scene().entries.find(e => e.definition.record.name === name),
            // Another program adds a line to the same document.
            update: async line => {const file = runtime.sources().files[0]; const r = await runtime.ingest({base: runtime.snapshot().revision, origin: 'other-program', sources: [{...file, revision: 'other-' + Math.random(), text: file.text + line}]}); await fx.handle.whenRendered(); return r.diagnostics.filter(d => d.severity === 'error').length;}};
        runtime.subscribe(event => {if (event.kind === 'revision') fx.revisions++;});
        if (designer) fx.designer = SBN.createDesigner(viewer, {authority});
        await fx.handle.whenRendered();
    }, {text, designer});
    return {page, context, fixture: page.locator('#requirement-fixture'), source: () => page.evaluate(() => fx.runtime.sources().files[0].text),
        revisions: () => page.evaluate(() => fx.revisions),
        select: name => page.evaluate(name => {const e = fx.entry(name); fx.handle.select(e.definition.ref, e.item.occurrence);}, name)};
}
const shape = (fixture, name) => fixture.locator(`.sbn-viewer-stage [data-ref][aria-label="${name}"]`);
const middle = async locator => {const b = await locator.boundingBox(); assert.ok(b); return {x: b.x + b.width / 2, y: b.y + b.height / 2};};

test('DS01: a designer comes and goes on a filled viewer without moving the view, and leaves a working read-only viewer', async t => {
    const {page, fixture, source} = await session(t, 'erd Sales\n    Customer\n    Order\n    connect Customer to Order\n', {designer: false});
    const before = await source();
    await page.evaluate(async () => {const v = fx.handle.viewport(); fx.viewer.setViewport({...v, zoom: 1.7, bounds: {...v.bounds, x: 31, y: 17}}); await fx.handle.whenRendered();});
    const state = () => page.evaluate(() => {
        const v = fx.handle.viewport();
        return {zoom: v.zoom, x: v.bounds.x, y: v.bounds.y, revision: fx.runtime.snapshot().revision, same: fx.runtime === fx.handle.runtime, viewers: fx.element.querySelectorAll('.sbn-viewer').length,
            items: fx.handle.scene().entries.map(e => [e.item.occurrence, e.item.bounds])};
    });
    const first = await state();
    assert.deepEqual([first.zoom, first.x, first.y], [1.7, 31, 17]);
    await page.evaluate(async () => {fx.snapshot = fx.runtime.snapshot(); fx.svg = fx.element.querySelector('.sbn-viewer-stage svg'); fx.designer = SBN.createDesigner(fx.viewer, {authority: fx.authority}); await fx.handle.whenRendered();});
    assert.equal(await fixture.locator('[data-sbn-designer]').count(), 1);
    assert.deepEqual(await state(), first);
    await page.evaluate(async () => {fx.designer.destroy(); await fx.handle.whenRendered();});
    assert.deepEqual(await state(), first);
    assert.equal(await page.evaluate(() => fx.snapshot === fx.runtime.snapshot() && fx.svg === fx.element.querySelector('.sbn-viewer-stage svg')), true);

    assert.equal(await fixture.locator('[data-sbn-designer]').count(), 0);
    const at = await middle(shape(fixture, 'Customer'));
    await page.mouse.move(at.x, at.y); await page.mouse.down(); await page.mouse.move(at.x + 60, at.y + 40, {steps: 4}); await page.mouse.up();
    await page.mouse.dblclick(at.x, at.y); await page.keyboard.press('Delete'); await page.mouse.click(at.x, at.y, {button: 'right'});
    await page.waitForTimeout(200);
    assert.equal(await source(), before);
    assert.equal(await fixture.locator('.sbn-inline-rename,.sbn-designer-menu,.sbn-element-resize').count(), 0);
    await fixture.getByRole('button', {name: '+', exact: true}).click();
    assert.ok((await state()).zoom > 1.7, 'the reader can still zoom');
});

test('DS02: a first entity needs no position, shows <table> in the visible part, and drawing style and status stay apart', async t => {
    const {page, fixture, source, select} = await session(t, 'erd Sales\n');
    const sales = () => page.evaluate(() => {const e = fx.entry('Sales'); return {look: e.definition.record.style?.look, state: e.definition.record.design?.state};});
    await select('Sales');
    let dialog = await allProperties(fixture);
    await dialog.getByLabel('Setting', {exact: true}).selectOption('style.look');
    await dialog.getByRole('button', {name: 'handdrawn', exact: true}).click();
    await page.waitForFunction(() => fx.entry('Sales').definition.record.style?.look === 'handdrawn');
    await dialog.getByRole('button', {name: 'Close', exact: true}).click(); await dialog.waitFor({state: 'detached'});
    assert.deepEqual(await sales(), {look: 'handdrawn', state: undefined}, 'the drawing style writes no status: the view is still a draft');

    await fixture.getByRole('button', {name: 'Add entity', exact: true}).click();
    await fixture.getByRole('textbox', {name: 'Element name', exact: true}).press('Escape');
    const added = await page.evaluate(() => {
        const e = fx.handle.scene().entries.find(e => e.definition.owner === 'definition'), v = fx.handle.viewport(), b = e.item.hitTargets[0].bounds;
        return {role: e.definition.record.role, name: e.definition.record.name, title: e.definition.record.title, id: e.definition.ref.id,
            inside: b.x >= v.bounds.x && b.y >= v.bounds.y && b.x + b.width <= v.bounds.x + v.bounds.width / v.zoom && b.y + b.height <= v.bounds.y + v.bounds.height / v.zoom};
    });
    assert.equal(added.role, 'entity'); assert.equal(added.name, undefined); assert.equal(added.title, undefined); assert.ok(added.id);
    assert.equal(added.inside, true);
    assert.equal(await fixture.locator('.sbn-viewer-stage svg text').filter({hasText: /^<table>$/}).count(), 1);

    await select('Sales');
    await fixture.getByRole('region', {name: 'Inspector', exact: true}).getByRole('button', {name: 'Design status…', exact: true}).click();
    dialog = fixture.getByRole('dialog');
    await dialog.locator('select').selectOption('in-progress');
    await dialog.getByRole('button', {name: 'Apply', exact: true}).click(); await dialog.waitFor({state: 'detached'});
    assert.deepEqual(await sales(), {look: 'handdrawn', state: 'in-progress'}, 'the status keeps the drawing style');
    assert.match(await source(), /handdrawn/);
});

test('DS05: the details menu follows the header of the table, and a hidden column keeps its values', async t => {
    const {page, fixture, source, select} = await session(t, 'erd Sales\n    Customer\n        data\n            Name.Domain.Key.Remark\n            code.Identifier.primary.secret\n');
    const choose = async () => {await select('Customer'); await moreAction(fixture, 'Details shown'); return fixture.getByRole('dialog');};
    const offered = dialog => dialog.locator('input[data-column]').evaluateAll(list => list.map(input => input.dataset.column));
    const drawn = text => fixture.locator('.sbn-viewer-stage svg text').filter({hasText: new RegExp('^' + text + '$')}).count();
    const close = async dialog => {const action = dialog.getByRole('button', {name: 'Apply', exact: true}); await (await action.count() ? action : dialog.getByRole('button', {name: 'Close', exact: true})).click(); await dialog.waitFor({state: 'detached'}); await page.evaluate(() => fx.handle.whenRendered());};
    let dialog = await choose();
    assert.deepEqual(await offered(dialog), ['Name', 'Domain', 'Key', 'Remark']);
    for (const column of ['Name', 'Domain', 'Key']) await dialog.locator(`input[data-column="${column}"]`).check();
    await close(dialog);
    assert.deepEqual([await drawn('code'), await drawn('Identifier'), await drawn('primary'), await drawn('secret')], [1, 1, 1, 0]);
    assert.match(await source(), /code\.Identifier\.primary\.secret/);

    await page.evaluate(async () => {const file = fx.runtime.sources().files[0], start = file.text.indexOf('Name.Domain.Key.Remark');
        const p = await fx.designer.commands.prepare({kind: 'edit-source', patches: [{file: file.id, base: file.revision, start, end: start + 'Name.Domain.Key.Remark'.length, text: 'Name.Domain.Grade.Remark'}]});
        if (!p.ok || !(await fx.designer.commands.commit(p.command.id)).ok) throw Error('the header was not changed'); await fx.handle.refresh();});
    dialog = await choose();
    assert.deepEqual(await offered(dialog), ['Name', 'Domain', 'Grade', 'Remark']);
    await dialog.locator('input[data-column="Domain"]').uncheck(); await dialog.locator('input[data-column="Remark"]').check(); await close(dialog);
    assert.deepEqual([await drawn('code'), await drawn('Identifier'), await drawn('secret')], [1, 0, 1]);
    assert.match(await source(), /code\.Identifier\.primary\.secret/, 'no value was removed');
});

test('DS10: a drag is one change however often the pointer moves', async t => {
    const {page, fixture, source, revisions} = await session(t, 'erd Sales\n    Customer\n    Order\n'), before = await source();
    const at = await middle(shape(fixture, 'Customer'));
    await page.mouse.move(at.x, at.y); await page.mouse.down(); await page.mouse.move(at.x + 70, at.y + 50, {steps: 25});
    assert.equal(await fixture.locator('.sbn-designer-preview').count(), 1);
    assert.equal(await revisions(), 0, 'nothing is written while the pointer moves'); assert.equal(await source(), before);
    await page.mouse.up(); await page.waitForFunction(() => fx.runtime.sources().files[0].text.includes('position'));
    await page.waitForTimeout(200); assert.equal(await revisions(), 1);
    await fixture.getByRole('button', {name: 'Undo', exact: true}).click();
    await page.waitForFunction(text => fx.runtime.sources().files[0].text === text, before);
    assert.equal(await page.evaluate(async () => (await fx.designer.commands.undo()).ok), false, 'there was one undo step');
});

test('DS10: when the system cancels a touch, the resize preview goes and nothing is written', async t => {
    const {page, context, fixture, source, select, revisions} = await session(t, 'erd Sales\n    use Customer named Here\n        with\n            position.x 100\n            position.y 100\nelement Customer as entity\n', {hasTouch: true});
    const before = await source(), cdp = await context.newCDPSession(page);
    await select('Customer');
    const grip = await middle(fixture.getByRole('button', {name: 'Resize Customer', exact: true}));
    const touch = (type, x, y) => cdp.send('Input.dispatchTouchEvent', {type, touchPoints: type === 'touchCancel' || type === 'touchEnd' ? [] : [{x, y}]});
    await page.evaluate(() => {fx.cancelled = 0; fx.handle.surface.addEventListener('pointercancel', () => fx.cancelled++);});
    await touch('touchStart', grip.x, grip.y); await touch('touchMove', grip.x + 30, grip.y + 20); await touch('touchMove', grip.x + 60, grip.y + 40);
    await fixture.locator('.sbn-designer-preview').waitFor({state: 'attached'});
    await touch('touchCancel');
    await fixture.locator('.sbn-designer-preview').waitFor({state: 'detached'});
    await page.waitForTimeout(200);
    assert.equal(await page.evaluate(() => fx.cancelled), 1, 'the browser sent a real cancel');
    assert.equal(await source(), before); assert.equal(await revisions(), 0);
    // The same movement without the cancel does resize.
    await touch('touchStart', grip.x, grip.y); await touch('touchMove', grip.x + 30, grip.y + 20); await touch('touchMove', grip.x + 60, grip.y + 40); await touch('touchEnd');
    await page.waitForFunction(() => /width/.test(fx.runtime.sources().files[0].text));
    assert.equal(await revisions(), 1);
});

test('DS10: an update that arrives during a drag stays, and the old movement is not written over it', async t => {
    const {page, fixture, source} = await session(t, 'erd Sales\n    Customer\n    Order\n');
    const at = await middle(shape(fixture, 'Customer'));
    await page.mouse.move(at.x, at.y); await page.mouse.down(); await page.mouse.move(at.x + 70, at.y + 50, {steps: 5});
    assert.equal(await page.evaluate(() => fx.update('    Invoice\n')), 0);
    const updated = await source(); await page.mouse.up(); await page.waitForTimeout(300);
    assert.match(updated, /Invoice/); assert.equal(await source(), updated);
    assert.equal(await fixture.locator('.sbn-designer-preview').count(), 0);
    assert.match(await fixture.locator('.sbn-viewer-status').innerText(), /changed/i);
});

test('DS10: text that is being composed survives a data update that arrives before it is saved, in the name box, the draft editor and the source pane', async t => {
    const {page, context, fixture, source, select} = await session(t, 'erd Sales\n    Customer\n    Order\n'), cdp = await context.newCDPSession(page);
    const line = box => box.evaluate(node => {const before = node.value.slice(0, node.selectionStart).split('\n').at(-1); return before + node.value.slice(node.selectionStart).split('\n')[0];});
    const compose = async (box, during) => {
        await box.evaluate(node => {fx.composing = []; for (const kind of ['compositionstart', 'compositionend']) node.addEventListener(kind, () => fx.composing.push(kind));});
        // The editors save after a short pause, also in mid-word (issue half-word-saved). Hold that back, so the update comes first on a slow computer too.
        await page.evaluate(() => {const set = window.setTimeout; fx.release = () => {window.setTimeout = set;}; window.setTimeout = (run, delay, ...values) => set(run, delay >= 100 ? delay + 60000 : delay, ...values);});
        await cdp.send('Input.imeSetComposition', {text: 'にほ', selectionStart: 2, selectionEnd: 2});
        assert.deepEqual(await page.evaluate(() => fx.composing), ['compositionstart']);
        assert.equal(await page.evaluate(line => fx.update(line), during), 0);
        assert.equal(await box.evaluate(node => node === document.activeElement), true, 'the editor keeps the focus');
        assert.deepEqual(await page.evaluate(() => fx.composing), ['compositionstart'], 'the composition goes on');
        assert.match(await line(box), /にほ$/);
        await page.evaluate(() => fx.release()); await cdp.send('Input.insertText', {text: '日本'});
        assert.match(await line(box), /日本$/); assert.doesNotMatch(await line(box), /にほ/);
    };
    await select('Customer'); await fixture.getByRole('button', {name: 'Rename', exact: true}).click();
    const name = fixture.getByRole('textbox', {name: 'Element name', exact: true});
    await name.press('Control+A'); await compose(name, '    Invoice\n'); await name.press('Escape');

    await select('Customer'); await moreAction(fixture, 'Draft text');
    const draft = fixture.getByRole('textbox', {name: 'Free-form text'}); await draft.click();
    await compose(draft, '    Product\n');
    const dialog = fixture.getByRole('dialog'); await dialog.getByRole('alert').waitFor();
    assert.match(await dialog.getByRole('alert').innerText(), /changed outside/);
    assert.equal(await draft.inputValue(), '日本', 'the text stays for the reader to copy');
    assert.match(await source(), /Product/); assert.doesNotMatch(await source(), /日本/);
    await dialog.getByRole('button', {name: 'Close', exact: true}).click(); await dialog.waitFor({state: 'detached'});

    await fixture.getByRole('button', {name: 'Source', exact: true}).click();
    const editor = page.locator('.sbn-designer-source textarea'); await editor.click(); await page.keyboard.press('Control+End');
    await page.keyboard.type('    // '); await page.keyboard.press('Enter'); await page.keyboard.press('ArrowUp'); await page.keyboard.press('End'); await compose(editor, '    Price\n');
});

test('DS12: the status dialog refuses review of an unfinished element and records who accepted it and when', async t => {
    const {page, fixture, select} = await session(t, 'erd Sales\n    Customer\n        draft\n            still thinking\n');
    const record = () => page.evaluate(() => {const r = fx.entry('Customer').definition.record; return {state: r.design?.state ?? 'draft', by: r.acceptance?.by, at: r.acceptance?.at};});
    const status = async next => {
        await select('Customer'); await moreAction(fixture, 'Status');
        const dialog = fixture.getByRole('dialog'); await dialog.locator('select').selectOption(next); await dialog.getByRole('button', {name: 'Apply', exact: true}).click(); return dialog;
    };
    const done = async dialog => {await dialog.waitFor({state: 'detached'}); await page.evaluate(() => fx.handle.whenRendered());};
    await page.evaluate(async () => {const p = await fx.designer.commands.prepare({kind: 'profile-command', command: 'sbn.set-draft', profile: 'sbn@1', target: fx.entry('Customer').definition.ref, arguments: {text: 'still thinking'}}); await fx.designer.commands.commit(p.command.id); await fx.handle.refresh();});
    await done(await status('in-progress'));
    const refused = await status('in-review'); await refused.getByRole('alert').waitFor();
    assert.ok((await refused.getByRole('alert').innerText()).trim()); assert.equal((await record()).state, 'in-progress');
    await refused.getByRole('button', {name: 'Cancel', exact: true}).click(); await refused.waitFor({state: 'detached'});
    await select('Customer'); await moreAction(fixture, 'Columns'); const convert = fixture.getByRole('dialog'); await convert.getByRole('button', {name: /^(Apply|Close)$/}).first().click(); await done(convert);
    await done(await status('in-review'));
    const from = Date.now(); await done(await status('accepted'));
    const accepted = await record(); assert.equal(accepted.state, 'accepted'); assert.equal(accepted.by, 'reviewer');
    assert.ok(Date.parse(accepted.at) >= from - 1000 && Date.parse(accepted.at) <= Date.now() + 1000);
});

// The standalone page around the designer: recovery copy and downloads.
const editor = page => page.getByRole('textbox', {name: 'SBN source', exact: true});
const ready = page => page.locator('.app-status').filter({hasText: /ready/}).waitFor();
const dirty = page => page.evaluate(() => document.documentElement.dataset.sbnDirty);
const key = 'sbn.designer.draft.v1';
async function save(page, count = 1) {
    const files = []; const listen = download => files.push(download); page.on('download', listen);
    await editor(page).press('Control+s');
    for (let i = 0; i < 80 && files.length < count; i++) await page.waitForTimeout(50);
    page.off('download', listen);
    return Object.fromEntries(await Promise.all(files.map(async file => [file.suggestedFilename(), await readFile(await file.path(), 'utf8')])));
}

test('DS09: source that does not parse keeps the diagram, and the typed text comes back after a reload and in a download', async t => {
    const {page} = await newPage(t); await ready(page);
    await editor(page).fill('erd Main\n    Customer\n'); await shape(page, 'Customer').waitFor();
    const broken = '// my note\nerd Main\n    "Customer"\n    connect Customer to\n';
    await editor(page).fill(broken);
    await page.locator('.app-diagnostics').getByText(/needs a target/).waitFor();
    assert.equal(await shape(page, 'Customer').count(), 1); assert.equal(await editor(page).inputValue(), broken);
    await page.waitForFunction(([key, text]) => JSON.parse(localStorage.getItem(key))?.files[0].text === text, [key, broken]);
    page.on('dialog', dialog => dialog.accept());
    await page.reload(); await ready(page);
    await page.getByRole('region', {name: 'Unsaved work found'}).getByRole('button', {name: 'Restore', exact: true}).click();
    await page.waitForFunction(text => [...document.querySelectorAll('textarea')].some(area => area.value === text), broken);
    assert.deepEqual(Object.values(await save(page)), [broken]);
});

for (const [name, how] of [['storage is denied', 'denied'], ['storage is full', 'full']]) test(`DS13: when ${name} the page says so and keeps the text, and every changed file can be downloaded`, async t => {
    const {page} = await newPage(t, {}, how === 'denied' ? () => {Object.defineProperty(window, 'localStorage', {configurable: true, get() {throw new DOMException('Access is denied', 'SecurityError');}});} : undefined);
    await ready(page);
    if (how === 'full') {
        // Show first that a copy is kept while there is room, then fill the real quota.
        await editor(page).fill('erd Main\n    Early\n'); await page.locator('.app-saved').getByText(/^Kept in this browser/).waitFor();
        await page.evaluate(() => {let size = 1 << 22, n = 0; while (size >= 1) {try {localStorage.setItem('filler' + n++, 'x'.repeat(size));} catch {size >>= 1;}}});
    }
    await page.locator('input[type=file]').first().setInputFiles([
        {name: 'main.sbnd', mimeType: 'text/plain', buffer: Buffer.from('include "shared.sbnd"\nerd Main\n    use "shared.sbnd"::Customer\n')},
        {name: 'shared.sbnd', mimeType: 'text/plain', buffer: Buffer.from('element Customer as entity\n')},
    ]);
    await shape(page, 'Customer').waitFor();
    const main = 'include "shared.sbnd"\nerd Main\n    use "shared.sbnd"::Customer\n    Order\n' + '    // ' + 'long note '.repeat(400) + '\n', shared = 'element Customer as entity : "Client"\n';
    const file = page.locator('select').filter({has: page.locator('option', {hasText: 'shared.sbnd'})}).first();
    await file.selectOption({label: 'main.sbnd'}); await editor(page).fill(main); await shape(page, 'Order').waitFor();
    await file.selectOption({label: 'shared.sbnd'}); await editor(page).fill(shared); await shape(page, 'Client').waitFor();
    await page.locator('.app-saved').filter({hasText: /\S/}).waitFor(); await page.waitForTimeout(1000);
    assert.doesNotMatch(await page.locator('.app-saved').innerText(), /^Kept/, 'no copy is claimed');
    assert.match(await page.locator('.app-saved').innerText(), /not|unavailable|could/i);
    assert.equal(await dirty(page), 'true', 'the changes count as unsaved');
    assert.equal(await editor(page).inputValue(), shared);
    assert.deepEqual(await save(page, 2), {'main.sbnd': main, 'shared.sbnd': shared});
    assert.match(await page.locator('.app-status').innerText(), /Download requested/, 'a download is requested, not reported as saved');
    assert.doesNotMatch(await page.locator('.app-saved').innerText(), /^Kept/);
    assert.equal(await editor(page).inputValue(), shared);
});
