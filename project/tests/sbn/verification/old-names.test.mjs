// No file holds the project's old name, its old extensions or version ids, or a path on somebody's computer. The wiki test checks the wiki the same way.
import test from 'node:test';
import assert from 'node:assert/strict';
import { findings, scan } from '../../../../tooling/status/old-names.mjs';

test('no file of the repository or the website holds an old name or a local path', () => {
    const { files, read, problems } = scan();
    assert.ok(files > 10000 && read > 5000, `the scan read ${read} of ${files} files`);
    assert.deepEqual(problems, []);
});

test('the scan finds each form of the old name and of a local path, and passes words that only look like it', () => {
    const old = 'd' + 'dn', home = '/ho' + 'me/', users = '/Us' + 'ers/';
    for (const text of [old, old.toUpperCase(), `a.${old}`, `file.${old}a`, `${old}-next-1`, `version ${old}n_v1`, `@${old}/viewer`, `the ${old.toUpperCase()}N files`, `${old}Viewer`, `myD${old.slice(1)}`, `D${old.slice(1)}Viewer`, `x/${old}.md`, `see ${old}.`,
        ['Diagram', 'Design', 'Notation'].join(' '), ['diagram', 'design', 'notation'].join('-'), `${home}someone/file`, `${users}someone/file`, 'C:\\Us' + 'ers\\someone']) assert.ok(findings(text).length, text);
    for (const text of ['addNode', 'addNote', 'nedladdning', 'Nedladdning', 'G8p/P8z1SqtItgjklpD' + 'DNcZzXqbanTnow0vv', 'the home page', 'website/home/index.html', 'diagram design and notation']) assert.deepEqual(findings(text), [], text);
});
