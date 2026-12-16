import assert from 'node:assert/strict'
import {test} from 'node:test'
import {Registry,emptyWork,lowerAct,applyOps,renderAct,reconcileAct,actScope,actSpec,actGbnf,contentHash} from '../src/index.ts'
import {demoRegistry,fixture,sample} from '../examples/demo.ts'
function apply(text:string,work=emptyWork('test'),reg=demoRegistry()) {
  const r=lowerAct(work,reg,text)
  assert.ok(r.ok,JSON.stringify(r))
  return applyOps(work,r.ops,reg,'human').next
}
test('real compiler lowers and renders graph using the original document semantics',()=>{
  const reg=demoRegistry(), before=emptyWork('test'), hash=contentHash(before)
  const after=apply(sample,before,reg)
  assert.equal(contentHash(before),hash)
  assert.equal(after.nodes.a.params.freq,330)
  assert.equal(Object.keys(after.edges).length,1)
  const rebuilt=apply(renderAct(after,reg),emptyWork('test'),reg)
  assert.deepEqual(Object.keys(rebuilt.nodes).sort(),Object.keys(after.nodes).sort())
  assert.deepEqual(rebuilt.nodes.a.params,after.nodes.a.params)
  assert.deepEqual(Object.values(rebuilt.edges).map(e=>[e.from,e.to,e.delay??0]),Object.values(after.edges).map(e=>[e.from,e.to,e.delay??0]))
})
test('loop expansion, module selectors, scoped rendering, grammar',()=>{
  const reg=demoRegistry(),w=apply('for i in 1..3: v{i} = source(freq={110 * i})',emptyWork('test'),reg)
  assert.equal(Object.keys(w.nodes).length,3)
  assert.equal(w.nodes.v3.params.freq,330)
  const one=apply(sample,emptyWork('test'),reg)
  const updated=apply('[source].freq = 440',one,reg)
  assert.equal(updated.nodes.a.params.freq,440)
  assert.deepEqual([...actScope(one,['a'],1)].sort(),['a','b'])
  assert.match(actSpec(reg,'source'),/freq/)
  assert.match(actGbnf(reg),/root ::= /)
})
test('typed invalid edits rejected with no state mutation',()=>{
  const reg=demoRegistry(),w=apply(sample,emptyWork('test'),reg),hash=contentHash(w)
  for(const text of ['a.freq = 0','a.unknown = 1','a.out -> missing.in','x = nonexistent()','a.freq = "bad"']){
    const r=lowerAct(w,reg,text)
    assert.equal(r.ok,false,text)
    assert.ok(!('ops' in r))
    assert.equal(contentHash(w),hash)
  }
})
test('reconcile returns real typed edits',()=>{
  const reg=demoRegistry(),w=apply(sample,emptyWork('test'),reg)
  const r=reconcileAct(w,reg,'a = source(freq=440)\nb = sink()\na.out -> b.in')
  assert.ok(r.ok,JSON.stringify(r))
  assert.equal(applyOps(w,r.ops,reg,'human').next.nodes.a.params.freq,440)
})
test('metadata-only adapter refuses Faust and duplicate manifests',()=>{
  const m=fixture('faust',[],[])
  assert.throws(()=>new Registry([{kind:'native',manifest:{...m,module:{...m.module,id:'renat.prim.faust'}}}]),/Faust/)
  assert.throws(()=>new Registry([{kind:'native',manifest:m},{kind:'native',manifest:m}]),/duplicate/)
})
