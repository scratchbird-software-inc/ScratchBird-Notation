// Evidence for the visual designer requirements (UTIL-DS03 to UTIL-DS15 in
// standard/utilities/contracts/requirements.json) that need no browser.
// Each name starts with the requirement it belongs to.
import test from 'node:test';
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const output = process.env.SBN_BUILD_ROOT ?? resolve('.work/builds/sbn');
const load = file => import(pathToFileURL(resolve(output, 'sbn/packages', file)));
const { createRuntime, createNativeRuntimeOptions, createCompleteRuntimeOptions, createCommandService } = await load('runtime/src/index.js');
const { listRecords } = await load('model/src/index.js');
const { parseStylesheet, resolveProperties } = await load('defaults/src/index.js');

const everyGrant = ['model.edit', 'lifecycle.review', 'lifecycle.accept', 'lifecycle.reopen'];
const allowAll = { authorize: async () => ({ allowed: true, principal: 'tester', grants: everyGrant }) };
const sourceSet = files => ({ entry: 'main.sbnd', files: Object.entries(typeof files === 'string' ? { 'main.sbnd': files } : files)
    .map(([id, text]) => ({ id, text, revision: 'first', encoding: 'utf-8', writable: true })) });

async function setup(t, files, { authority = allowAll, options = createNativeRuntimeOptions(), limits } = {}) {
    const runtime = createRuntime(options);
    t.after(() => runtime.destroy());
    const opened = await runtime.open(sourceSet(files));
    assert.ok(opened.snapshot, JSON.stringify(opened.diagnostics));
    const commands = createCommandService(runtime, authority, limits);
    const records = () => listRecords(runtime.snapshot().normalized);
    const named = name => records().find(entry => entry.record.name === name);
    const texts = () => Object.fromEntries(runtime.sources().files.map(file => [file.id, file.text]));
    const text = (file = 'main.sbnd') => texts()[file];
    return { runtime, commands, records, named, texts, text };
}
async function apply(commands, intent) {
    const prepared = await commands.prepare(intent);
    assert.equal(prepared.ok, true, JSON.stringify(prepared));
    const committed = await commands.commit(prepared.command.id);
    assert.equal(committed.ok, true, JSON.stringify(committed));
    return prepared.command;
}
/** The command is refused with a diagnostic, and neither the text nor the model changes. */
async function refused(s, intent, pattern) {
    const texts = s.texts(), snapshot = s.runtime.snapshot();
    const prepared = await s.commands.prepare(intent);
    assert.equal(prepared.ok, false, 'the command must be refused');
    assert.ok(prepared.failure.diagnostics.length > 0);
    assert.match(prepared.failure.diagnostics.map(d => d.code + ' ' + d.message).join('\n'), pattern);
    assert.deepEqual(s.texts(), texts);
    assert.equal(s.runtime.snapshot(), snapshot);
    return prepared.failure;
}
const native = (command, target, args, profile = 'sbn@1') => ({ kind: 'profile-command', command, profile, target, arguments: args });
const property = (target, path, value) => ({ kind: 'set-property', target, path, value });
const wholeText = (file, text) => ({ kind: 'edit-source', patches: [{ file: file.id, base: file.revision, start: 0, end: file.text.length, text }] });

test('DS03: a reference name is unique in its file, a display title may repeat, and the two change separately', async t => {
    const s = await setup(t, 'erd Sales\n    Customer\n    Order\nerd Billing\n    use Customer named BilledCustomer\n');
    await refused(s, { kind: 'rename', target: s.named('Customer').ref, name: 'Order' }, /Duplicate declared name/);
    await refused(s, property(s.named('Customer').ref, 'name', 'Order'), /dedicated identity/);
    await apply(s.commands, property(s.named('Customer').ref, 'title', 'Party'));
    await apply(s.commands, property(s.named('Order').ref, 'title', 'Party'));
    assert.equal(s.named('Customer').record.title, 'Party');
    assert.equal(s.named('Order').record.title, 'Party');
    const id = s.named('Customer').ref.id;
    await apply(s.commands, { kind: 'rename', target: s.named('Customer').ref, name: 'Client' });
    assert.equal(s.named('Customer'), undefined);
    assert.equal(s.named('Client').ref.id, id);
    assert.equal(s.named('Client').record.title, 'Party', 'the display title does not follow the reference name');
    assert.equal(s.named('BilledCustomer').record.target.id, id, 'the other view still shows the same element');
    const again = await setup(t, s.text());
    assert.equal(again.named('BilledCustomer').record.target.id, again.named('Client').ref.id);
});

