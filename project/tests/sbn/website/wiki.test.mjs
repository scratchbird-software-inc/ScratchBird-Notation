import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {readFileSync, readdirSync, mkdtempSync, rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {fileURLToPath} from 'node:url';
import {findings} from '../../../../tooling/status/old-names.mjs';

const root=fileURLToPath(new URL('../../../../',import.meta.url));

test('the wiki gallery page lists every diagram type by audience, with no search-box words and a link to the free icons page; no page has an old name',()=>{
    const out=mkdtempSync(join(process.env.SBN_TEMP_ROOT||tmpdir(),'wiki-'));
    try{
        execFileSync('python3',['tooling/wiki/build-wiki.py','--out',out],{cwd:root,env:{...process.env,PYTHONDONTWRITEBYTECODE:'1'}});
        const gallery=readFileSync(join(out,'SBN-gallery.md'),'utf8');
        assert.match(gallery,/## Business and strategy/);
        assert.equal((gallery.match(/\[!\[/g)||[]).length,249,'one picture for each diagram type');
        assert.doesNotMatch(gallery,/SearchFamily|Loading the local catalogue/);
        assert.ok(readFileSync(join(out,'SBN-guide-free-fonts-and-icons.md'),'utf8').includes('Check the licence'));
        const pages=readdirSync(out,{recursive:true,withFileTypes:true}).filter(e=>e.isFile()&&/\.(?:md|svg|html|txt)$/.test(e.name)).map(e=>join(e.parentPath,e.name));
        assert.ok(pages.length>1000);
        assert.deepEqual(pages.flatMap(page=>findings(page.slice(out.length)+'\n'+readFileSync(page,'utf8'))),[],'no old name and no local path in the wiki');
    }finally{rmSync(out,{recursive:true,force:true});}
});
