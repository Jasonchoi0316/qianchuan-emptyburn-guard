/* 千川空烧监控助手社区版：独立、纯数据规则。 */
(function (root) {
  "use strict";
  const DEFAULTS = {enabled:false, minutes:10, amount:30};
  function settings(raw) {
    const r=raw||{};
    const minutes=Number(r.minutes), amount=Number(r.amount);
    return {enabled:r.enabled===true,minutes:Number.isFinite(minutes)&&minutes>=1&&minutes<=180?minutes:DEFAULTS.minutes,amount:Number.isFinite(amount)&&amount>=0.01&&amount<=100000?amount:DEFAULTS.amount};
  }
  function metric(value,integer=false) {
    if(typeof value!=="string"&&typeof value!=="number")return null;
    const s=String(value).trim().replace(/^[￥¥]/,"").replace(/\s*元$/,"");
    if(!/^(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d+)?$/.test(s)) return null;
    const n=Number(s.replace(/,/g,""));
    return Number.isFinite(n)&&n>=0&&(!integer||Number.isInteger(n))?n:null;
  }
  function sample(previous,row,now,cfg) {
    if(!cfg.enabled||!row||!Number.isFinite(now)||!Number.isFinite(row.spend)||row.spend<0||!Number.isInteger(row.orders)||row.orders<0)return {state:null,alert:false,clear:false};
    if(row.orders!==0)return {state:null,alert:false,clear:true};
    if(!previous||now<=previous.last||now-previous.last>90000||row.spend<previous.lastSpend){
      return {state:{start:now,base:row.spend,last:now,lastSpend:row.spend,alerted:false},alert:false,clear:!!previous&&row.spend<previous.lastSpend};
    }
    const s={...previous,last:now,lastSpend:row.spend};
    const increase=Number((row.spend-s.base).toFixed(2));
    const elapsed=now-s.start;
    if(!s.alerted&&elapsed>=cfg.minutes*60000){
      if(increase>=cfg.amount){s.alerted=true;return {state:s,alert:true,delta:increase,elapsed,clear:false};}
      return {state:{start:now,base:row.spend,last:now,lastSpend:row.spend,alerted:false},alert:false,clear:false};
    }
    return {state:s,alert:false,clear:false};
  }
  function demo(cfg) {
    const c=settings({...cfg,enabled:true}); let state=null,last={alert:false};
    const end=c.minutes*60000;
    for(let t=0;t<=end;t+=15000){
      last=sample(state,{spend:Math.round(c.amount*100*t/end)/100,orders:0},t,c);
      state=last.state;
    }
    if(!last.alert && end%15000!==0) last=sample(state,{spend:c.amount,orders:0},end,c);
    return last;
  }
  const api={DEFAULTS,settings,metric,sample,demo};
  if(typeof module==="object"&&module.exports)module.exports=api;else root.SentinelEngine=api;
})(typeof globalThis==="object"?globalThis:this);

