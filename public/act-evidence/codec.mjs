// Act-inspired reference subset; not the production Act compiler.
// A standalone, deterministic graph codec with no dependencies or eval.
const ID = /^[A-Za-z][A-Za-z0-9_]*$/;
const WORD = '[A-Za-z][A-Za-z0-9_]*';
const SCALAR = /"(?:[^"\\\x00-\x1f]|\\.)*"|true|false|null|-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/y;
const safe = s => typeof s === 'string' && ID.test(s) && !['constructor','prototype','__proto__'].includes(s);
const scalar = v => v === null || typeof v === 'string' || typeof v === 'boolean' || typeof v === 'number' && Number.isFinite(v);
const fail = s => { throw new Error(s); };
function checked(g) {
  if (!g || !Array.isArray(g.nodes) || !Array.isArray(g.edges)) fail('invalid graph');
  const ids = new Set();
  for (const n of g.nodes) {
    if (!n || !safe(n.id) || !safe(n.module) || ids.has(n.id)) fail('invalid/duplicate node');
    ids.add(n.id);
    if (!n.params || typeof n.params !== 'object' || Array.isArray(n.params)) fail('invalid params');
    for (const [k,v] of Object.entries(n.params)) if(!safe(k)||!scalar(v)) fail('invalid parameter');
  }
  const seen = new Set();
  for (const e of g.edges) {
    if (!e || !ids.has(e.from) || !ids.has(e.to) || !safe(e.out) || !safe(e.in)) fail('invalid edge');
    const d=e.delay??0;
    if(!Number.isSafeInteger(d)||d<0) fail('invalid delay');
    const k=JSON.stringify([e.from,e.out,e.to,e.in,d]);
    if(seen.has(k)) fail('duplicate edge'); seen.add(k);
  }
  return g;
}
export function encodeGraph(g) {
  checked(g);
  return [...g.nodes.map(n=>n.id+' = '+n.module+'('+Object.entries(n.params).map(([k,v])=>k+'='+JSON.stringify(v)).join(', ')+')'),
    ...g.edges.map(e=>e.from+'.'+e.out+' -> '+e.to+'.'+e.in+((e.delay??0)?' delay='+e.delay:''))].join('\n');
}
function parseParams(s) {
  const out = new Map(); let i=0;
  const ws=()=>{while(i<s.length&&/\s/.test(s[i]))i++;};
  ws();
  while(i<s.length) {
    const key=new RegExp('^('+WORD+')\\s*=\\s*').exec(s.slice(i));
    if(!key||!safe(key[1])||out.has(key[1])) fail('invalid/duplicate parameter');
    i+=key[0].length; SCALAR.lastIndex=i; const m=SCALAR.exec(s);
    if(!m) fail('expected scalar'); const v=JSON.parse(m[0]);
    if(!scalar(v))fail('nonfinite value');out.set(key[1],v);i=SCALAR.lastIndex;ws();
    if(i===s.length)break;
    if(s[i++]!==',')fail('expected comma'); ws(); if(i===s.length)fail('trailing comma');
  }
  return Object.fromEntries(out);
}
export function decodeGraph(text) {
  if(typeof text!=='string'||text.length>1000000)fail('invalid/oversized input');
  const nodes=[],edges=[];
  const add=new RegExp('^('+WORD+')\\s*=\\s*('+WORD+')\\((.*)\\)$');
  const edge=new RegExp('^('+WORD+')\\.('+WORD+')\\s*->\\s*('+WORD+')\\.('+WORD+')(?:\\s+delay=(\\d+))?$');
  for(const [index,line] of text.split(/\r?\n/).entries()){
    const s=line.trim(); if(!s||s.startsWith('#'))continue;
    try {
      let m=add.exec(s);
      if(m){nodes.push({id:m[1],module:m[2],params:parseParams(m[3])});continue;}
      m=edge.exec(s);
      if(m){edges.push({from:m[1],out:m[2],to:m[3],in:m[4],delay:Number(m[5]??0)});continue;}
      fail('unrecognized statement');
    }catch(e){fail('line '+(index+1)+': '+e.message);}
  }
  return checked({nodes,edges});
}
