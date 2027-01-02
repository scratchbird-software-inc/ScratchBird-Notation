// The licence split (NOTICE.md): PostgreSQL License for the notation and the how-to documentation, GPL-2.0-or-later for everything else, and the
// own licence of each piece of third-party artwork. Every file falls in exactly one part, and each part says which licence it has.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const ROOT = resolve(import.meta.dirname, '../../../..'), text = path => readFileSync(join(ROOT, path), 'utf8');
const files = execFileSync('git', ['ls-files', '-co', '--exclude-standard', '-z'], { cwd: ROOT, encoding: 'utf8', maxBuffer: 1 << 26 }).split('\0').filter(Boolean);
const notice = text('NOTICE.md');

// The rows of the licence map, in its own order; `says` is the piece of NOTICE.md the rule stands for. Artwork is looked at first: it lies inside the other folders.
const PARTS = [
    { licence: 'their own', says: 'Fonts, icons and other third-party artwork', test: /^(?:website\/assets\/icons\/(?:tabler|iconoir)[^/]*\/|project\/sbn\/assets\/(?:fonts|languages\/fonts)\/|project\/tests\/sbn\/fixtures\/fonts\/|website\/(?:.*\/)?(?:fonts\/|sbn-fonts))/ },
    { licence: 'PostgreSQL', says: 'everything in `standard/`', test: /^standard\// },
    { licence: 'PostgreSQL', says: '`README.md`, `CONTRIBUTING.md`, everything under `docs/`, the package READMEs', test: /^(?:README\.md|CONTRIBUTING\.md|docs\/|project\/sbn\/README\.md|project\/sbn\/packages\/[^/]+\/README\.md|examples\/embed\/(?:.*\/)?README\.md)/ },
    { licence: 'GPL-2.0-or-later', says: '**GPL-2.0-or-later** covers the tools and everything else', test: /^/ }
];
const partOf = file => PARTS.find(p => p.test.test(file));

test('every file has one licence in the map, and NOTICE.md says so in words', () => {
    for (const p of PARTS) assert.ok(notice.replace(/\s+/g, ' ').includes(p.says), `NOTICE.md no longer says: ${p.says}`);
    const count = Map.groupBy(files, file => partOf(file).says);
    for (const p of PARTS) assert.ok(count.get(p.says)?.length, `no file falls under: ${p.says}`);
    assert.equal(text('project/sbn/NOTICE.md'), notice, 'the copy beside the packages is the same');
});

test('each part carries its licence text', () => {
    for (const file of ['standard/LICENSE', 'docs/LICENSE']) assert.match(text(file), /PostgreSQL License[\s\S]*Permission to use, copy, modify, and distribute/, file);
    for (const file of ['LICENSE', 'project/sbn/LICENSE', 'website/modules/LICENSE', 'website/download/LICENSE']) assert.ok(text(file) === text('LICENSE'), `${file} is a copy of the GPL text`);
    assert.match(text('LICENSE'), /GNU GENERAL PUBLIC LICENSE\s+Version 2, June 1991/);
});

test('every package.json names the GPL, and no file claims a licence its part does not have', () => {
    const records = files.filter(f => /(?:^|\/)package\.json$/.test(f));
    assert.ok(records.length >= 14);
    for (const file of records) assert.equal(JSON.parse(text(file)).license, 'GPL-2.0-or-later', file);
    // Tests are left out: some of them quote a licence tag they look for.
    for (const file of files.filter(f => !f.startsWith('project/tests/') && /\.(?:mjs|js|ts|py|css|html|svg|md|sh|yml)$/.test(f))) {
        const tag = /SPDX-License-Identifier:\s*([\w.+-]+)/.exec(text(file))?.[1];
        if (tag && partOf(file).licence !== 'their own') assert.equal(tag, partOf(file).licence, file);
    }
});

test('each folder of third-party artwork has its notice, and the tools people download say GPL', () => {
    for (const folder of new Set(files.filter(f => /^website\/assets\/icons\/[^/]+\//.test(f)).map(f => f.split('/').slice(0, 4).join('/')))) assert.ok(files.includes(`${folder}/NOTICE.txt`), `${folder} has no NOTICE.txt`);
    for (const folder of ['tabler-infra-1', 'iconoir-infra-1', 'tabler-roles']) assert.match(text(`website/assets/icons/${folder}/NOTICE.txt`), /MIT License[\s\S]*Permission is hereby granted/, folder);
    assert.match(text('website/assets/sbn-fonts-LICENSES.txt'), /SIL OPEN FONT LICENSE Version 1\.1/);
    for (const file of ['sbn-viewer.html', 'sbn-visual-designer.html', 'sbn-verifier.html', 'sbn-converter.html', 'sbn-convert.mjs']) assert.match(text(`website/download/${file}`).slice(0, 4000), /GPL-2\.0-or-later/, file);
});
