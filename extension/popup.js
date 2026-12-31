"use strict";
const E=globalThis.SentinelEngine,$=id=>document.getElementById(id);
let cfg={...E.DEFAULTS};
const notify=t=>{$("notice").textContent=t;};
function show(){ $("minutes").value=cfg.minutes;$("amount").value=cfg.amount;$("state").textContent=cfg.enabled?"监测已开启":"监测已暂停";$("toggle").textContent=cfg.enabled?"暂停监测":"开启监测";$("hint").textContent=cfg.enabled?"仅检测当前可识别的可见数据。":"开启后从当前数据开始计时。"; }
function inputs(){const m=Number($("minutes").value),a=Number($("amount").value);if(!Number.isInteger(m)||m<1||m>180||!Number.isFinite(a)||a<.01||a>100000){notify("请输入有效的时间与消耗。");return null;}return {minutes:m,amount:a};}
async function localReset(){const r=await chrome.runtime.sendMessage({type:"sentinel-reset"});if(!r?.ok)throw Error("reset");}
async function persist(next){await chrome.storage.local.set({sentinelSettings:next});await localReset();cfg=next;show();}
async function guarded(fn){try{await fn();}catch{notify("操作未完成，请重试。");}}
$("save").addEventListener("click",()=>guarded(async()=>{const data=inputs();if(!data)return;await persist({...data,enabled:cfg.enabled});notify("条件已保存，重新计时。");}));
$("toggle").addEventListener("click",()=>guarded(async()=>{const data=inputs();if(!data)return;await persist({...data,enabled:!cfg.enabled});notify(cfg.enabled?"已开启监测。":"已暂停并清空监测状态。");}));
$("reset").addEventListener("click",()=>guarded(async()=>{await localReset();notify("已清空提醒去重与计时状态。");}));
$("demo").addEventListener("click",()=>guarded(async()=>{const data=inputs();if(!data)return;const result=E.demo(data);if(!result.alert){notify("模拟未触发，请检查条件。");return;}const r=await chrome.runtime.sendMessage({type:"sentinel-demo"});notify(r?.ok?"已发送模拟提醒（无真实数据）。":"系统通知不可用；规则模拟已通过。");}));
chrome.storage.local.get("sentinelSettings").then(r=>{cfg=E.settings(r.sentinelSettings);show();}).catch(()=>notify("读取本机设置失败。"));
