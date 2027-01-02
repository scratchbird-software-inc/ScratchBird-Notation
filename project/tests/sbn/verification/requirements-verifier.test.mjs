// SPDX-License-Identifier: GPL-2.0-or-later
// Evidence for the verifier and shared-contract requirements (UTIL-VF*, UTIL-SH*) in
// standard/utilities/contracts/requirements.json. Each test names the requirement it supports.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync, readdirSync} from 'node:fs';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {Worker as Thread} from 'node:worker_threads';
const build = process.env.SBN_BUILD_ROOT || path.resolve('.work/builds/sbn');
const packages = path.join(build, 'sbn/packages');
const load = file => import(pathToFileURL(path.join(packages, file)));
const mod = name => load(name + '/src/index.js');
const {createVerifier, verifyDecoded} = await mod('verifier');
const {createNativePack, createCompletePack, completeProfileIds, indexRecords, validateSchema} = await mod('profiles');
const {resolve: resolveDefaults, parseStylesheet} = await mod('defaults');
const language = await mod('language');
const {fingerprint} = await mod('execution');
const {createRuntime, createNativeRuntimeOptions, createCommandService} = await mod('runtime');
const {createRegistry} = await load('runtime/src/registry.js');
const {createComputeExecutor} = await load('execution/src/compute.js');
const {createWorkerExecutor} = await load('execution/src/worker-host.js');
const {decodeSources} = language;
const versions = {api: '1.0', language: 'sbnd_v1.00', defaults: 'sbnd_v1.00', packs: {}};
const options = {scope: {kind: 'workarea'}, level: 'review', purpose: 'design'};
const source = (text, id = 'main.sbnd', revision = 'r1') => ({id, text, revision, encoding: 'utf-8', writable: true});
const sources = (text, files = [], revision = 'r1') => ({entry: 'main.sbnd', files: [source(text, 'main.sbnd', revision), ...files]});
const verifier = (...packs) => createVerifier({versions, packs: packs.length ? packs : [createCompletePack()]});
const seal = snapshot => ({...snapshot, semanticFingerprint: fingerprint(snapshot.normalized)});
function snapshot(input) {
    const decoded = decodeSources(input);
    return seal({contract: 'sbnd_v1.00', rootFile: input.entry, versions, normalized: structuredClone(decoded.normalized), coverage: decoded.coverage,
        revision: {model: 'r1', sources: Object.fromEntries(input.files.map(file => [file.id, file.revision])), data: {}}});
}
const named = (value, name) => indexRecords(value.normalized).find(entry => entry.record.name === name);
const codes = report => report.diagnostics.map(item => item.code);
const show = report => JSON.stringify([report.outcome, report.diagnostics, report.missing]);
const testPack = (rules, version = '1') => ({manifest: {id: 'test-rules', version, api: '1.0', hash: 'test-' + version, languages: ['sbnd_v1.00'], defaults: ['sbnd_v1.00'], profiles: [], dependencies: [], capabilities: []}, registrations: {rules}});
const rule = (id, evaluate, extra = {}) => ({id, version: '1', profiles: [], levels: ['semantic', 'review'], purposes: ['*'], readPaths: ['name'], globalScope: true, evaluate, ...extra});
const passes = settings => ({outcome: 'valid', diagnostics: [], dependencies: [], coverage: {scope: settings.scope, complete: true, checked: [], unavailable: []}});
function cancelToken() {
    let aborted = false; const listeners = new Set();
    return {token: {get aborted() { return aborted; }, onAbort(fn) { listeners.add(fn); return () => listeners.delete(fn); }}, abort() { aborted = true; for (const fn of [...listeners]) fn(); }};
}