test('DS03: a font chosen for one appearance is written on that appearance only', async t => {
    const s = await setup(t, 'element Customer as entity\nerd Sales\n    use Customer named First\nerd Billing\n    use Customer named Second\n');
    const before = s.text();
    const font = name => resolveProperties(s.runtime.snapshot(), s.named(name).ref).values.style.font;
    const inherited = font('Second');
    assert.notEqual(inherited, 'mono');
    await apply(s.commands, property(s.named('First').ref, 'style.font', 'mono'));
    assert.equal(font('First'), 'mono');
    assert.equal(font('Second'), inherited);
    assert.deepEqual(s.named('First').record.style, { font: 'mono' }, 'no other typography value is copied');
    assert.equal(s.named('Customer').record.style, undefined);
    assert.equal(s.named('Second').record.style, undefined);
    await apply(s.commands, { kind: 'reset-property', target: s.named('First').ref, path: 'style.font' });
    assert.equal(font('First'), inherited);
    assert.equal(s.named('First').record.style, undefined);
    assert.ok(s.text().startsWith(before.split('    use')[0]));
});

const draftTable = 'name.type.note\n"a.b"..""\n\n"say ""hi""".int\n// remark.x\nlast';

test('DS04: a header table keeps empty, absent and quoted cells apart, and the draft text stays exact after reopening', async t => {
    const s = await setup(t, 'erd Sales\n    Customer\n'), target = s.named('Customer').ref;
    await apply(s.commands, native('sbn.set-draft', target, { text: draftTable, format: 'table' }));
    await apply(s.commands, { kind: 'convert-body', target, interpretation: 'header-table' });
    const check = reading => {
        const entity = reading.named('Customer').record;
        assert.deepEqual(entity.data.columns.map(column => column.id), ['name', 'type', 'note']);
        assert.deepEqual(entity.data.rows, [['a.b', null, ''], ['say "hi"', 'int', null], ['// remark', 'x', null], ['last', null, null]]);
        assert.equal(entity.draft.text, draftTable);
    };
    check(s);
    check(await setup(t, s.text()));
});

test('DS04: a field list keeps a first line that looks like a header as a field, and keeps the draft text', async t => {
    const s = await setup(t, 'erd Sales\n    Customer\n'), target = s.named('Customer').ref;
    await apply(s.commands, native('sbn.set-draft', target, { text: draftTable }));
    await apply(s.commands, { kind: 'convert-body', target, interpretation: 'field-list' });
    const check = reading => {
        const entity = reading.named('Customer').record;
        assert.deepEqual(entity.data.columns.map(column => column.id), ['field', 'type', 'domain', 'constraint', 'key', 'comment']);
        assert.deepEqual(entity.data.rows.map(row => row[0]), draftTable.split('\n').filter(Boolean), 'every line is one field, as it was typed');
        assert.ok(entity.data.rows.every(row => row.slice(1).every(cell => cell === null)), 'nothing is guessed from the punctuation');
        assert.equal(entity.draft.text, draftTable);
    };
    check(s);
    check(await setup(t, s.text()));
});

test('DS04: a conversion needs a named interpretation, and a table that does not fit its header changes nothing', async t => {
    const s = await setup(t, 'erd Sales\n    Customer\n'), target = s.named('Customer').ref;
    await apply(s.commands, native('sbn.set-draft', target, { text: 'name.type\none.two.three' }));
    await refused(s, { kind: 'convert-body', target }, /explicit draft interpretation/);
    await refused(s, { kind: 'convert-body', target, interpretation: 'guess' }, /explicit draft interpretation/);
    await refused(s, { kind: 'convert-body', target, interpretation: 'header-table' }, /More cells than declared columns/);
    assert.equal(s.named('Customer').record.draft.text, 'name.type\none.two.three');
});

