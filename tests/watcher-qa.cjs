'use strict';
const fs=require('node:fs'),vm=require('node:vm'),path=require('node:path'),assert=require('node:assert/strict');
const fixtures=require('./synthetic-fixtures.cjs');
const root=process.argv[2]||path.resolve(__dirname,"..","extension");
if(!root||path.basename(path.resolve(root))!=='extension')throw Error('unexpected candidate root');
function read(name){return fs.readFileSync(path.join(root,name),'utf8');}
function scenario(pages,initialPage=1){
 let page=initialPage,clock=Date.parse('2026-12-31T10:00:00+08:00'),steps=0;
 const trace=[],scans=[],violations=[],timers=[],listeners=new Map();
 const nativeDate=Date;
 class ClockDate extends nativeDate{constructor(...a){super(...(a.length?a:[clock]));}static now(){return clock}}
 function splitSel(s){return String(s).split(/,(?![^\[]*\])/).map(x=>x.trim()).filter(Boolean)}
 class Node{
  constructor(tag,text='',attrs={}){this.tag=tag.toLowerCase();this._text=text;this.children=[];this.parentElement=null;this.dataset={};this.attrs=attrs;this.hidden=false;this.offsetParent={};this.className=attrs.class||'';this.classList=this.className.split(/\s+/).filter(Boolean);this.style={};this.isConnected=false;this.nodeType=1;}
  get textContent(){return this._text+this.children.map(x=>x.textContent).join(' ')}
  set textContent(v){this._text=String(v);this.children=[];}
  get childNodes(){return [...(this._text?[{nodeType:3,textContent:this._text}]:[]),...this.children]}
  get id(){return this.attrs.id||''} set id(v){this.attrs.id=v}
  get title(){return this.attrs.title||''}
  getAttribute(k){return this.attrs[k]??null}
  setAttribute(k,v){this.attrs[k]=String(v)}
  append(...nodes){for(const n of nodes){n.parentElement=this;n.isConnected=true;this.children.push(n)}}
  appendChild(n){this.append(n);return n}
  remove(){if(this.parentElement)this.parentElement.children=this.parentElement.children.filter(x=>x!==this);this.isConnected=false}
  attachShadow(){const s=new Node('shadow');s.parentElement=this;return s}
  contains(n){return n===this||this.children.some(x=>x.contains(n))}
  getBoundingClientRect(){const i=this.parentElement?.children.indexOf(this)||0;return{top:this.tag==='nav'?900:i*25,left:i*100,right:i*100+100,width:100,height:25,bottom:i*25+25}}
  getClientRects(){return [this.getBoundingClientRect()]}
  scrollIntoView(){}
  matches(sel){return splitSel(sel).some(s=>this.oneMatch(s))}
  oneMatch(s){
   if(s==='*')return true;
   if(!s||s.includes(':has(')||s.includes(':checked')||s.includes(':not('))return false;
   const chunks=s.trim().split(/\s+(?![^\[]*\])/);
   if(chunks.length>1){const last=chunks.pop();if(!this.oneMatch(last))return false;return !!this.parentElement?.closest(chunks.join(' '))}
   const tag=s.match(/^[a-zA-Z][\w-]*/)?.[0]; if(tag&&tag.toLowerCase()!==this.tag)return false;
   for(const match of s.matchAll(/\.([\w-]+)/g))if(!this.classList.includes(match[1]))return false;
   for(const match of s.matchAll(/\[([\w-]+)(?:([*^$]?=)(?:"([^"]*)"|'([^']*)'|([^\]\s]+))\s*(i)?)?\]/g)){
    let [,k,op,a,b,c,flag]=match;let actual=k==='class'?this.className:this.attrs[k];if(!op){if(actual===undefined)return false;continue;}if(actual===undefined)return false;
    let wanted=a??b??c??'';actual=String(actual);if(flag){wanted=wanted.toLowerCase();actual=actual.toLowerCase();}
    if(op==='='&&actual!==wanted||op==='*='&&!actual.includes(wanted)||op==='^='&&!actual.startsWith(wanted)||op==='$='&&!actual.endsWith(wanted))return false;
   }
   return !!(tag||s.includes('.')||s.includes('['));
  }
  closest(s){for(let n=this;n;n=n.parentElement)if(n.matches(s))return n;return null}
  querySelectorAll(s){const out=[];function walk(n){for(const c of n.children){if(c.matches(s))out.push(c);walk(c)}}walk(this);return out}
  querySelector(s){return this.querySelectorAll(s)[0]||null}
  click(){this.dispatchEvent({type:'click'})}
  dispatchEvent(e){if(e.type==='click'){if(this.pageNumber){trace.push({click:'pager',page:this.pageNumber});page=this.pageNumber;render();}else{violations.push({click:this.textContent,tag:this.tag});throw Error('unexpected click '+this.textContent)}}return true}
 }
 const html=new Node('html'),body=new Node('body');html.append(body);
 const doc={readyState:'complete',title:'Synthetic ad list',documentElement:html,body,createElement:t=>new Node(t),createDocumentFragment:()=>new Node('fragment'),querySelectorAll:s=>html.querySelectorAll(s),querySelector:s=>html.querySelector(s),addEventListener(){},removeEventListener(){},getElementById:id=>html.querySelectorAll('*').find(x=>x.id===id)||null};
 function render(){
  body.children=[];const table=new Node('table'),thead=new Node('thead'),header=new Node('tr'),tbody=new Node('tbody');
  for(const text of ['计划名称','状态','消耗','净成交ROI','净成交金额','净成交订单数','计划设置','预算'])header.append(new Node('th',text));
  thead.append(header);table.append(thead,tbody);body.append(table);
  for(const r of pages[page-1]||[]){const row=new Node('tr');row.dataset.planId=r.id;row.dataset.rowKey=r.id;
   for(const text of [r.name,'投放中',String(r.cost),r.orders?'3':'0',String(r.orders*120),String(r.orders),'目标ROI 5','500'])row.append(new Node('td',text));
   tbody.append(row);
  }
  const pager=new Node('nav','',{class:'pagination', 'aria-label':'分页'});body.append(pager);
  for(let i=1;i<=pages.length;i++){const b=new Node('button',String(i),i===page?{'aria-current':'page'}:{});b.pageNumber=i;pager.append(b);}
  const next=new Node('button','下一页',page>=pages.length?{'aria-disabled':'true','aria-label':'下一页'}:{'aria-label':'下一页'});next.pageNumber=page+1;pager.append(next);
  body.append(new Node('button','关闭计划'),new Node('button','调整预算'),new Node('button','微信推送'));
 }
 render();
 const config={autoPagingEnabled:true,maxPages:10,pageTurnDelaySec:0.01,materialAlertEnabled:false,refreshIntervalSec:60,workPopupEnabled:true};
 let ctx;
 const chrome={runtime:{id:'synthetic-only',onMessage:{addListener:f=>listeners.set('runtime',f),removeListener(){}},sendMessage:async m=>{
  trace.push({msg:m.type,rows:m.rows?.length,pages:m.pagesScanned});
  if(m.type==='GUARD_WATCH_STATUS')return{locked:true,config,rules:ctx.QcMonitorRules?.defaultRules||ctx.QcLicense?.defaultRules,lockedSubTab:'',tourToken:'',tourChannel:''};
  if(m.type==='GUARD_SLEEP'){clock+=(+m.ms||1);return{ok:true};}
  if(m.type==='GUARD_SCAN'){scans.push(JSON.parse(JSON.stringify(m)));return{locked:true,summary:{active:m.rows?.length||0,long:0,short:0}};}
  if(m.type==='GUARD_PAGING_STATE')return{ok:true,locked:true};
  violations.push({msg:m.type});throw Error('unexpected runtime message '+m.type);
 }}};
 const denied=(kind)=>(...a)=>{violations.push({forbidden:kind});throw Error('forbidden '+kind)};
 const loc=new URL('https://qianchuan.jinritemai.com/promotion');
 const globals={URL,URLSearchParams,Date:ClockDate,document:doc,location:loc,chrome,console:{log(){},warn(){},error(){}},setTimeout:(fn,ms)=>{const id=timers.length+1;timers.push({fn,ms,id});return id},clearTimeout:id=>{},setInterval:denied('interval'),clearInterval(){},fetch:denied('fetch'),XMLHttpRequest:denied('xhr'),WebSocket:denied('websocket'),Event:class{constructor(type){this.type=type}},MouseEvent:class{constructor(type){this.type=type}},getComputedStyle:()=>({overflowY:'visible'}),addEventListener:(k,f)=>listeners.set(k,f),removeEventListener:k=>listeners.delete(k),postMessage:denied('postMessage'),scrollBy(){},scrollTo(){},scrollX:0,scrollY:0};
 ctx=vm.createContext(globals,{codeGeneration:{strings:false,wasm:false}});ctx.window=ctx;ctx.self=ctx;
 function load(name){new vm.Script(read(name),{filename:name}).runInContext(ctx,{timeout:1000})}
 return{ctx,load,trace,scans,violations,timers,get page(){return page},async drain(){for(let i=0;i<1000&&scans.length===0;i++)await Promise.resolve();},get clock(){return clock}};
}
(async()=>{
 for(const [label,pages] of [['first',fixtures.pages1],['after_refresh',fixtures.pages2]]){
  const f=scenario(pages);
  for(const n of ['burn-engine.js','tour.js','monitor-rules.js','watcher-content.js'])if(fs.existsSync(path.join(root,n)))f.load(n);
  await f.drain();
  console.log(JSON.stringify({label,scans:f.scans.map(s=>({pages:s.pagesScanned,rows:s.rows?.map(x=>({id:x.planId,cost:x.cost,orders:x.orders}))})),page:f.page,trace:f.trace,violations:f.violations,queuedTimers:f.timers.map(t=>t.ms)}));
  if(!f.scans.length||f.violations.length)process.exitCode=1;
 }
})().catch(e=>{console.error(e.stack);process.exitCode=1;});

