// Finds the project's old name, its old file extensions and version ids, and local file-system paths, in any file or published page.
//   node tooling/status/old-names.mjs     lists what it finds in the repository (fails when it finds something)
// The old names are put together from pieces here, so this file passes its own check.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const OLD = 'd' + 'dn';
// As a word of its own (also in lower-case text joined by - _ . or /), or as a part of a joined name: OldName, oldName, myOld. Letters and digits
// beside it mean another word or encoded data (addNode, the Swedish "nedladdning", a font file as text).
const WORD = new RegExp(`(?<![a-z0-9+/=])${OLD}[an]?(?![a-z0-9+/=])|(?<=[a-z0-9]/|^/)${OLD}[an]?(?![a-z0-9+/=])|(?<=^|[\\s"'@(./_-])${OLD}[an]?(?=/)`, 'g');
const JOINED = new RegExp(`(?<![A-Za-z0-9+/=])(?:${OLD}|${OLD.toUpperCase()}|D${OLD.slice(1)})[an]?[A-Z][a-z]{2}|[a-z]{2}D${OLD.slice(1)}(?![A-Za-z0-9+/=])`, 'g');
const FULL = new RegExp(['diagram', 'design', 'notation'].join('[-_ ]{0,2}'), 'g');
const PATHS = [['/ho' + 'me/', /\/home\/[a-z][\w.-]*\//g], ['/us' + 'ers/', /\/users\/[a-z][\w.-]*\//g], [':\\us' + 'ers\\', /[a-z]:\\+users\\+\w/g]];

/** Every old name or local path in a text, each with the words around it. */
export function findings(text) {
    const lower = text.toLowerCase(), found = [], take = (kind, source, pattern) => { for (const m of source.matchAll(pattern)) found.push(`${kind}: ${text.slice(Math.max(0, m.index - 25), m.index + m[0].length + 25).replace(/\s+/g, ' ')}`); };
    if (lower.includes(OLD)) { take('old name', lower, WORD); take('old name', text, JOINED); }
    if (lower.includes('diagram')) take('old name', lower, FULL);
    for (const [literal, pattern] of PATHS) if (lower.includes(literal)) take('local path', lower, pattern);
    return found;
}

const BINARY = /\.(?:png|webp|jpe?g|gif|ico|woff2?|ttf|otf|pdf|zip|bcfzip)$/i;
/** What is found in the files of the repository, by file. A file that is a copy of another is read once. */
export function scan(root = ROOT) {
    const files = execFileSync('git', ['ls-files', '-co', '--exclude-standard', '-z'], { cwd: root, encoding: 'utf8', maxBuffer: 1 << 26 }).split('\0').filter(Boolean);
    const seen = new Set(), problems = [];
    let read = 0;
    for (const file of files) {
        for (const f of findings(file)) problems.push(`${file} (its name): ${f}`);
        if (BINARY.test(file) || !statSync(join(root, file), { throwIfNoEntry: false })?.isFile()) continue;
        const bytes = readFileSync(join(root, file)), id = bytes.length > 65536 ? createHash('sha1').update(bytes).digest('hex') : undefined;
        if (id && seen.has(id)) continue;
        if (id) seen.add(id);
        read++;
        for (const f of findings(bytes.toString('utf8'))) problems.push(`${file}: ${f}`);
    }
    return { files: files.length, read, problems };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    const result = scan();
    console.log(result.problems.join('\n') || `old names: none in ${result.files} files`);
    process.exit(result.problems.length ? 1 : 0);
}