test('DS06: a file value wins over scoped CSS, CSS over the standard, and a reset removes the property in two methods', async t => {
    const s = await setup(t, 'erd Sales\n    Customer\nview Classes as uml.structure@2\n    element Account as uml.class\n', { options: createCompleteRuntimeOptions() });
    const before = s.text();
    const css = parseStylesheet('.method-sbn { --sbn-style-font: mono; }');
    assert.deepEqual(css.diagnostics, []);
    const appearance = name => s.records().find(entry => entry.kind === 'appearance' && entry.record.target.id === s.named(name).ref.id).ref;
    const font = (name, styles) => resolveProperties(s.runtime.snapshot(), appearance(name), styles ? { styles } : {});
    const standard = { Customer: font('Customer').values.style.font, Account: font('Account').values.style.font };
    assert.notEqual(standard.Customer, 'mono');
    assert.equal(font('Customer', css.rules).values.style.font, 'mono', 'the sheet reaches the method it names');
    assert.equal(font('Account', css.rules).values.style.font, standard.Account, 'the sheet does not reach the other method');
    for (const [name, other] of [['Customer', 'Account'], ['Account', 'Customer']]) {
        const inherited = font(name, css.rules).values.style.font, untouched = font(other, css.rules).values.style.font;
        await apply(s.commands, property(s.named(name).ref, 'style.font', 'serif'));
        assert.equal(font(name, css.rules).values.style.font, 'serif', 'the file wins');
        assert.equal(font(other, css.rules).values.style.font, untouched, 'the other method keeps its own value');
        await apply(s.commands, { kind: 'reset-property', target: s.named(name).ref, path: 'style.font' });
        assert.equal(font(name, css.rules).values.style.font, inherited);
        assert.equal(font(name).values.style.font, standard[name]);
        assert.equal(s.named(name).record.style, undefined);
        assert.doesNotMatch(s.text(), /font/, 'a reset writes no value');
    }
    assert.ok(s.text().replace(/\n\s*with\s*(?=\n|$)/g, '').trim() === before.trim());
});

test('DS07: a connection of a wrong kind or between wrong elements is refused with its reason and changes nothing', async t => {
    const s = await setup(t, 'view Classes as uml.structure@2\n    element Account as uml.class\n    element Savings as uml.class\n    element Payable as uml.interface\n', { options: createCompleteRuntimeOptions() });
    const connect = (from, to, relation) => ({ kind: 'connect', view: s.named('Classes').ref, from: s.named(from).ref, to: s.named(to).ref, relation });
    await refused(s, connect('Account', 'Savings', 'assoc'), /SBN-PROFILE-RELATION assoc is not allowed in uml\.structure@2/);
    await refused(s, connect('Payable', 'Account', 'uml.realization'), /SBN-RELATION-ENDPOINT Endpoint roles uml\.interface → uml\.class/);
    await refused(s, native('sbn.create-element', s.named('Classes').ref, { view: s.named('Classes').ref, role: 'entity' }, 'uml.structure@2'), /not admitted by the selected profile/);
    await apply(s.commands, connect('Account', 'Payable', 'uml.realization'));
    const relation = () => s.records().find(entry => entry.record.category === 'relation');
    assert.deepEqual(relation().record.endpoints.map(end => end.definition.id), [s.named('Account').ref.id, s.named('Payable').ref.id]);
    await refused(s, property(relation().ref, 'endpoints', [relation().record.endpoints[0], { definition: s.named('Savings').ref }]), /SBN-RELATION-ENDPOINT/);
    assert.equal(relation().record.endpoints[1].definition.id, s.named('Payable').ref.id);
});

