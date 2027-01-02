import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, relative, resolve } from 'node:path';

// Requirements of the viewer that can be read from the built modules.
const packages = resolve(process.env.SBN_BUILD_ROOT ?? '.work/builds/sbn', 'sbn/packages');

/** Every module reachable from an entry, by static and by on-demand imports. */
function closure(entry) {
    const seen = new Set();
    const visit = file => {
        if (seen.has(file)) return;
        assert.ok(existsSync(file), 'missing built module ' + relative(packages, file));
        seen.add(file);
        for (const match of readFileSync(file, 'utf8').matchAll(/(?:\bfrom\s*|\bimport\s*\(?\s*)['"](\.[^'"]+)['"]/g)) visit(resolve(dirname(file), match[1]));
    };
    visit(resolve(packages, entry));
    return [...seen].map(file => relative(packages, file).replaceAll('\\', '/'));
}

test('VW12: the viewer imports no command service and no designer code', () => {
    // The page around the viewer (not the viewer) shares one text helper with the designer, so it is checked for the command service only.
    assert.ok(!closure('standalone/src/viewer-entry.js').includes('runtime/src/commands.js'));
    for (const entry of ['viewer/src/native.js', 'viewer/src/index.js']) {
        const modules = closure(entry);
        assert.ok(modules.includes('viewer/src/core.js'), entry);
        assert.deepEqual(modules.filter(name => name === 'runtime/src/commands.js' || name.startsWith('designer/')), [], entry);
    }
});