test('VF01: the verifier and its rule packs import no viewer, designer or drawing module', () => {
    for (const entry of ['verifier/src/index.js', 'profiles/src/index.js', 'execution/src/compute.js']) {
        const seen = new Set(), pending = [path.join(packages, entry)];
        while (pending.length) {
            const file = pending.pop(); if (seen.has(file)) continue; seen.add(file);
            for (const match of readFileSync(file, 'utf8').matchAll(/^\s*(?:import|export)\b[^'";]*?\bfrom\s*['"]([^'"\n]+)['"]|^\s*import\s*['"]([^'"\n]+)['"]|\bimport\s*\(\s*['"]([^'"\n]+)['"]/gm)) {
                const name = match[1] ?? match[2] ?? match[3];
                assert.ok(name.startsWith('.'), file + ' imports ' + name);
                pending.push(path.resolve(path.dirname(file), name));
            }
        }
        const reached = [...seen].map(file => path.relative(packages, file).replaceAll('\\', '/'));
        assert.ok(reached.length > 5, entry);
        assert.deepEqual(reached.filter(file => /^(viewer|designer|presentation|standalone)\//.test(file)), [], entry);
    }
});

test('VF01: checking works where every browser global is forbidden, directly and through the cooperative executor', async () => {
    const thread = new Thread(`
        const {parentPort, workerData} = require('node:worker_threads');
        for (const name of ['window', 'document', 'HTMLElement', 'SVGElement', 'HTMLCanvasElement', 'getComputedStyle', 'requestAnimationFrame', 'FontFace', 'localStorage', 'DOMParser'])
            Object.defineProperty(globalThis, name, {configurable: true, get() { throw Error('Used browser global ' + name); }});
        (async () => {
            const load = file => import(workerData.base + file);
            const {createVerifier} = await load('verifier/src/index.js'), {createCompletePack} = await load('profiles/src/index.js');
            const {createComputeExecutor} = await load('execution/src/compute.js'), {createBrowserVerifier} = await load('execution/src/browser-verifier.js');
            const settings = {versions: workerData.versions, packs: [createCompletePack()]}, outcomes = [];
            for (const verifier of [createVerifier(settings), createBrowserVerifier({...settings, executor: createComputeExecutor(settings)})]) {
                for (const input of workerData.inputs) outcomes.push((await verifier.verifySources(input, workerData.options)).outcome);
                verifier.destroy();
            }
            parentPort.postMessage(outcomes);
        })().catch(error => parentPort.postMessage(String(error.stack)));`, {eval: true, workerData: {base: pathToFileURL(packages).href + '/', versions, options,
        inputs: [sources('erd Sales\n    Customer\n'), sources('view M as mindmap.basic@1\n    element A as object\n    element B as object\n')]}});
    try { assert.deepEqual(await new Promise((done, fail) => { thread.once('message', done); thread.once('error', fail); }), ['valid', 'invalid', 'valid', 'invalid']); }
    finally { await thread.terminate(); }
});

test('VF02: sources that decode without an error and their snapshot give the same outcome, rules and targets at every level', async () => {
    const cases = {
        valid: 'erd Sales\n    Customer\n    Order\n    connect Customer to Order\n',
        draft: 'erd Sales\n    Customer\n        draft fields\n            to discuss\n',
        value: 'element Box as object\n    with\n        style.font_size -3\n',
        choice: 'element Box as object\n    with\n        design.state certified\n',
        relation: 'view V as "sbn@1"\n    element A as note\n    element B as domain\n    connect A to B as fk\n',
        roots: 'view M as mindmap.basic@1\n    element A as object\n    element B as object\n',
        decision: 'view V as "flow.basic@1"\n    element A as flow.decision\n',
    };
    const expected = {valid: 'valid', draft: 'incomplete', value: 'invalid', choice: 'invalid', relation: 'invalid', roots: 'invalid', decision: 'invalid'};
    const sourceCheck = verifier(), modelCheck = verifier(), findings = report => report.diagnostics.map(({source: _, ...item}) => item);
    for (const [name, text] of Object.entries(cases)) for (const level of ['structural', 'semantic', 'review']) for (const view of [false, true]) {
        const input = sources(text), model = snapshot(input), target = indexRecords(model.normalized).find(entry => entry.owner === 'view_definition')?.ref;
        if (view && !target) continue;
        const settings = {...options, level, scope: view ? {kind: 'view', target} : {kind: 'workarea'}};
        const fromSource = await sourceCheck.verifySources(input, settings), fromModel = await modelCheck.verifyModel(model, settings), label = name + ' ' + level;
        if (level === 'review') assert.equal(fromSource.outcome, expected[name], label + show(fromSource));
        assert.equal(fromModel.outcome, fromSource.outcome, label);
        assert.deepEqual(findings(fromModel), findings(fromSource), label);
        assert.deepEqual(fromModel.missing, fromSource.missing, label);
        assert.deepEqual(fromModel.coverage, fromSource.coverage, label);
        assert.deepEqual(fromModel.ruleVersions, fromSource.ruleVersions, label);
        assert.equal(fromModel.reviewEligible, fromSource.reviewEligible, label);
        assert.ok(fromSource.diagnostics.every(item => item.source?.file === 'main.sbnd'), label);
        assert.ok(fromModel.diagnostics.every(item => item.source === undefined), label);
    }
});

test('VF02: a snapshot checked together with its decode findings gives the answer of the sources, also for faults that decoding finds', async () => {
    const bySource = verifier(), byModel = verifier();
    for (const [text, code] of [['include "missing.sbnd"\nerd Main\n    A\n', 'include.missing'], ['erd Main\n    use Missing\n', 'reference.unresolved'], ['element A as entity\nelement A as entity\n', 'name.duplicate'], ['element Box as object\n    with\n        unknown 1\n', 'property.unknown']]) {
        const input = sources(text), fromSource = await bySource.verifySources(input, options), fromModel = await verifyDecoded(byModel, snapshot(input), options, decodeSources(input).diagnostics);
        assert.equal(fromSource.outcome, 'invalid'); assert.ok(codes(fromSource).includes(code), show(fromSource));
        assert.equal(fromModel.outcome, fromSource.outcome);
        // Only the source check adds the place of a finding that decoding gave without one.
        const findings = report => report.diagnostics.map(({source: _, ...item}) => item); assert.deepEqual(findings(fromModel), findings(fromSource));
    }
});

test('VF03: each fault is reported with its own code at its own place, and the supplied text is not changed', async () => {
    const at = (text, part) => [text.lastIndexOf(part), text.lastIndexOf(part) + part.length];
    const cases = [
        ['erd Main\n    Table\n   Other\n', 'syntax.indent', 'Other'],
        ['erd Main\n\tTable\n', 'syntax.tab', 'Table'],
        ['element A as entity\nelement B as entity\nelement A as entity\n', 'name.duplicate', 'element A as entity'],
        ['erd Main\n    A\n    connect A to Nowhere\n', 'reference.unresolved', 'Nowhere'],
        ['view V as "sbn@1"\n    element A as note\n    element B as domain\n    connect A to B as fk\n', 'SBN-PROFILE-RELATION', 'connect A to B as fk'],
        ['element First as object\nelement Box as object\n    with\n        style.font_size -3\n', 'SBN-PROPERTY-MINIMUM', 'style.font_size -3'],
        ['element First as object\nelement Box as object\n    with\n        design.state certified\n', 'SBN-PROPERTY-ENUM', 'design.state certified'],
    ];
    const check = verifier();
    for (const [text, code, part] of cases) for (const included of [false, true]) {
        const file = included ? 'part.sbnd' : 'main.sbnd';
        const input = included ? sources('include "part.sbnd"\n', [source(text, 'part.sbnd')]) : sources(text), before = structuredClone(input);
        const report = await check.verifySources(input, options), [start, end] = at(text, part);
        assert.equal(report.outcome, 'invalid', code + show(report));
        const found = report.diagnostics.find(item => item.code === code && item.source.file === file);
        assert.ok(found, code + ' in ' + file + show(report));
        assert.ok(found.source.start <= start && found.source.end >= end, code + JSON.stringify(found));
        // A place is the faulty line or declaration, never the whole text when more than the fault is in it.
        assert.ok(text.slice(found.source.start, found.source.end).trim().length < text.trim().length, code + JSON.stringify(found));
        assert.deepEqual(input, before);
    }
});

test('VF04: a sparse native draft is structurally valid, and physical review names the missing facts without inventing values', async () => {
    const input = sources('erd Sales\n    Customer\n        id\n    Order\n'), model = snapshot(input), before = structuredClone(model), check = verifier(createNativePack());
    const structural = await check.verifyModel(model, {...options, level: 'structural', purpose: 'physical-schema'});
    assert.equal(structural.outcome, 'valid', show(structural)); assert.equal(structural.level, 'structural'); assert.equal(structural.reviewEligible, false);
    const physical = await check.verifyModel(model, {...options, purpose: 'physical-schema'});
    assert.equal(physical.outcome, 'incomplete', show(physical)); assert.equal(physical.reviewEligible, false); assert.equal(physical.coverage.complete, false);
    for (const name of ['Customer', 'Order']) assert.ok(physical.missing.some(item => item.startsWith('physical-schema:') && item.endsWith(named(model, name).ref.id)), show(physical));
    assert.deepEqual(physical.diagnostics, [], 'a missing fact is not reported as a wrong value');
    assert.deepEqual(named(model, 'Customer').record.data.rows, [['id', null, null, null, null]]);
    assert.equal(named(model, 'Order').record.data, undefined);
    assert.deepEqual(model, before);
});

const publication = () => {
    const model = snapshot(sources('erd Main\n    Customer\ndocument Report as svg\n    use Main\n'));
    return {model, settings: {scope: {kind: 'document', target: named(model, 'Report').ref}, level: 'publication', purpose: 'design'}};
};
test('VF05: a report states its level; a lower level never claims a higher one and missing measurements stay incomplete', async () => {
    const {model, settings} = publication(), check = verifier(createNativePack());
    for (const level of ['decode', 'structural', 'semantic']) {
        const report = await check.verifyModel(model, {...settings, level});
        assert.equal(report.outcome, 'valid', show(report)); assert.equal(report.level, level); assert.equal(report.reviewEligible, false, level);
        assert.deepEqual(report.coverage.scope, settings.scope);
    }
    const review = await check.verifyModel(model, {...settings, level: 'review'});
    assert.equal(review.outcome, 'valid', show(review)); assert.equal(review.reviewEligible, true); assert.ok(review.coverage.checked.length > 0);
    const published = await check.verifyModel(model, settings);
    assert.equal(published.outcome, 'incomplete', show(published)); assert.equal(published.reviewEligible, false); assert.equal(published.coverage.complete, false);
    assert.deepEqual(published.missing, ['publication-measurement']);
});

test('VF13: the semantic pass needs no measurement; publication passes only with current, covering measurements', async () => {
    const {model, settings} = publication(), check = verifier(createNativePack());
    const semantic = await check.verifyModel(model, {...settings, level: 'semantic'});
    assert.equal(semantic.outcome, 'valid', show(semantic));
    const measurement = {fingerprint: 'measured', revision: model.revision, versions, fontGeneration: '1', coverage: {scope: settings.scope, complete: true, checked: semantic.coverage.checked, unavailable: []}, measurements: {}};
    const current = await check.verifyModel(model, {...settings, measurement});
    assert.equal(current.outcome, 'valid', show(current)); assert.equal(current.reviewEligible, true);
    for (const revision of [{...model.revision, model: 'older'}, {...model.revision, sources: {'main.sbnd': 'older'}}]) {
        const stale = await check.verifyModel(model, {...settings, measurement: {...measurement, revision}});
        assert.equal(stale.outcome, 'stale', show(stale)); assert.equal(stale.reviewEligible, false);
    }
    const partial = await check.verifyModel(model, {...settings, measurement: {...measurement, coverage: {...measurement.coverage, checked: measurement.coverage.checked.slice(1)}}});
    assert.equal(partial.outcome, 'incomplete', show(partial)); assert.deepEqual(partial.missing, ['publication-measurement-coverage']);
    // Old or missing measurements say nothing against the model itself.
    assert.equal((await check.verifyModel(model, {...settings, level: 'semantic', measurement: {...measurement, revision: {...model.revision, model: 'older'}}})).outcome, 'valid');
});

/** A mind map with a fault that only the full graph shows; `hide` takes the faulty items out of sight. */
function mindmap(fault, hide) {
    const model = snapshot(sources('mindmap Map\n    Root\n        Child\n            Leaf\n')), document = model.normalized.files[0].document, view = document.views[0];
    const ref = id => ({file: 'main.sbnd', id}), id = name => named(model, name).ref.id;
    const add = definition => { document.definitions.push(definition); document.appearances.push({id: definition.id + '-shown', target: ref(definition.id), parent: ref(view.id)}); view.selection.include.push(ref(definition.id)); };
    const hidden = new Set();
    if (fault === 'cycle') { hidden.add(id('Leaf')).add('back'); add({id: 'back', category: 'relation', role: 'assoc', endpoints: [{definition: ref(id('Leaf'))}, {definition: ref(id('Root'))}]}); }
    else { hidden.add('second'); add({id: 'second', name: 'Second', role: 'object'}); }
    if (hide === 'invisible') for (const item of document.appearances) if (hidden.has(item.target.id)) item.visible = false;
    if (hide === 'not placed' || hide === 'offloaded') document.appearances = document.appearances.filter(item => !hidden.has(item.target.id));
    if (hide === 'offloaded') {
        for (const item of document.definitions) if (item.endpoints?.some(end => hidden.has(end.definition.id))) hidden.add(item.id);
        document.definitions = document.definitions.filter(item => !hidden.has(item.id));
        document.appearances = document.appearances.filter(item => !hidden.has(item.target.id));
        view.selection.include = view.selection.include.filter(item => !hidden.has(item.id));
        model.coverage = {...model.coverage, complete: false, checked: [], unavailable: ['page:2']};
    }
    return seal(model);
}
test('VF07: a cycle or a second root is still found when its nodes are hidden or not placed', async () => {
    const expected = {cycle: 'SBN-MINDMAP-CYCLE', root: 'SBN-MINDMAP-ROOT'};
    for (const [fault, code] of Object.entries(expected)) for (const hide of ['invisible', 'not placed']) {
        const model = mindmap(fault, hide);
        for (const scope of [{kind: 'workarea'}, {kind: 'view', target: named(model, 'Map').ref}, {kind: 'item', target: named(model, 'Child').ref}]) {
            const report = await verifier(createNativePack()).verifyModel(model, {...options, scope});
            assert.equal(report.outcome, 'invalid', fault + hide + show(report)); assert.ok(codes(report).includes(code), fault + hide + show(report));
        }
    }
});
test('VF07: when the nodes of a cycle or a second root are offloaded the part in view is incomplete, not valid', async () => {
    for (const fault of ['cycle', 'root']) for (const level of ['structural', 'semantic', 'review']) {
        const model = mindmap(fault, 'offloaded'), report = await verifier(createNativePack()).verifyModel(model, {...options, level, scope: {kind: 'view', target: named(model, 'Map').ref}});
        assert.equal(report.outcome, 'incomplete', fault + level + show(report)); assert.equal(report.reviewEligible, false);
        assert.equal(report.coverage.complete, false); assert.ok(report.missing.includes('page:2'));
    }
});

test('VF08: a comment keeps rule results; a cell, a shared domain and a profile version run the rules again', async () => {
    let semantic = 0, textual = 0;
    const domainRule = rule('domain-title', async (input, settings) => {
        semantic++; const identifier = named(input, 'Identifier');
        return {...passes(settings), ...(identifier?.record.title === 'Forbidden' ? {outcome: 'invalid', diagnostics: [{code: 'TEST-DOMAIN', severity: 'error', message: 'Domain title', target: identifier.ref}]} : {}),
            dependencies: [identifier, named(input, 'Lonely')].filter(Boolean).map(entry => ({target: entry.ref, path: 'title', fingerprint: fingerprint(entry.record)}))};
    });
    const textRule = rule('reads-text', async (_, settings) => { textual++; return passes(settings); }, {readPaths: ['source.text']});
    const check = verifier(createCompletePack(), testPack([domainRule, textRule]));
    const base = 'erd Sales\n    Customer\n        data\n            field.domain\n            Key.Identifier\n    Order\nelement Lonely as entity\nelement Identifier as domain\n';
    let revision = 0;
    const run = async (text, same = false) => check.verifySources(sources(text, [], String(same ? revision : ++revision)), options);
    const counted = async (text, ran, read, label) => { const before = [semantic, textual], report = await run(text); assert.deepEqual([semantic - before[0], textual - before[1]], [ran, read], label); return report; };
    const first = await counted(base, 1, 1, 'first check'); assert.equal(first.outcome, 'valid', show(first)); assert.equal(first.stats.cacheHits, 0);
    await run(base, true); assert.deepEqual([semantic, textual], [1, 1], 'the unchanged text is not checked again');
    const comment = await counted('// a note\n' + base, 0, 1, 'comment'); assert.equal(comment.outcome, 'valid'); assert.ok(comment.stats.cacheHits > 0);
    assert.equal((await counted(base.replace('Key.', 'Code.'), 1, 1, 'cell')).outcome, 'valid');
    const domain = await counted(base + '    with\n        title Forbidden\n', 1, 1, 'domain');
    assert.equal(domain.outcome, 'invalid'); assert.ok(codes(domain).includes('TEST-DOMAIN'));
    // Scoped to the entity only, the shared domain is still one of its dependencies.
    const scoped = snapshot(sources(base + '    with\n        title Forbidden\n')), item = await check.verifyModel(scoped, {...options, scope: {kind: 'item', target: named(scoped, 'Customer').ref}});
    assert.ok(item.coverage.checked.some(entry => entry.id === named(scoped, 'Identifier').ref.id), show(item)); assert.equal(item.outcome, 'invalid');
const lonely = report => report.coverage.checked.some(entry => entry.id === named(scoped, 'Lonely').ref.id), plain = await verifier().verifyModel(scoped, {...options, scope: {kind: 'item', target: named(scoped, 'Customer').ref}});
    assert.deepEqual([lonely(plain), lonely(item)], [false, true], 'an item that only the rule read joins the checked scope');
    const diagram = 'view V as "uml.structure@1"\n    element A as uml.class\n';
    const one = await counted(diagram, 1, 1, 'profile version 1'), two = await counted(diagram.replace('@1', '@2'), 1, 1, 'profile version 2');
    assert.ok(one.ruleVersions['sbn.profile.uml.structure@1'] && !one.ruleVersions['sbn.profile.uml.structure@2'], JSON.stringify(one.ruleVersions));
    assert.ok(two.ruleVersions['sbn.profile.uml.structure@2'] && !two.ruleVersions['sbn.profile.uml.structure@1'], JSON.stringify(two.ruleVersions));
});
test('VF08: a second root that is added or removed is seen at once by the same verifier', async () => {
    const check = verifier(createNativePack()), good = snapshot(sources('mindmap Map\n    Root\n        Child\n            Leaf\n')), bad = mindmap('root', 'invisible');
    for (const [model, outcome] of [[good, 'valid'], [bad, 'invalid'], [good, 'valid']]) for (const scope of [{kind: 'workarea'}, {kind: 'item', target: named(model, 'Child').ref}])
        assert.equal((await check.verifyModel(model, {...options, scope})).outcome, outcome);
});

test('VF09: after a comment edit a reused finding points at the right place in the new text', async () => {
    let runs = 0;
    const note = rule('note', async (input, settings) => { runs++; return {...passes(settings), diagnostics: [{code: 'TEST-NOTE', severity: 'warning', message: 'Look here', target: named(input, 'Order').ref}]}; });
    const check = verifier(createNativePack(), testPack([note])), text = 'erd Sales\n    Customer\n    Order\n';
    for (const [revision, value] of [['1', text], ['2', '// a longer introduction\n' + text]]) {
        const report = await check.verifySources(sources(value, [], revision), options), found = report.diagnostics.find(item => item.code === 'TEST-NOTE');
        assert.equal(found.source.revision, revision); assert.equal(value.slice(found.source.start, found.source.end).trim(), 'Order');
    }
    assert.equal(runs, 1);
});
test('VF09: a runtime refuses a finished check that belongs to another revision, font generation or purpose', async () => {
    const settings = createNativeRuntimeOptions(), local = createComputeExecutor(settings); let change = result => result;
    const runtime = createRuntime({...settings, executor: {async run(request, task) { const result = await local.run(request, task); return request.kind === 'verify' ? change(structuredClone(result)) : result; }, destroy() { local.destroy(); }}});
    try {
        assert.ok((await runtime.open(sources('erd Sales\n    Customer\n'))).snapshot);
        const verify = () => runtime.verifier.verifyModel(runtime.snapshot(), options);
        assert.equal((await verify()).outcome, 'valid');
        for (const alter of [
            result => { result.request.revision.model = 'older'; return result; }, result => { result.payload.revision.model = 'older'; return result; },
            result => { result.request.fontGeneration = 'older'; return result; }, result => { result.payload.purpose = 'physical-schema'; return result; },
            result => { result.payload.dependencyFingerprint = 'older'; return result; },
        ]) { change = alter; await assert.rejects(verify(), /does not match|mismatched/); }
        change = result => result; assert.equal((await verify()).outcome, 'valid');
    } finally { runtime.destroy(); }
});

test('VF10: the verifier answers every lifecycle step and changes nothing', async () => {
    const states = ['draft', 'in-progress', 'in-review', 'accepted'], grants = ['lifecycle.review', 'lifecycle.accept', 'lifecycle.reopen'];
    const allowed = new Set(['draft>in-progress', 'in-progress>in-review', 'in-review>in-progress', 'in-review>accepted', 'accepted>in-review', 'accepted>in-progress', ...states.map(state => state + '>' + state)]);
    const check = verifier(createNativePack()), acceptance = {user: 'owner', timestamp: '2026-10-23T12:30:00Z', authorityContext: 'local'};
    for (const from of states) {
        const draft = snapshot(sources('erd Sales\n    Customer\n')), record = named(draft, 'Customer').record;
        record.design = {state: from}; if (from === 'accepted') record.acceptance = {at: acceptance.timestamp, by: 'owner'};
        const model = seal(draft), target = named(model, 'Customer').ref, before = structuredClone(model);
        const report = await check.verifyModel(model, {...options, scope: {kind: 'item', target}});
        for (const to of states) {
            const answer = await check.checkTransition(model, {target, from, to, report, grants, acceptance});
            assert.equal(answer.allowed, allowed.has(from + '>' + to), from + '>' + to + JSON.stringify(answer.diagnostics));
            assert.deepEqual(Object.keys(answer).sort(), ['allowed', 'diagnostics']);
        }
        if (from === 'accepted') for (const to of ['in-review', 'in-progress']) assert.ok((await check.checkTransition(model, {target, from, to, report, grants: ['lifecycle.review']})).diagnostics.some(item => item.code === 'SBN-TRANSITION-AUTHORITY'));
        if (from === 'in-review') for (const event of [undefined, {...acceptance, user: ' '}, {...acceptance, authorityContext: ''}]) assert.equal((await check.checkTransition(model, {target, from, to: 'accepted', report, grants, acceptance: event})).allowed, false);
        assert.deepEqual(model, before);
    }
});

test('VF11: a check stopped while a rule is running ends once, as stopped, and is never valid', async () => {
    const model = snapshot(sources('erd Sales\n    Customer\n'));
    for (const [outcome, stop] of [['cancelled', (signal, context) => { signal.abort(); return context.checkpoint(1); }], ['budget-exceeded', (_, context) => context.checkpoint(1e9)], ['budget-exceeded', (_, context) => context.accountMemory(1e12)]]) {
        const signal = cancelToken(); let started = 0, settled = 0;
        const check = verifier(createNativePack(), testPack([rule('long', async (_, settings, context) => { started++; await stop(signal, context); return passes(settings); })]));
        const before = structuredClone(model), pending = check.verifyModel(model, {...options, cancel: signal.token, budget: {elapsedMs: 60000, workUnits: 1e7, memoryBytes: 1e9}});
        void pending.then(() => settled++);
        const report = await pending; signal.abort(); await new Promise(done => setTimeout(done, 5));
        assert.equal(started, 1); assert.equal(settled, 1); assert.equal(report.outcome, outcome, show(report));
        assert.equal(report.reviewEligible, false); assert.equal(report.coverage.complete, false); assert.ok(report.missing.includes('review'), 'the unfinished level is named');
        assert.deepEqual(model, before);
    }
});

test('VF12: an unsupported language, profile, default or pack is named, and no near one is used instead', async () => {
    const check = async (text, pack, selected = versions) => {
        const input = sources(text), before = structuredClone(input), report = await createVerifier({versions: selected, packs: [pack]}).verifySources(input, options);
        assert.deepEqual(input, before); assert.notEqual(report.outcome, 'valid'); assert.equal(report.reviewEligible, false); return report;
    };
    const absent = await check('view V as "chen.basic@1"\n    element A as chen.entity\n', createNativePack());
    assert.equal(absent.outcome, 'unsupported', show(absent)); assert.ok(absent.missing.includes('profile:chen.basic@1'));
    const unknown = 'view V as "uml.structure@9"\n    element A as uml.class\n', version = await check(unknown, createCompletePack());
    assert.ok(version.diagnostics.some(item => item.code === 'profile.unknown' && item.message.includes('uml.structure@9')), show(version));
    assert.ok(!Object.keys(version.ruleVersions).some(id => id.includes('uml.structure')), 'no rules of a near profile ran');
    assert.equal(decodeSources(sources(unknown)).normalized.files[0].document.views[0].profile, 'uml.structure@9');
    const future = await check('version sbnd_v9.00\nerd A\n    B\n', createNativePack());
    assert.equal(future.outcome, 'unsupported', show(future)); assert.ok(future.missing.includes('language-version'));
    for (const selected of [{...versions, defaults: 'sbnd_v2.00'}, {...versions, packs: {'sbn-native': '9.0.0'}}, {...versions, packs: {'absent-pack': '1'}}]) {
        const report = await check('erd A\n    B\n', createNativePack(), selected);
        assert.equal(report.outcome, 'unsupported', show(report)); assert.ok(report.missing.includes('compatible-version-set'));
    }
});
test('VF12: a provider that supplied only part of the workarea cannot give a complete result', async () => {
    const model = snapshot(sources('erd Sales\n    Customer\n    Order\n')), target = named(model, 'Sales').ref;
    const coverage = {scope: {kind: 'view', target}, complete: true, checked: [target], unavailable: []};
    for (const scope of [{kind: 'workarea'}, {kind: 'view', target}]) {
        const report = await verifier(createNativePack()).verifyModel({...model, coverage}, {...options, scope});
        assert.equal(report.outcome, 'incomplete', show(report)); assert.ok(report.missing.includes('input-scope-coverage')); assert.equal(report.reviewEligible, false);
    }
});

test('SH01: every module uses the one adopted catalogue of profiles and properties', async () => {
    const json = name => JSON.parse(readFileSync('standard/codex/' + name, 'utf8')), profiles = Object.keys(json('profile-contracts.json')).sort(), adopted = json('property-codex.json').properties;
    assert.deepEqual([...completeProfileIds].sort(), profiles); assert.deepEqual([...createCompletePack().manifest.profiles].sort(), profiles);
    const {createCompletePresentationPack} = await load('presentation/src/pack.js');
    const drawn = new Set((createCompletePresentationPack().registrations.projections ?? []).flatMap(item => item.profiles));
    assert.deepEqual([...drawn].sort(), profiles, 'the drawing pack has the same profiles');
    const {codex} = await load('profiles/src/schema.js'), key = item => item.owner + ' ' + item.path;
    assert.deepEqual([...new Set(codex.properties.map(key))].sort(), [...new Set(adopted.filter(item => !/^(?:role|retained):/.test(item.owner)).map(key))].sort());
});
test('SH01: a pack for another language, default or pack version is refused before any of it is active', () => {
    const registry = createRegistry({...versions, packs: {chosen: '1'}}), good = createNativePack(); registry.install(good);
    const before = registry.describe(), bad = (manifest, error) => {
        assert.throws(() => registry.install({manifest: {...testPack([]).manifest, capabilities: ['other'], profiles: ['other@1'], ...manifest}, registrations: {}}), error);
        assert.deepEqual(registry.describe(), before); assert.equal(registry.supports('other'), false);
    };
    bad({languages: ['sbnd_v2.00']}, /Unsupported pack contract/); bad({defaults: ['sbnd_v2.00']}, /Unsupported pack contract/);
    bad({id: 'chosen', version: '2'}, /version differs/); bad({api: '2.0'}, /Malformed/); bad({dependencies: ['absent']}, /dependency/);
});

/** A worker thread with the browser Worker interface that runs the given code. */
class CodeWorker {
    constructor(code) { this.thread = new Thread(code, {eval: true}); this.listeners = new Map(); }
    postMessage(data) { this.thread.postMessage(data); }
    addEventListener(type, fn) { const listener = type === 'message' ? data => fn({data}) : error => fn(error); this.listeners.set(type, listener); this.thread.on(type, listener); }
    removeEventListener(type) { this.thread.off(type, this.listeners.get(type)); this.listeners.delete(type); }
    terminate() { void this.thread.terminate(); }
}
test('SH03: when a worker fails in the middle of a job the same answer comes from the fallback and the open document is kept', {timeout: 20000}, async () => {
    const settings = createNativeRuntimeOptions(); let received = 0, started = 0;
    const executor = createWorkerExecutor({fallback: createComputeExecutor(settings), createWorker: () => { started++; const worker = new CodeWorker("const{parentPort}=require('node:worker_threads');parentPort.on('message',()=>{parentPort.postMessage('received');setTimeout(()=>{throw Error('worker stopped');},10);});"); worker.thread.on('message', () => received++); return worker; }});
    const runtime = createRuntime({...settings, executor}), plain = createRuntime(createNativeRuntimeOptions());
    try {
        const first = await runtime.open(sources('erd Sales\n    Customer\n')); assert.equal(started, 1); assert.equal(received, 1, 'the worker had the job when it failed');
        const same = await plain.open(sources('erd Sales\n    Customer\n'));
        assert.deepEqual(first.snapshot, same.snapshot); assert.deepEqual(first.diagnostics, same.diagnostics);
        const report = value => { const {requestId, stats, ...rest} = value; return rest; };
        assert.deepEqual(report(await runtime.verifier.verifyModel(runtime.snapshot(), options)), report(await plain.verifier.verifyModel(plain.snapshot(), options)));
        assert.equal(runtime.snapshot(), first.snapshot); assert.equal(runtime.sources().files[0].text, 'erd Sales\n    Customer\n');
        const next = await runtime.open(sources('erd Sales\n    Customer\n    Order\n', [], 'r2')); assert.ok(named(next.snapshot, 'Order'), 'work continues after the failure');
    } finally { runtime.destroy(); plain.destroy(); }
});

test('SH04: a prepared command and a source edit made against an older revision are both refused whole', async () => {
    const runtime = createRuntime(createNativeRuntimeOptions());
    try {
        await runtime.open(sources('erd Sales\n    Customer\n'));
        const commands = createCommandService(runtime, {authorize: async action => ({allowed: true, principal: 'tester', grants: [action, 'model.edit']})});
        const file = runtime.sources().files[0], old = runtime.snapshot(), at = file.text.length;
        const visual = await commands.prepare({kind: 'set-property', target: named(old, 'Customer').ref, path: 'title', value: 'Visual edit'});
        const textual = await commands.prepare({kind: 'edit-source', patches: [{file: file.id, base: file.revision, start: at, end: at, text: '    FromText\n'}]});
        assert.ok(visual.ok && textual.ok, JSON.stringify([visual, textual])); assert.equal(runtime.snapshot(), old, 'preparing changes nothing');
        const moved = await runtime.ingest({base: old.revision, origin: 'another-editor', sources: [{...file, text: file.text + '    Other\n', revision: 'moved'}]}); assert.ok(moved.snapshot);
        const current = runtime.snapshot(), text = runtime.sources().files[0].text; assert.notEqual(current, old);
        for (const prepared of [visual, textual]) { const result = await commands.commit(prepared.command.id); assert.equal(result.ok, false); assert.equal(result.failure.code, 'conflict'); }
        const late = await runtime.ingest({base: old.revision, origin: 'another-editor', sources: [{...file, text: 'erd Lost\n', revision: 'late'}]});
        assert.ok(late.diagnostics.some(item => item.code === 'runtime.conflict'));
        assert.equal(runtime.snapshot(), current); assert.equal(runtime.sources().files[0].text, text);
        const again = await commands.prepare({kind: 'set-property', target: named(current, 'Customer').ref, path: 'title', value: 'Visual edit'}), done = await commands.commit(again.command.id);
        assert.equal(done.ok, true, JSON.stringify(done));
        // A fresh read may generate other ids. Ids are renumbered in the order of the items; everything else must be equal.
        const renumbered = value => { let text = JSON.stringify(value); indexRecords(value).forEach((entry, index) => { text = text.replaceAll('"id":' + JSON.stringify(entry.ref.id), '"id":"item ' + index + '"'); }); return JSON.parse(text); };
        assert.deepEqual(renumbered(decodeSources(runtime.sources()).normalized), renumbered(runtime.snapshot().normalized), 'the text and the model say the same');
        assert.equal(named(runtime.snapshot(), 'Customer').record.title, 'Visual edit');
    } finally { runtime.destroy(); }
});

test('SH13: changing one value in a sparse file changes only that value in the text', () => {
// A blank line directly after the edited value is not kept today; that is recorded as a gap of UTIL-SH13.
    const text = '\ufeff// heading comment\r\nerd Sales\r\n    Customer : "Our customers"\r\n        with\r\n            font "serif"\r\n            // kept\r\n            style.font_size 12\r\n    Order\r\n\r\n    // about the next one\r\n    "Order line"\r\n// end\r\n';
    const input = sources(text), decoded = decodeSources(input); assert.deepEqual(decoded.diagnostics, []);
    const customer = indexRecords(decoded.normalized).find(entry => entry.record.name === 'Customer'), order = indexRecords(decoded.normalized).find(entry => entry.record.name === 'Order');
    assert.equal(order.record.style, undefined, 'an omitted value is not filled in');
    const next = language.applySourcePatches(input, language.patchProperty(decoded, customer.ref, 'style.font_size', 14));
    assert.equal(next.files[0].text, text.replace('font_size 12', 'font_size 14'));
    const again = decodeSources(next); assert.deepEqual(again.diagnostics, []);
    const expected = structuredClone(decoded.normalized); indexRecords(expected).find(entry => entry.record.name === 'Customer').record.style.font_size = 14;
    assert.deepEqual(again.normalized, expected);
});

test('SH14: the file wins over CSS and CSS over the standard, and a rule for one method does not reach another', () => {
    const css = parseStylesheet('.method-sbn { --sbn-style-font: mono; }'); assert.deepEqual(css.diagnostics, []);
    const font = (record, method, styles = css.rules) => resolveDefaults(record, 'definition', {method, role: 'entity', styles}).values.style.font;
    const standard = font({}, 'sbn', []); assert.ok(!['mono', 'serif'].includes(standard), standard);
    assert.equal(font({style: {font: 'serif'}}, 'sbn'), 'serif'); assert.equal(font({}, 'sbn'), 'mono');
    for (const method of ['uml', 'chen', 'electrical']) {
        assert.equal(font({}, method), font({}, method, []), method);
        const own = parseStylesheet('.method-' + method + ' { --sbn-style-font: mono; }'); assert.deepEqual(own.diagnostics, []);
        assert.equal(font({}, method, own.rules), 'mono', 'a rule for ' + method + ' does reach it'); assert.equal(font({}, 'sbn', own.rules), standard);
    }
});

test('SH15: files that include each other keep their own item under one name', async () => {
    const input = sources('include "b.sbnd"\nelement Item as entity : From main\nerd Main\n    use Item\n    use "b.sbnd"::Item\n    connect Item to "b.sbnd"::Item\n',
        [source('include "c.sbnd"\nelement Item as entity : From b\n', 'b.sbnd'), source('include "main.sbnd"\nelement Item as entity : From c\n', 'c.sbnd')]);
    const decoded = decodeSources(input); assert.deepEqual(decoded.diagnostics, []);
    const items = indexRecords(decoded.normalized).filter(entry => entry.record.name === 'Item');
    assert.deepEqual(items.map(entry => [entry.ref.file, entry.record.title]).sort(), [['b.sbnd', 'From b'], ['c.sbnd', 'From c'], ['main.sbnd', 'From main']]);
    const relation = indexRecords(decoded.normalized).find(entry => entry.record.category === 'relation').record;
    assert.deepEqual(relation.endpoints.map(end => end.definition.file), ['main.sbnd', 'b.sbnd']);
    for (const end of relation.endpoints) assert.ok(items.some(entry => entry.ref.file === end.definition.file && entry.ref.id === end.definition.id));
    const report = await verifier().verifySources(input, options); assert.equal(report.outcome, 'valid', show(report));
});

/** A small JSON Schema check that reads the adopted schema file itself, apart from the product's compiled copy. */
function schemaFaults(schema, root, value, at = '') {
    if (typeof schema === 'boolean') return schema ? [] : [at + ' is not allowed'];
    const faults = [], sub = (part, item = value, where = at) => schemaFaults(part, root, item, where), fail = word => faults.push(at + ' ' + word);
    const kind = Array.isArray(value) ? 'array' : value === null ? 'null' : typeof value, same = (x, y) => JSON.stringify(x) === JSON.stringify(y);
    if (schema.$ref) faults.push(...sub(root.$defs[schema.$ref.replace('#/$defs/', '').replaceAll('~1', '/').replaceAll('~0', '~')]));
    if (schema.type && ![schema.type].flat().some(type => type === kind || type === 'integer' && Number.isInteger(value))) fail('type');
    if ('const' in schema && !same(schema.const, value)) fail('const');
    if (schema.enum && !schema.enum.some(item => same(item, value))) fail('enum');
    for (const part of schema.allOf ?? []) faults.push(...sub(part));
    if (schema.anyOf && !schema.anyOf.some(part => !sub(part).length)) fail('anyOf');
    if (schema.not && !sub(schema.not).length) fail('not');
    if (schema.if) { const part = sub(schema.if).length ? schema.else : schema.then; if (part !== undefined) faults.push(...sub(part)); }
    if (kind === 'string') { const length = [...value].length; if (length < (schema.minLength ?? 0) || length > (schema.maxLength ?? Infinity)) fail('length'); if (schema.pattern && !new RegExp(schema.pattern, 'u').test(value)) fail('pattern'); }
    if (kind === 'number' && (value < (schema.minimum ?? -Infinity) || value > (schema.maximum ?? Infinity) || value <= (schema.exclusiveMinimum ?? -Infinity))) fail('range');
    if (kind === 'array') { if (value.length < (schema.minItems ?? 0) || value.length > (schema.maxItems ?? Infinity)) fail('items'); if (schema.uniqueItems && new Set(value.map(item => JSON.stringify(item))).size !== value.length) fail('uniqueItems'); if (schema.items !== undefined) value.forEach((item, index) => faults.push(...sub(schema.items, item, at + '/' + index))); }
    if (kind === 'object') {
        for (const name of schema.required ?? []) if (!Object.hasOwn(value, name)) fail('required ' + name);
        if (Object.keys(value).length > (schema.maxProperties ?? Infinity)) fail('maxProperties');
        for (const [name, item] of Object.entries(value)) { const part = Object.hasOwn(schema.properties ?? {}, name) ? schema.properties[name] : schema.additionalProperties; if (part !== undefined) faults.push(...sub(part, item, at + '/' + name)); }
    }
    return faults;
}
test('SH16: every adopted example decodes to a model that the adopted schema file and the product both accept', () => {
    const directory = 'standard/language/examples/consolidated', names = readdirSync(directory).filter(name => name.endsWith('.sbnd')); assert.ok(names.length > 0);
    const files = names.map(name => source(readFileSync(path.join(directory, name), 'utf8'), name)), schema = JSON.parse(readFileSync('standard/codex/sbn.schema.json', 'utf8'));
    const faults = model => [schemaFaults(schema.$defs.bundle, schema, model), validateSchema('bundle', model)];
    for (const entry of names) {
        const model = decodeSources({entry, files}).normalized; assert.deepEqual(faults(model), [[], []], entry);
        for (const spoil of [document => { document.unknown = true; }, document => { document.version = 'sbnd_v9.00'; }]) { const copy = structuredClone(model); spoil(copy.files[0].document); assert.ok(faults(copy).every(list => list.length), entry + ': both refuse a wrong model'); }
    }
});

test('SH17: each fault in broken text has its own place, the text is kept and a correction is read normally', async () => {
    const broken = 'element Box as object\n    with\n        unknown 1\n        style.font_size\nfrobnicate X\nerd Sales\n    Customer\n';
    const decoded = decodeSources(sources(broken)), places = Object.fromEntries(decoded.diagnostics.map(item => [item.code, broken.slice(item.source.start, item.source.end).trim()]));
    assert.deepEqual(places, {'property.unknown': 'unknown 1', 'property.incomplete': 'style.font_size', 'syntax.statement': 'frobnicate X'});
    const corrected = 'element Box as object\n    with\n        style.font_size 12\nerd Sales\n    Customer\n', runtime = createRuntime(createNativeRuntimeOptions());
    try {
        const failed = await runtime.open(sources(broken)); assert.equal(failed.snapshot, undefined); assert.ok(failed.diagnostics.length >= 3);
        assert.equal(runtime.sources().files[0].text, broken, 'the broken text is kept');
        const opened = await runtime.open(sources(corrected, [], 'r2')); assert.deepEqual(opened.diagnostics, []);
        assert.equal(named(opened.snapshot, 'Box').record.style.font_size, 12); assert.ok(named(opened.snapshot, 'Customer'));
        assert.deepEqual(opened.snapshot.normalized, decodeSources(sources(corrected)).normalized, 'nothing of the broken text is left behind');
    } finally { runtime.destroy(); }
});