test('DS07: a connection moves to another field of the same table, and a field of another table is refused', async t => {
    const s = await setup(t, 'erd Sales\n    Customer\n        data\n            field.key\n            id.primary\n            code\n    Order\n        data\n            field.key\n            customer.foreign\n    connect Customer at id to Order at customer\n');
    const field = title => s.records().find(entry => entry.record.role === 'field' && entry.record.title === title).ref;
    const relation = () => s.records().find(entry => entry.record.category === 'relation');
    const ends = relation().record.endpoints;
    assert.equal(ends[0].member.id, field('id').id);
    await apply(s.commands, property(relation().ref, 'endpoints', [{ ...ends[0], member: field('code') }, ends[1]]));
    assert.equal(relation().record.endpoints[0].member.id, field('code').id);
    assert.equal(relation().record.endpoints[1].member.id, field('customer').id);
    await refused(s, property(relation().ref, 'endpoints', [{ ...ends[0], member: field('customer') }, ends[1]]), /SBN-MEMBER-ENDPOINT/);
    await refused(s, property(relation().ref, 'endpoints', [ends[0]]), /At least 2 items/);
});

test('DS08: a rename over two files stops when a third file it read has changed, and works after it is prepared again', async t => {
    const s = await setup(t, {
        'main.sbnd': 'include "shared.sbnd"\ninclude "rules.sbnd"\nerd Sales\n    use "shared.sbnd"::Customer\n',
        'shared.sbnd': 'element Customer as entity\n',
        'rules.sbnd': 'element Policy as note : "Old text"\n',
    });
    const first = s.texts(), intent = { kind: 'rename', target: s.named('Customer').ref, name: 'Client' };
    const prepared = await s.commands.prepare(intent);
    assert.equal(prepared.ok, true, JSON.stringify(prepared));
    assert.deepEqual(prepared.command.patches.map(patch => patch.file).sort(), ['main.sbnd', 'shared.sbnd']);
    const policy = s.named('Policy').ref;
    assert.ok(prepared.command.readSet.some(read => read.target.file === policy.file && read.target.id === policy.id), 'the third file was read');
    assert.ok(!prepared.command.writeSet.some(ref => ref.file === policy.file), 'the third file is not written');

    const rules = s.runtime.sources().files.find(file => file.id === 'rules.sbnd');
    const ingested = await s.runtime.ingest({ base: s.runtime.snapshot().revision, origin: 'other-program', sources: [{ ...rules, revision: 'second', text: rules.text.replace('Old', 'New') }] });
    assert.equal(ingested.diagnostics.some(d => d.severity === 'error'), false, JSON.stringify(ingested.diagnostics));
    const changed = s.texts(), snapshot = s.runtime.snapshot();
    assert.deepEqual(changed, { ...first, 'rules.sbnd': first['rules.sbnd'].replace('Old', 'New') });
    for (let attempt = 0; attempt < 2; attempt++) {
        const result = await s.commands.commit(prepared.command.id);
        assert.equal(result.ok, false);
        assert.equal(result.failure.code, 'conflict', 'attempt ' + attempt);
        assert.deepEqual(s.texts(), changed, 'no file has part of the rename');
        assert.equal(s.runtime.snapshot(), snapshot);
    }

    const revisions = [];
    const stop = s.runtime.subscribe(event => { if (event.kind === 'revision') revisions.push(s.texts()); });
    await apply(s.commands, intent);
    stop();
    assert.equal(revisions.length, 1, 'both files change in one step');
    assert.match(revisions[0]['main.sbnd'], /"shared\.sbnd"::"Client"/);
    assert.match(revisions[0]['shared.sbnd'], /element "Client" as entity/);
    assert.equal(revisions[0]['rules.sbnd'], changed['rules.sbnd']);
    assert.equal((await s.commands.undo()).ok, true);
    assert.deepEqual(s.texts(), changed, 'one undo restores both files');
});

