import {readFileSync} from 'node:fs';
import {Registry,emptyWork,lowerAct,applyOps,renderAct,validate} from './index.mjs';
import {manifests as demo} from './fixture.mjs';
try {
 const [file,manifestFile]=process.argv.slice(2);
 if(!file) throw Error('Usage: node --experimental-strip-types cli.mjs input.act [manifests.json]');
 const reg=new Registry(manifestFile?JSON.parse(readFileSync(manifestFile,'utf8')):demo);
 const text=readFileSync(file,'utf8');
 if(text.length>1000000)throw Error('Input exceeds 1 MB');
 const initial=emptyWork('demo');
 const r=lowerAct(initial,reg,text);
 if(!r.ok)throw Error(JSON.stringify(r.errors));
 const work=applyOps(initial,r.ops,reg,'human').next;
 const v=validate(work,reg);
 if(v.errors.length)throw Error(JSON.stringify(v.errors));
 console.log(JSON.stringify({ops:r.ops,work,act:renderAct(work,reg),warnings:v.warnings},null,2));
}catch(e){console.error(e.message);process.exitCode=1;}
