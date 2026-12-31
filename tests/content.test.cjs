const test=require("node:test"),assert=require("node:assert/strict"),vm=require("node:vm"),fs=require("node:fs"),crypto=require("node:crypto");
const source=fs.readFileSync(require("node:path").join(__dirname,"../extension/content.js"),"utf8");
const E=require("../extension/engine.js");
const flush=()=>new Promise(r=>setImmediate(r));
function fixture(){
  let now=0,spend="100",orders="0",tableMode="normal",tick,change,enabled=true;
  const events=[];
  const cell=innerText=>({innerText,colSpan:1,rowSpan:1,hidden:false,getAttribute:()=>null,getClientRects:()=>[{}]});
  const row=(...values)=>({...cell(""),cells:values.map(cell)});
  const table=()=>({...cell(""),tagName:"TABLE",tHead:{rows:[row("计划名称","消耗","成交订单数")]},tBodies:[{rows:tableMode==="missing"?[]:tableMode==="duplicate"?[row("示例甲\n计划ID：123456",spend,orders),row("示例乙\n计划ID：123456",spend,orders)]:[row("示例甲\n计划ID：123456",spend,orders)]}]});
  const location=new URL("https://qianchuan.jinritemai.com/example?aadvid=100001");
  const context={SentinelEngine:E,URL,URLSearchParams,location,document:{querySelectorAll:()=>[table()]},getComputedStyle:()=>({display:"table",visibility:"visible"}),crypto:crypto.webcrypto,TextEncoder,Date:{now:()=>now},setInterval:f=>{tick=f},chrome:{storage:{local:{get:async()=>({sentinelSettings:{enabled,minutes:1,amount:10}})},onChanged:{addListener:f=>{change=f}}},runtime:{sendMessage:async m=>{events.push(m);return{ok:true};}}}};
  vm.runInNewContext(source,context);
  return {events,location,set:(n,s,o="0",mode="normal")=>{now=n;spend=s;orders=o;tableMode=mode;},tick:async()=>{await tick();await flush();},ready:flush,pause:()=>{enabled=false;change({sentinelSettings:{newValue:{enabled:false,minutes:1,amount:10}}},"local");}};
}
test("content entry observes visible fixture, no URL/network/ad action, alerts once",async()=>{const x=fixture();await x.ready();x.set(30000,"105");await x.tick();assert.equal(x.events.length,0);x.set(60000,"110");await x.tick();assert.equal(x.events.length,1);assert.equal(x.events[0].type,"sentinel-alert");assert.match(x.events[0].key,/^[0-9a-f]{64}$/);assert.equal(x.events[0].delta,10);x.set(75000,"200");await x.tick();assert.equal(x.events.length,1);x.pause();x.set(150000,"250");await x.tick();assert.equal(x.events.length,1);});
test("content entry resets on unknown data, duplicate IDs, route and account change",async()=>{const x=fixture();await x.ready();x.set(30000,"105","0","duplicate");await x.tick();x.set(60000,"120");await x.tick();assert.equal(x.events.length,0);x.location.search="?aadvid=200002";x.set(90000,"140");await x.tick();assert.equal(x.events.length,0);x.location.search="?aadvid=200002&range=other";x.set(120000,"200");await x.tick();assert.equal(x.events.length,0);x.set(150000,"210","--");await x.tick();assert.equal(x.events.length,0);});

