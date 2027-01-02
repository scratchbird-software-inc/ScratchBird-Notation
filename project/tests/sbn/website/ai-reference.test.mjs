import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
import {join} from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';

const root=fileURLToPath(new URL('../../../../',import.meta.url));
const reference=readFileSync(join(root,'website/guide/sbn-ai-reference.txt'),'utf8');
const built=join(root,'.work/builds/sbn/sbn/packages');
const {decodeSources}=await import(pathToFileURL(join(built,'language/src/index.js')));
const {createVerifier}=await import(pathToFileURL(join(built,'verifier/src/index.js')));
const {createCompleteRuntimeOptions}=await import(pathToFileURL(join(built,'runtime/src/index.js')));
const {completeProfileIds,profileDescriptor}=await import(pathToFileURL(join(built,'profiles/src/index.js')));
const runtimeOptions=createCompleteRuntimeOptions();

test('single AI authoring reference is reproducible and contains closed profile/type inventories',()=>{
    execFileSync('python3',['tooling/website/build-ai-reference.py','--check'],{cwd:root,env:{...process.env,PYTHONDONTWRITEBYTECODE:'1'}});
    assert.doesNotMatch(reference,/#\/\$defs\//,'normalized schema references must resolve within the document');
    const types=reference.split('\nTYPE DEFINITIONS\n')[1].split('\nEND SBN AUTHORING')[0];
    const labels=[...types.matchAll(/^([^=\s]+)=/gm)].map(m=>m[1]);
    assert.equal(labels.length,new Set(labels).size,'type labels are unique');
    for(const match of reference.matchAll(/"\$type":"([^"]+)"/g))assert.ok(labels.includes(match[1]),match[1]);
    const sets=new Map([...reference.matchAll(/^([ELS]\d+)=(.+)$/gm)].map(m=>[m[1],m[2]]));
    function expand(value,stack=[]){
        if(value==='(none)')return new Set();
        if(sets.has(value)){
            assert.ok(!stack.includes(value),'acyclic role sets');
            return expand(sets.get(value),[...stack,value]);
        }
        const terms=value.split(/ ([+-]) /),result=sets.has(terms[0])?expand(terms[0],stack):new Set(terms[0].split(','));
        for(let i=1;i<terms.length;i+=2)for(const item of terms[i+1].split(','))terms[i]==='+'?result.add(item):result.delete(item);
        return result;
    }
    const rows=[...reference.matchAll(/^([a-z0-9_.]+@\d+) \S+ (E\d+) (L\d+) /gm)];
    assert.deepEqual(rows.map(m=>m[1]).sort(),[...completeProfileIds].sort());
    for(const row of rows){
        const profile=profileDescriptor(row[1]);
        assert.deepEqual([...expand(row[2])].sort(),[...new Set(profile.roles)].sort(),row[1]+' elements');
        assert.deepEqual([...expand(row[3])].sort(),[...new Set(profile.relations)].sort(),row[1]+' relations');
    }
    assert.match(reference,/core::Port additionally permits metadata:/);
    assert.match(reference,/uaf\.strategic@1 excludes flow\.offpage/);
    assert.match(reference,/ANY is arbitrary JSON/);
});

test('the AI reference teaches executable source examples and preserves unfinished draft status',async()=>{
    function section(before,after){
        const start=reference.indexOf(before);assert.ok(start>=0,before);
        const text=reference.slice(start+before.length),end=text.indexOf(after);assert.ok(end>=0,after);
        return text.slice(0,end).trimEnd()+'\n';
    }
    const template=section('Resource images/fonts must exist; asset declarations do not create files. SVG/image symbol and label options are defined in the property types.\n','No interpolation');
    const document=section('No template cycles.\n','Documents are output views;');
    const publication=section('A declaration does not implement or send output.\n','\nGENERATION CHECK');
    const cases={
        minimal:section('Minimal source:\n','\nAn explicit foreign-method'),
        selection:section('include adds items and exclude removes them, in the view only.\n','End of the selection example.'),
        flow:section('An explicit foreign-method view uses its own roles:\n','\nERD recipe uses'),
        fields:section('"primary key" is not a valid key token.\n','\nHeader entry:'),
        named_data:section('If the table cannot fit, the viewer shows a shaded square.\n','The preceding examples'),
        typed_chart:section('To supply numeric/boolean/date records, use typed columns and typed row lists:\n','Use actual column IDs'),
        short_chart:section('For one series the short recipe is enough:\n','\nMINDMAP'),
        mindmap:section('\nMINDMAP\n','The recipe creates'),
        draft:section('\nNOTES, DRAFTS, STATUS\n','Raw blocks end'),
        host:section('\nDATA SOURCES, ASSETS, TEMPLATES, OUTPUT\n','The host must'),
        template,
        document:template+document,
        publication:template+publication,
        scalar_body:'erd Tables\n    Customer\n        fields\n            name\n        with\n            body columns\n',
        csv:'data Totals\n    label.value\n    North.120\ndocument Export as csv\n    use Totals\n',
    };
    const verifier=createVerifier(runtimeOptions);
    try{
        for(const [name,text] of Object.entries(cases)){
            const input={entry:'main.sbnd',files:[{id:'main.sbnd',text,revision:'1',encoding:'utf-8',writable:true}]};
            const decoded=decodeSources(input);
            assert.equal(decoded.syntaxValid,true,name);
            assert.deepEqual(decoded.diagnostics,[],name);
            const semantic=await verifier.verifySources(input,{scope:{kind:'workarea'},purpose:'design',level:'semantic'});
            assert.equal(semantic.outcome,'valid',name+': '+JSON.stringify(semantic.diagnostics));
            const review=await verifier.verifySources(input,{scope:{kind:'workarea'},purpose:'design',level:'review'});
            assert.equal(review.outcome,name==='draft'?'incomplete':'valid',name+': '+JSON.stringify(review.diagnostics));
        }
    }finally{verifier.destroy();}
});

test('the AI reference teaches looks, grids, gantt options, pictures and audiences',()=>{
    for(const heading of ['LOOKS, THEMES AND LANGUAGE','GRIDS (','GANTT CHARTS (','PICTURES, ICONS AND FONTS','AUDIENCE EXAMPLES'])assert.ok(reference.includes(heading),heading);
    for(const word of ['week_start','style.theme','handdrawn','progress_ring','grid.hierarchy','symbol.image','high-contrast-dark','zh-Hant'])assert.ok(reference.includes(word),word);
    const audience=reference.split('AUDIENCE EXAMPLES')[1].split('\n\n')[0];
    for(const id of audience.match(/\b[a-z0-9]+\.[a-z0-9_]+\b/g))assert.ok([...completeProfileIds].some(p=>p.startsWith(id+'@')),id+' is a real profile family');
});

// The reference writes each type once, as text. This reads that text back: the fields of a type are those of every record and named type in its expression.
const types=new Map(reference.split('\nTYPE DEFINITIONS\n')[1].split('\nEND SBN AUTHORING')[0].split('\n').map(line=>[line.slice(0,line.indexOf('=')),line.slice(line.indexOf('=')+1)]));
function skipText(s,i){for(i++;s[i]!=='"';i++)if(s[i]==='\\')i++;return i;}
function recordEnd(s,i){for(let depth=0;i<s.length;i++){if(s[i]==='"')i=skipText(s,i);else if(s[i]==='{')depth++;else if(s[i]==='}'&&--depth===0)return i;}return s.length;}
const known=new Map();
function fieldsOf(expression,open=[]){
    if(known.has(expression))return known.get(expression);
    const fields=new Map(),add=(name,type)=>fields.set(name,[...(fields.get(name)??[]),type]);
    for(let i=0;i<expression.length;i++){
        if(expression[i]==='"'){i=skipText(expression,i);continue;}
        if(expression[i]==='='&&expression[i+1]==='{'){i=recordEnd(expression,i+1);continue;} // a default value, not a type
        if(expression[i]==='{'){
            const end=recordEnd(expression,i);let start=i+1;
            for(let j=i+1;j<=end;j++){
                if(expression[j]==='"'){j=skipText(expression,j);continue;}
                if(expression[j]==='{'){j=recordEnd(expression,j);continue;}
                if(expression[j]!==';'&&j!==end)continue;
                const field=/^([^:"{]+?)!?:(.+)$/s.exec(expression.slice(start,j));if(field)add(field[1],field[2]);
                start=j+1;
            }
            i=end;continue;
        }
        const name=/^[A-Za-z_][\w.@-]*/.exec(expression.slice(i))?.[0];
        if(!name)continue;
        if(types.has(name)&&!open.includes(name))for(const [field,list] of fieldsOf(types.get(name),[...open,name]))for(const type of list)add(field,type);
        i+=name.length-1;
    }
    if(!open.length)known.set(expression,fields);
    return fields;
}
function reaches(expressions,path){
    let current=expressions;
    for(const segment of path.split('.')){current=current.flatMap(e=>fieldsOf(e).get(segment)??fieldsOf(e).get('*')??[]);if(!current.length)return false;}
    return true;
}
const line=start=>reference.split('\n').find(l=>l.startsWith(start))??'';

test('every property an author can write is in the AI reference, with the kind of item it belongs to',()=>{
    const codex=JSON.parse(readFileSync(join(root,'standard/codex/property-codex.json'),'utf8')).properties.filter(p=>p.storage==='authored');
    const relations=JSON.parse(readFileSync(join(root,'standard/codex/relation-contracts.json'),'utf8'));
    const owners={definition:'element/relation with',appearance:'use with',view_definition:'view with',workarea:'workarea with',document:'document with',publication:'publication with',data:'data with',source:'source with',asset:'asset with',template:'template with',selection_rule:'selection with'};
    // Written by the declaration itself (its keyword, its name, its lines), so they are no setting of a "with" block.
    const declared={definition:'id name category role content endpoints metadata qualifiers template arguments',appearance:'id name target parent',view_definition:'id name profile kind catalogue defaults role_defaults projection.options projection.defaults',workarea:'id name placements defaults',document:'id name kind format targets sections defaults role_defaults',publication:'id name defaults',data:'id name',source:'id name mode',asset:'id name',template:'id name role settings fragment',selection_rule:'id name'};
    const keyword={version:'version',workarea:'workarea',includes:'include',style:'style',defaults:'defaults',definitions:'element',views:'view',placements:'view',appearances:'use',data:'data',sources:'source',assets:'asset',templates:'template',publications:'publication',selections:'selection'};
    const declarations=reference.split('\nDECLARATIONS\n')[1].split('\nERD AND TABLES\n')[0];
    const profileRows=[...reference.matchAll(/^[a-z0-9_.]+@\d+ \S+ E\d+ L\d+ (.*)$/gm)].map(m=>m[1]);
    const roleTypes=[...types].filter(([name])=>/^(props|relprops|partial)_/.test(name)).map(([,type])=>type);
    const coreRelations=reference.split('\nCORE RELATIONS\n')[1].split('\nPROFILES\n')[0].split('\n'); // a retained role may have the same name
    const missing=[];let checked=0;
    for(const {owner,path} of codex){
        let found;
        if(owner==='view_placement')continue; // The reader places each view on the workarea; the next test holds that no file can set it.
        checked++;
        if(owner==='file')found=new RegExp('^\\s*'+keyword[path]+'\\b','m').test(declarations);
        else if(owners[owner]){
            const type=line(owners[owner]+': ').split(': ')[1];
            found=declared[owner].split(' ').includes(path)||reaches([type],path)||path.startsWith('projection.options.')&&reaches(profileRows,path.slice(19))||path==='defaults.body'&&reference.includes('body columns|draft|notes|title');
        }
        else if(/^EL\d+$/.test(owner))found=reaches([line(owner+' ')],path.replace(/^content\./,''));
        else if(/^RL\d+$/.test(owner))found=reaches([coreRelations.find(l=>l.startsWith(relations[owner].name+' = '))??''],path.replace(/^qualifiers\./,''));
        else if(/^(retained|role):/.test(owner))found=reaches(roleTypes,path.replace(/^properties\./,''));
        if(!found)missing.push(owner+' '+path);
    }
    assert.ok(checked>1700,'the codex still marks the properties an author writes');
    // The codex still lists this one; no diagram type accepts it, so there is nothing to teach.
    const schema=JSON.parse(readFileSync(join(root,'standard/codex/sbn.schema.json'),'utf8')).$defs,contracts=JSON.parse(readFileSync(join(root,'standard/codex/profile-contracts.json'),'utf8'));
    assert.ok(Object.values(contracts).every(c=>!('values' in (schema[c.projection_schema].properties??{}))));
    assert.deepEqual(missing,['view_definition projection.options.values']);
    assert.equal(reaches([line('view with: ').split(': ')[1]],'no_such_property'),false,'the check refuses a property that is not there');
});

test('a placed view has no source form, so the AI reference rightly leaves its settings out',()=>{
    const decoded=decodeSources({entry:'main.sbnd',files:[{id:'main.sbnd',text:'view One as sbn@1\n    element A as entity\nworkarea Main\n    use One\n',revision:'1',encoding:'utf-8',writable:true}]});
    assert.equal(decoded.syntaxValid,false);assert.ok(decoded.diagnostics.length>0);
});
