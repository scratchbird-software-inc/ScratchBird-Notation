// What a release needs from every package: one version in the form primary.release.patch, notes for it, and the licence texts inside the packed file.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';

const ROOT = resolve(import.meta.dirname, '../../../..'), HOME = join(ROOT, 'project/sbn/packages'), run = promisify(execFile);
const text = path => readFileSync(join(ROOT, path), 'utf8'), json = path => JSON.parse(text(path));
const names = readdirSync(HOME).sort(), version = json('package.json').version;
// primary.release.patch with no leading zero, which is also what npm accepts.
const VERSION = /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/;

test('the version has the form primary.release.patch, and every package has the same one', () => {
    for (const wrong of ['1.0.01', '01.0.0', '1.0', 'v1.0.0', '1.0.0-beta']) assert.doesNotMatch(wrong, VERSION);
    assert.match(version, VERSION); assert.ok(+version.split('.')[0] >= 1, 'the first release is 1.0.0');
    for (const name of names) assert.equal(json(`project/sbn/packages/${name}/package.json`).version, version, name);
    const lock = json('package-lock.json'); assert.equal(lock.version, version); assert.equal(lock.packages[''].version, version);
});

test('the release notes have a part for this version, newest first, and every version in them is valid', () => {
    const parts = [...text('docs/RELEASE-NOTES.md').matchAll(/^## (\S+)(.*)$/gm)].map(m => ({ version: m[1], rest: m[2] }));
    for (const p of parts) assert.match(p.version, VERSION);
    assert.equal(parts[0].version, version);
    const order = parts.map(p => p.version.split('.').reduce((n, part) => n * 10000 + +part, 0));
    assert.deepEqual(order, [...new Set(order)].sort((a, b) => b - a));
});

test('a version that is not released says so everywhere, and its packages cannot be published by mistake', () => {
    if (!/^## \S+ — not released yet$/m.test(text('docs/RELEASE-NOTES.md'))) return;
    for (const name of names) assert.equal(json(`project/sbn/packages/${name}/package.json`).private, true, name);
    assert.match(text('README.md'), /1\.0\.0 is not released yet/);
    assert.match(json('standard/stability.json').parts.find(p => p.id === 'libraries').note, /not released yet/);
});

test('each package, when packed, holds the GPL text, the licence of its README and the notices of the artwork in it', async () => {
    const npm = process.env.SBN_NPM_PATH ?? join(ROOT, '.work/tools/toolchain/npm/bin/npm-cli.js');
    assert.ok(existsSync(npm), 'Run the repository bootstrap to install the pinned npm');
    const gpl = text('LICENSE'), readme = text('docs/LICENSE'), artwork = text('website/assets/icons/tabler-roles/NOTICE.txt');
    assert.match(gpl, /GNU GENERAL PUBLIC LICENSE\s+Version 2, June 1991/); assert.match(readme, /PostgreSQL License/);
    const cache = mkdtempSync(join(process.env.SBN_TEMP_ROOT || tmpdir(), 'pack-'));
    try {
        await Promise.all(names.map(async name => {
            const folder = join(HOME, name), read = file => readFileSync(join(folder, file), 'utf8'), record = JSON.parse(read('package.json'));
            const { stdout } = await run(process.execPath, [npm, 'pack', '--dry-run', '--json', '--ignore-scripts', '--offline', '--cache', cache], { cwd: folder, maxBuffer: 1 << 26 });
            const packed = JSON.parse(stdout), files = (Array.isArray(packed) ? packed[0] : packed[record.name] ?? packed).files.map(f => f.path);
            assert.equal(record.license, 'GPL-2.0-or-later', name);
            for (const file of ['LICENSE', 'LICENSE-README.txt', 'README.md']) assert.ok(files.includes(file), `${name}: ${file} is not in the packed package`);
            assert.ok(read('LICENSE') === gpl, `${name}: LICENSE is not a copy of the LICENSE at the root`);
            assert.ok(read('LICENSE-README.txt') === readme, `${name}: LICENSE-README.txt is not a copy of docs/LICENSE`);
            // Artwork under another licence travels with that licence.
            if (files.some(f => /\.ts$/.test(f) && read(f).includes('Icon artwork: Tabler Icons'))) {
                assert.ok(files.includes('NOTICE-tabler.txt'), `${name} holds Tabler icons and not their licence`);
                assert.ok(read('NOTICE-tabler.txt') === artwork, `${name}: NOTICE-tabler.txt is not a copy of the notice of the website`);
            }
        }));
    } finally { rmSync(cache, { recursive: true, force: true }); }
});