test('DS11: undo history keeps to its number of commands and its size, says so, and keeps the current text', async t => {
    for (const [limits, kept] of [[{ maxCommands: 2, maxBytes: 1e6 }, 2], [{ maxCommands: 200, maxBytes: 6000 }, 2]]) {
        const s = await setup(t, 'erd Sales\n    Customer\n', { limits });
        const diagnostics = [];
        s.runtime.subscribe(event => { if (event.kind === 'diagnostics') diagnostics.push(...event.diagnostics.map(d => d.code)); });
        const after = [];
        // With 700 letters an edit holds about 1,400 characters (the new title and the old one), so 2,800 bytes.
        const size = limits.maxCommands === 2 ? 1 : 700;
        for (const letter of ['A', 'B', 'C', 'D']) {
            await apply(s.commands, property(s.named('Customer').ref, 'title', letter.repeat(size)));
            after.push(s.text());
        }
        assert.ok(diagnostics.includes('history.checkpoint'), 'the host is told that older edits cannot be undone');
        assert.equal(s.text(), after[3], 'the current text is complete');
        let undone = 0;
        while ((await s.commands.undo()).ok) undone++;
        assert.equal(undone, kept, JSON.stringify(limits));
        assert.equal(s.text(), after[3 - kept], 'undo stops at the checkpoint');
        for (let i = 0; i < kept; i++) assert.equal((await s.commands.redo()).ok, true);
        assert.equal(s.text(), after[3]);
    }
});

test('DS11: undo never goes back over a change of status, and typing the old status is refused', async t => {
    const s = await setup(t, 'erd Sales\n    Customer\n'), view = s.named('Sales').ref;
    await apply(s.commands, property(s.named('Customer').ref, 'title', 'Before'));
    const draft = s.text();
    await apply(s.commands, { kind: 'status', transition: { target: view, from: 'draft', to: 'in-progress', grants: [] } });
    const started = s.text();
    for (const direction of ['undo', 'redo']) {
        const result = await s.commands[direction]();
        assert.equal(result.ok, false);
        assert.equal(s.text(), started);
        assert.equal(s.named('Sales').record.design.state, 'in-progress');
    }
    await refused(s, wholeText(s.runtime.sources().files[0], draft), /runtime\.lifecycle/);
    await refused(s, { kind: 'status', transition: { target: view, from: 'in-progress', to: 'draft', grants: everyGrant } }, /SBN-TRANSITION Requested lifecycle transition is not permitted/);
    // Edits made after the change of status can be undone, and only those.
    await apply(s.commands, property(s.named('Customer').ref, 'title', 'After'));
    assert.equal((await s.commands.undo()).ok, true);
    assert.equal(s.text(), started);
    assert.equal((await s.commands.undo()).ok, false);
    assert.equal(s.named('Sales').record.design.state, 'in-progress');
});

const verify = (s, target) => s.runtime.verifier.verifyModel(s.runtime.snapshot(), { scope: { kind: 'item', target }, purpose: 'review', level: 'review' });

test('DS12: an unfinished element cannot enter review, and Accepted needs the event of the signed-in person', async t => {
    let principal = 'owner';
    const s = await setup(t, 'erd Sales\n    Customer\n', { authority: { authorize: async () => ({ allowed: true, principal, grants: everyGrant }) } });
    const target = s.named('Customer').ref;
    const move = async (from, to, extra = {}) => ({ kind: 'status', transition: { target, from, to, grants: [], report: await verify(s, target), ...extra } });
    await apply(s.commands, native('sbn.set-draft', target, { text: 'still thinking' }));
    await refused(s, await move('draft', 'accepted'), /SBN-TRANSITION /);
    await apply(s.commands, await move('draft', 'in-progress'));
    assert.equal((await verify(s, target)).reviewEligible, false);
    await refused(s, await move('in-progress', 'in-review'), /SBN-TRANSITION-EVIDENCE/);

    await apply(s.commands, { kind: 'convert-body', target, interpretation: 'field-list' });
    assert.equal(s.named('Customer').record.design.state, 'in-progress', 'a conversion does not change the status');
    await apply(s.commands, await move('in-progress', 'in-review'));
    await refused(s, await move('in-review', 'accepted'), /SBN-TRANSITION-ACCEPTANCE/);
    const event = { user: 'owner', timestamp: '2026-10-23T12:00:00Z', authorityContext: 'local' };
    await refused(s, await move('in-review', 'accepted', { acceptance: { ...event, user: 'somebody else' } }), /must name the authorized principal/);
    await apply(s.commands, await move('in-review', 'accepted', { acceptance: event }));
    assert.equal(s.named('Customer').record.design.state, 'accepted');
    assert.equal(s.named('Customer').record.acceptance.by, 'owner');
    assert.equal(s.named('Customer').record.acceptance.at, '2026-10-23T12:00:00Z');
});

