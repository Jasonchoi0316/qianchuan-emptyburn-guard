/* 仅查看当前文档中已显示的表格；不点击，不请求网络，不自动切页。 */
(() => {
  "use strict";
  const E=globalThis.SentinelEngine, INTERVAL=15000;
  const spendHeaders=new Set(["消耗","消耗(元)","消耗（元）","实际消耗","实际消耗(元)","总消耗","广告消耗"]);
  const orderHeaders=new Set(["成交订单数","成交订单","支付订单数","支付订单","订单数","成交数","直接成交订单数"]);
  const idHeaders=new Map([["计划ID","plan"],["计划id","plan"],["广告计划ID","plan"],["素材ID","material"],["素材id","material"]]);
  const nameKinds=new Map([["计划名称","plan"],["广告计划名称","plan"],["计划","plan"],["任务名称","plan"],["任务","plan"],["素材名称","material"],["素材","material"]]);
  let cfg={...E.DEFAULTS},generation=0,states=new Map(),lastAccount=null,lastRoute=null,busy=false;
  function visible(e){if(!e||e.hidden||e.getAttribute("aria-hidden")==="true")return false;const s=getComputedStyle(e);return s.display!=="none"&&s.visibility!=="hidden"&&e.getClientRects().length>0;}
  const clean=s=>String(s||"").trim().replace(/\s+/g,"");
  function context(){
    const u=new URL(location.href);
    const id=u.searchParams.get("aadvid")||new URLSearchParams(u.hash.replace(/^.*?\?/,"")).get("aadvid");
    return id&&/^\d{5,25}$/.test(id)?id:null;
  }
  async function hash(value){
    const a=await crypto.subtle.digest("SHA-256",new TextEncoder().encode(value));
    return Array.from(new Uint8Array(a),n=>n.toString(16).padStart(2,"0")).join("");
  }
  function singletonIndex(headers,predicate){const i=headers.flatMap((h,k)=>predicate(h)?[k]:[]);return i.length===1?i[0]:-1;}
  function readRows(){
    const candidates=[],seen=new Set(),duplicates=new Set();
    const tableSelector="table,[role=table],[role=grid]";
    for(const table of document.querySelectorAll(tableSelector)){
      if(!visible(table))continue;
      let header,rows;
      if(table.tagName==="TABLE"){
        header=table.tHead&&table.tHead.rows.length===1?Array.from(table.tHead.rows[0].cells):null;
        rows=Array.from(table.tBodies).flatMap(b=>Array.from(b.rows).map(r=>[r,Array.from(r.cells)]));
      }else{
        const all=Array.from(table.querySelectorAll("[role=row]")).filter(r=>r.closest(tableSelector)===table&&visible(r));
        const fields=r=>Array.from(r.children).filter(c=>c.matches("[role=columnheader],[role=cell],[role=gridcell],[role=rowheader]"));
        const headers=all.filter(r=>fields(r).some(c=>c.matches("[role=columnheader]")));
        header=headers.length===1?fields(headers[0]):null;
        rows=all.filter(r=>!headers.includes(r)).map(r=>[r,fields(r)]);
      }
      if(!header||!header.length||header.some(c=>!visible(c)||(c.colSpan||1)!==1||(c.rowSpan||1)!==1))continue;
      const headings=header.map(c=>clean(c.innerText));
      const spend=singletonIndex(headings,x=>spendHeaders.has(x));
      const orders=singletonIndex(headings,x=>orderHeaders.has(x));
      const id=singletonIndex(headings,x=>idHeaders.has(x));
      const name=singletonIndex(headings,x=>nameKinds.has(x));
      if(spend<0||orders<0||id<0&&name<0)continue;
      for(const [tr,cells] of rows){
        if(!visible(tr)||cells.length!==headings.length||cells.some(c=>!visible(c)||(c.colSpan||1)!==1||(c.rowSpan||1)!==1))continue;
        let rawID=id>=0?clean(cells[id].innerText):"",kind=id>=0?idHeaders.get(headings[id]):null;
        if(!/^\d{5,30}$/.test(rawID)&&name>=0){
          const text=cells[name].innerText||"";
          const matches=Array.from(text.matchAll(/(?:^|\s|[（(])(?:计划|任务|素材)?\s*ID\s*[:：]?\s*(\d{5,30})(?!\d)/gi));
          if(matches.length!==1)continue;
          rawID=matches[0][1];kind=nameKinds.get(headings[name]);
        }
        if(!kind||!/^\d{5,30}$/.test(rawID))continue;
        const a=E.metric(cells[spend].innerText),o=E.metric(cells[orders].innerText,true);
        if(a===null||o===null)continue;
        const k=kind+":"+rawID;
        if(seen.has(k)){duplicates.add(k);continue;} seen.add(k);
        const label=name>=0?(cells[name].innerText||"").trim().split("\n")[0].slice(0,60):kind==="plan"?"计划":"素材";
        candidates.push({key:k,label,spend:a,orders:o});
      }
    }
    return candidates.filter(row=>!duplicates.has(row.key));
  }
  function reset(){states.clear();lastAccount=null;lastRoute=null;generation++;}
  function send(message){return chrome.runtime.sendMessage(message).catch(()=>{});}
  async function scan(){
    if(busy||!cfg.enabled)return;
    busy=true;const token=generation;
    try{
      const account=context();
      if(!account){states.clear();lastAccount=null;return;}
      const route=location.pathname+location.search+location.hash;
      if(account!==lastAccount||route!==lastRoute){states.clear();lastAccount=account;lastRoute=route;}
      const rows=readRows(), now=Date.now(), active=new Set(rows.map(r=>r.key));
      for(const key of states.keys())if(!active.has(key))states.delete(key);
      for(const row of rows){
        if(token!==generation||!cfg.enabled||context()!==account||location.pathname+location.search+location.hash!==route)break;
        const p=E.sample(states.get(row.key),row,now,cfg);
        if(p.state)states.set(row.key,p.state);else states.delete(row.key);
        if(p.alert||p.clear){
          const key=await hash(account+"|"+row.key);
          if(token!==generation||!cfg.enabled||context()!==account||location.pathname+location.search+location.hash!==route)break;
          await send({type:p.alert?"sentinel-alert":"sentinel-clear",key,label:row.label,delta:p.delta,minutes:cfg.minutes});
        }
      }
    }finally{busy=false;}
  }
  chrome.storage.local.get(["sentinelSettings"]).then(r=>{cfg=E.settings(r.sentinelSettings);reset();scan();}).catch(()=>{});
  chrome.storage.onChanged.addListener((changes,area)=>{
    if(area==="local"&&changes.sentinelSettings){cfg=E.settings(changes.sentinelSettings.newValue);reset();scan();}
    if(area==="local"&&changes.sentinelReset){reset();scan();}
  });
  setInterval(scan,INTERVAL);
})();
