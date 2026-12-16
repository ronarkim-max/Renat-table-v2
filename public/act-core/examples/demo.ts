import {Registry,emptyWork,lowerAct,applyOps,renderAct,actGbnf,contentHash} from '../src/index.ts'
import type {Manifest} from '../src/index.ts'
import {createHash} from 'node:crypto'
import {pathToFileURL} from 'node:url'
// Synthetic metadata, NOT the Table oscillator or audio kernel.
function port(id:string,direction:'in'|'out') {return {id,direction,type:'signal',unit:'1',time_domain:'control' as const,latency_s:0,buffering:'stream' as const}}
export function fixture(name:string,ports:Manifest['ports'],parameters:Manifest['parameters']): Manifest {
  const id='demo.'+name
  const hash=createHash('sha256').update(JSON.stringify({id,ports,parameters})).digest('hex')
  return {lce:'0.1',module:{id,version:'0.1.0',hash},source:{files:[],entrypoint:'metadata-only',runtime:'native',abi:'metadata-only'},capabilities:[],dependencies:{lock:[]},rights:{license:'MIT',author:'RENAT',provenance:'synthetic example',trust:'first-party'},permissions:{network:false,filesystem:'none',subprocess:false,devices:[]},resources:{cpu_s:1,mem_mb:1,wall_s:1},side_effects:[],ports,parameters,lifecycle:{supports:['init','step'],modes:['offline'],deterministic:true,seed:'none',state_migration:'none'},tests:[],evidence:[]}
}
export function demoRegistry() {
  return new Registry([
    {kind:'native',manifest:fixture('source',[port('out','out')],[{id:'freq',type:'number',default:220,range:[1,10000],update:'live'}])},
    {kind:'native',manifest:fixture('sink',[port('in','in')],[])}
  ])
}
export const sample='a = source(freq=330)\nb = sink()\na.out -> b.in\n'
export function demo(){
  const reg=demoRegistry(), initial=emptyWork('demo')
  const result=lowerAct(initial,reg,sample)
  if(!result.ok)throw new Error(JSON.stringify(result.errors))
  const {next}=applyOps(initial,result.ops,reg,'human')
  console.log(JSON.stringify({ops:result.ops,act:renderAct(next,reg),hash:contentHash(next),grammar:actGbnf(reg)},null,2))
}
if(process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href)demo()