test('DS12: a draft typed in the source text cannot enter review either', async t => {
    const s = await setup(t, 'erd Sales\n    Customer\n        draft\n            still thinking\n'), target = s.named('Customer').ref;
    await apply(s.commands, { kind: 'status', transition: { target, from: 'draft', to: 'in-progress', grants: [] } });
    const report = await verify(s, target);
    assert.equal(report.reviewEligible, false);
    await refused(s, { kind: 'status', transition: { target, from: 'in-progress', to: 'in-review', grants: [], report } }, /SBN-TRANSITION-EVIDENCE/);
});

test('DS12: accepted content opens again only with the authority to reopen, and its data is protected until then', async t => {
    let allowed = true, grants = everyGrant;
    const s = await setup(t, 'erd Sales\n    Customer\n', { authority: { authorize: async () => ({ allowed, principal: 'owner', grants }) } });
    const target = s.named('Customer').ref;
    const move = async (from, to, extra = {}) => ({ kind: 'status', transition: { target, from, to, grants: everyGrant, report: await verify(s, target), ...extra } });
    await apply(s.commands, await move('draft', 'in-progress'));
    await apply(s.commands, await move('in-progress', 'in-review'));
    await apply(s.commands, await move('in-review', 'accepted', { acceptance: { user: 'owner', timestamp: '2026-10-23T12:00:00Z', authorityContext: 'local' } }));
    await refused(s, property(target, 'title', 'Changed'), /command\.protected/);
    const reopen = await move('accepted', 'in-progress');
    grants = ['model.edit'];
    await refused(s, reopen, /lifecycle\.reopen authority/);
    grants = everyGrant; allowed = false;
    assert.equal((await refused(s, reopen, /not authorized/)).code, 'unauthorized');
    allowed = true;
    await apply(s.commands, reopen);
    assert.equal(s.named('Customer').record.design.state, 'in-progress');
    assert.equal(s.named('Customer').record.acceptance, undefined);
    assert.equal(s.named('Customer').record.acceptance_history[0].by, 'owner');
    await apply(s.commands, property(target, 'title', 'Changed'));
});

test('DS15: a proposed text or command waits for a commit, asks the authority twice, and can be thrown away', async t => {
    const asked = [];
    const s = await setup(t, 'erd Sales\n    Customer\n', { authority: { authorize: async action => { asked.push(action); return { allowed: true, principal: 'assistant', grants: ['model.edit'] }; } } });
    const before = s.texts(), snapshot = s.runtime.snapshot(), file = s.runtime.sources().files[0];
    const proposals = [wholeText(file, file.text + '    Order\n'), property(s.named('Customer').ref, 'title', 'Proposed')];
    for (const proposal of proposals) {
        asked.length = 0;
        const prepared = await s.commands.prepare(proposal);
        assert.equal(prepared.ok, true, JSON.stringify(prepared));
        assert.ok(prepared.command.patches.length > 0 && prepared.command.writeSet.length > 0, 'the host can show what would change');
        assert.deepEqual(asked, ['model.edit']);
        await new Promise(done => setTimeout(done, 20));
        assert.deepEqual(s.texts(), before, 'nothing is applied by itself');
        assert.equal(s.runtime.snapshot(), snapshot);
        s.commands.discard(prepared.command.id);
        const late = await s.commands.commit(prepared.command.id);
        assert.equal(late.ok, false);
        assert.deepEqual(s.texts(), before);
    }
    asked.length = 0;
    await apply(s.commands, proposals[0]);
    assert.ok(asked.length >= 2, 'the authority is asked again for the commit');
    assert.ok(s.named('Order'));
});

