// Demonstration manifests only; these are not production primitive hashes or executable kernels.
import {createHash} from 'node:crypto';
const port=(id,direction)=>({id,direction,type:'signal',unit:'1',time_domain:'control',latency_s:0,buffering:'stream'});
const value=(id,def,min,max)=>({id,type:'number',default:def,range:[min,max],update:'live'});
const manifest=(id,ports,parameters)=>({
 lce:'0.1',module:{id:'demo.'+id,version:'0.1.0',hash:createHash('sha256').update('renat-act-demo:'+id).digest('hex')},
 source:{files:[],entrypoint:'not-executable',runtime:'native',abi:'demo'},capabilities:[],dependencies:{lock:[]},
 rights:{license:'MIT',author:'RENAT',provenance:'synthetic example',trust:'first-party'},
 permissions:{network:false,filesystem:'none',subprocess:false,devices:[]},resources:{cpu_s:1,mem_mb:1,wall_s:1},
 side_effects:[],ports,parameters,lifecycle:{supports:['init'],modes:['offline'],deterministic:true,seed:'none',state_migration:'none'},
 tests:[],evidence:[]
});
export const manifests=[
 manifest('source',[port('out','out')],[value('freq',100,0,20000)]),
 manifest('gain',[port('in','in'),port('out','out')],[value('amp',1,0,1)]),
 manifest('sink',[port('in','in')],[])
];
