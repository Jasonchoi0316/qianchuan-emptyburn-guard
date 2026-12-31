/* 本机通知，跨标签页去重，无远程服务。 */
"use strict";
let queue=Promise.resolve();
function serial(fn){queue=queue.catch(()=>{}).then(fn);return queue;}
const validKey=k=>typeof k==="string"&&/^[0-9a-f]{64}$/.test(k);
function trusted(sender){try{return sender.tab&&new URL(sender.url).hostname==="qianchuan.jinritemai.com";}catch{return false;}}
chrome.runtime.onMessage.addListener((msg,sender,respond)=>{
  if(!msg||!["sentinel-alert","sentinel-clear","sentinel-demo","sentinel-reset"].includes(msg.type))return false;
  if(["sentinel-alert","sentinel-clear"].includes(msg.type)&&(!trusted(sender)||!validKey(msg.key)))return false;
  if(["sentinel-demo","sentinel-reset"].includes(msg.type)&&sender.tab)return false;
  serial(async()=>{
    const data=await chrome.storage.local.get(["sentinelSettings","sentinelDedup"]);
    const records=data.sentinelDedup||{};
    if(msg.type==="sentinel-reset"){await chrome.storage.local.set({sentinelDedup:{},sentinelReset:Date.now()});return;}
    if(msg.type==="sentinel-demo"){await chrome.notifications.create("sentinel-demo-"+Date.now(),{type:"basic",iconUrl:"icon.png",title:"模拟空烧提醒",message:"示例：连续观察期间零成交，新增消耗已达到设置值。仅为演示。"});return;}
    if(!data.sentinelSettings?.enabled)return;
    if(msg.type==="sentinel-clear"){if(records[msg.key]){delete records[msg.key];await chrome.storage.local.set({sentinelDedup:records});}return;}
    if(records[msg.key]||!Number.isFinite(msg.delta)||msg.delta<0||!Number.isFinite(msg.minutes))return;
    await chrome.notifications.create("sentinel-"+msg.key,{type:"basic",iconUrl:"icon.png",title:"千川零成交空烧预警",message:String(msg.label||"当前可见商品").slice(0,60)+"：连续观察 "+msg.minutes+" 分钟，新增消耗 ¥"+msg.delta.toFixed(2)+"，成交仍为 0。请人工核查。"});
    records[msg.key]=Date.now();
    // 保存哈希而非账户或计划明文。上限防止本机存储无限增长。
    const keep=Object.entries(records).sort((a,b)=>b[1]-a[1]).slice(0,2000);
    await chrome.storage.local.set({sentinelDedup:Object.fromEntries(keep)});
  }).then(()=>respond({ok:true}),()=>respond({ok:false}));
  return true;
});
