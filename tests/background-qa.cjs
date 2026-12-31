'use strict';
const fs=require('node:fs'),vm=require('node:vm'),path=require('node:path'),assert=require('node:assert/strict');
const fixtures=require('./synthetic-fixtures.cjs');
const root=process.argv[2]||path.resolve(__dirname,"..","extension");if(!root||path.basename(path.resolve(root))!=='extension')throw Error('unexpected candidate root');
const allowedFiles=new Set(['burn-engine.js','tour.js','monitor-rules.js','tour-background.js','work-popup.js','background.js']);
const storage={},alarms=new Map(),listeners={},notifications=[],effects=[],violations=[],errors=[];
const pfx='qc_community_guard_',key=n=>pfx+n+'_v1';
let clock=Date.parse('2026-12-31T10:00:00+08:00');
class ClockDate extends Date{constructor(...a){super(...(a.length?a:[clock]));}static now(){return clock}}
const tab={id:101,url:'https://qianchuan.jinritemai.com/uni-prom?aadvid=12345',active:true,windowId:10,status:'complete'};
const day='2026-12-31';
storage[key('config')]={phaseOne:true,runMode:'multi_tab',autoPagingEnabled:true,materialAlertEnabled:false,workPopupEnabled:false,localNotifyEnabled:true,longBurnEnabled:true,longBurnThreshold:70,longBurnStep:50,shortBurnEnabled:true,shortBurnThreshold:20,shortBurnWindowMin:10,refreshIntervalSec:60,dndEnabled:false,dndPauseRefresh:false};
storage[key('watched_tabs')]={[tab.id]:{url:tab.url,day,lockedAt:clock,lastRefreshAt:clock,lastLoadedAt:clock,lastChangeAt:clock,lastScanAt:0,pagingSince:0}};
const ev=name=>({addListener:f=>listeners[name]=f,removeListener(){},hasListener:()=>false});
const deny=name=>(...a)=>{violations.push(name);throw Error('FORBIDDEN '+name)};
const chrome={
 storage:{local:{get:async keys=>Object.fromEntries((Array.isArray(keys)?keys:Object.keys(storage)).filter(k=>Object.hasOwn(storage,k)).map(k=>[k,structuredClone(storage[k])])),set:async v=>{Object.assign(storage,structuredClone(v));effects.push({storage:Object.keys(v)})},remove:async k=>{delete storage[k]}},onChanged:ev('storage.onChanged')},
 runtime:{id:'synthetic-test',getURL:n=>'chrome-extension://synthetic-test/'+n,onMessage:ev('runtime.onMessage'),onInstalled:ev('runtime.onInstalled'),onStartup:ev('runtime.onStartup')},
 tabs:{get:async id=>{if(id!==tab.id)throw Error('unknown synthetic tab');return {...tab}},query:async()=>[{...tab}],reload:async id=>{if(id!==tab.id)throw Error('bad tab');effects.push({reload:id});},update:async(id,o)=>{if(id!==tab.id)throw Error('bad tab');if(o.url){const u=new URL(o.url);if(u.hostname!=='qianchuan.jinritemai.com'||u.searchParams.get('aadvid')!=='12345')return deny('unexpectedNavigation')();tab.url=o.url;}effects.push({update:id,keys:Object.keys(o)});return {...tab,...o}},create:deny('tabs.create'),remove:deny('tabs.remove'),sendMessage:async(id,m)=>{effects.push({message:m.type});return{}},onActivated:ev('tabs.onActivated'),onUpdated:ev('tabs.onUpdated'),onRemoved:ev('tabs.onRemoved')},
 windows:{WINDOW_ID_NONE:-1,getLastFocused:async()=>({id:10}),update:deny('windows.update'),onFocusChanged:ev('windows.onFocusChanged')},
 alarms:{get:async n=>alarms.get(n)||null,create:async(n,o)=>{alarms.set(n,{...o,scheduledTime:o.when||clock+60000});effects.push({alarm:n,when:o.when})},clear:async n=>alarms.delete(n),onAlarm:ev('alarms.onAlarm')},
 notifications:{create:async o=>{notifications.push({title:o.title,message:o.message});return String(notifications.length)}},scripting:{executeScript:deny('scripting unexpectedly invoked')},
};
const sandbox=vm.createContext({chrome,URL,URLSearchParams,Date:ClockDate,crypto:{randomUUID:()=> 'synthetic-id'},console:{log(){},warn(){},error:e=>errors.push(String(e))},fetch:deny('fetch'),XMLHttpRequest:deny('xhr'),WebSocket:deny('websocket'),navigator:{sendBeacon:deny('beacon')},setTimeout:(f,ms)=>{queueMicrotask(f);return 0},clearTimeout(){},queueMicrotask,structuredClone},{codeGeneration:{strings:false,wasm:false}});
sandbox.importScripts=(...names)=>{for(const n of names){if(!allowedFiles.has(n))throw Error('unapproved script');new vm.Script(fs.readFileSync(path.join(root,n),'utf8'),{filename:n}).runInContext(sandbox,{timeout:1000})}};
sandbox.importScripts('background.js');
const sender={tab:{...tab},frameId:0,url:tab.url,documentId:'fake-doc-1'};
function msg(m){return new Promise((resolve,reject)=>{const r=listeners['runtime.onMessage'](m,{...sender,tab:{...tab},url:tab.url},resolve);if(r!==true)resolve({ignored:true});setTimeout(()=>reject(Error('no response for '+m.type)),1000).unref()})}
function rows(p){return p.flat().map(r=>({sourceChannel:'quanyu_cost',sourceLabel:'test',planId:r.id,key:'id:'+r.id,name:r.name,cost:r.cost,orders:r.orders,roi:r.orders?3:0,netGmv:r.orders*120,roiIsReference:false,budget:500,targetRoi:5}))}
(async()=>{
 const watch=await msg({type:'GUARD_WATCH_STATUS'});assert.equal(watch.locked,true);assert.equal(watch.config.autoPagingEnabled,true);
 const start=await msg({type:'GUARD_PAGING_STATE',paging:true});
 const r1=await msg({type:'GUARD_SCAN',rows:rows(fixtures.pages1),pagesScanned:2,pagingNote:'synthetic completed',sourceLabel:'test',displayedDay:day,materialPending:false});
 await msg({type:'GUARD_PAGING_STATE',paging:false});
 const firstNotifications=notifications.slice();
 clock+=5*60*1000;
 await listeners['alarms.onAlarm']({name:'qc_community_guard_refresh'});
 const r2=await msg({type:'GUARD_SCAN',rows:rows(fixtures.pages2),pagesScanned:2,pagingNote:'synthetic completed',sourceLabel:'test',displayedDay:day,materialPending:false});
 const newNotifications=notifications.slice(firstNotifications.length);
 const a=storage[key('watched_tabs')][tab.id];
 console.log(JSON.stringify({watch:{locked:watch.locked,auto:watch.config.autoPagingEnabled},start,r1,r2,firstNotifications,newNotifications,latestRows:a.latestRows?.map(r=>({planId:r.planId,cost:r.cost})),scans:storage[key('journal')]?.scans,refreshEffects:effects.filter(e=>e.reload||e.update),violations,errors}));
 assert.equal(r1.ok,true);assert.equal(r2.ok,true);assert.equal(a.latestRows.length,3);assert.equal(a.latestRows.find(r=>r.planId==='1000000000000003').cost,78);assert.ok(effects.some(e=>e.reload||e.update));assert.ok(newNotifications.some(n=>n.message.includes('fixture-three')));assert.deepEqual(violations,[]);assert.deepEqual(errors,[]);
})().catch(e=>{console.error(e.stack);process.exitCode=1;});