test('DS15: a proposal that is wrong, accepts itself or has no authority changes nothing', async t => {
    let allowed = true;
    const s = await setup(t, 'erd Sales\n    Customer\n', { authority: { authorize: async () => ({ allowed, principal: 'assistant', grants: ['model.edit'] }) } });
    const file = s.runtime.sources().files[0], target = s.named('Customer').ref;
    await refused(s, wholeText(file, 'erd "unterminated\n'), /./);
    await refused(s, wholeText(file, 'erd Sales\n    Customer\n    connect Customer to Nobody\n'), /SBN-REFERENCE|nresolved/);
    await refused(s, wholeText(file, file.text + '        with\n            design.state accepted\n            acceptance.by "assistant"\n            acceptance.at "2026-10-23T12:00:00Z"\n'), /runtime\.lifecycle/);
    await refused(s, property(target, 'design.state', 'accepted'), /dedicated identity\/lifecycle command/);
    await refused(s, { kind: 'status', transition: { target, from: 'draft', to: 'accepted', grants: everyGrant, acceptance: { user: 'assistant', timestamp: '2026-10-23T12:00:00Z', authorityContext: 'local' } } }, /SBN-TRANSITION/);
    allowed = false;
    assert.equal((await refused(s, property(target, 'title', 'Proposed'), /not authorized/)).code, 'unauthorized');
});

test('DS09: a visual edit only adds its own lines around notes, comments, quotes and skipped cells', async t => {
    const source = '\uFEFF// top of the file\r\nerd Sales\r\n    // about the customer\r\n    Customer\r\n        data\r\n            field.type.domain.key.comment\r\n            "id".int..primary."say ""hi"""\r\n            nick\r\n            code..""\r\n        notes Why : ## Reason\r\n            raw "text" // kept\r\n\r\n            last line\r\n    "Order"   :   "My order"\r\n';
    const s = await setup(t, source);
    const occurrence = s.records().find(entry => entry.kind === 'appearance' && entry.record.target.id === s.named('Customer').ref.id).ref;
    await apply(s.commands, property(s.named('Customer').ref, 'title', 'Display title'));
    await apply(s.commands, native('sbn.set-position', occurrence, { x: 40, y: 60 }));
    const added = s.text().split('\r\n'), kept = [];
    for (const line of source.split('\r\n')) {
        const at = added.indexOf(line);
        assert.ok(at >= 0, 'lost or rewritten: ' + line);
        kept.push(...added.splice(0, at));
        added.shift();
    }
    assert.deepEqual(added, []);
    assert.ok(kept.every(line => /^\s+(with|title "Display title"|position|position\.[xy] \d+|[xy] \d+|pinned true)$/.test(line)), 'added: ' + JSON.stringify(kept));
    assert.equal(s.named('Customer').record.title, 'Display title');
    assert.deepEqual(s.named('Customer').record.data.rows, [['id', 'int', null, 'primary', 'say "hi"'], ['nick', null, null, null, null], ['code', null, '', null, null]]);
    assert.equal((await s.commands.undo()).ok, true); assert.equal((await s.commands.undo()).ok, true);
    assert.equal(s.text(), source);
});

test('DS11: undo and redo ask for the present authority, and a refusal leaves the step in the history', async t => {
    let allowed = true;
    const s = await setup(t, 'erd Sales\n    Customer\n', { authority: { authorize: async () => ({ allowed, principal: 'tester', grants: everyGrant }) } });
    const before = s.text();
    await apply(s.commands, property(s.named('Customer').ref, 'title', 'Changed'));
    const after = s.text();
    for (const [direction, from, to] of [['undo', after, before], ['redo', before, after]]) {
        allowed = false;
        const refusal = await s.commands[direction]();
        assert.equal(refusal.failure?.code, 'unauthorized');
        assert.equal(s.text(), from);
        allowed = true;
        assert.equal((await s.commands[direction]()).ok, true);
        assert.equal(s.text(), to);
    }
});

test('DS11: without a setting the history holds 200 commands', async t => {
    const s = await setup(t, 'erd Sales\n    Customer\n'), target = s.named('Customer').ref;
    let reached;
    s.runtime.subscribe(event => { if (event.kind === 'diagnostics' && event.diagnostics.some(d => d.code === 'history.checkpoint')) reached ??= count; });
    let count = 0;
    for (count = 1; count <= 201; count++) await apply(s.commands, property(target, 'title', 'Title ' + count));
    assert.equal(reached, 201);
    assert.equal(s.named('Customer').record.title, 'Title 201');
});
