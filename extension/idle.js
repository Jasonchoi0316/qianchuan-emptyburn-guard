"use strict";
const get = id => document.getElementById(id);
async function update(type = "GUARD_TOUR_STATE") {
  const reply = await chrome.runtime.sendMessage({type});
  if (!reply?.ok) {
    get("feedback").textContent = reply?.error || "未连接到轮巡";
    get("nextNow").disabled = get("pause").disabled = true;
    return;
  }
  const {tour,queue,nextAt,nextChannel,dndPaused} = reply.view;
  get("feedback").textContent = "";
  const paused = tour.phase === "paused";
  get("next").textContent = paused ? tour.reason :
    "下一站 "+(nextChannel || "未加入队列")+" · "+Math.ceil(Math.max(0,nextAt-Date.now())/1000)+" 秒";
  get("nextNow").disabled = paused || dndPaused || !nextChannel || tour.phase !== "idle";
  get("pause").disabled = !tour.tabId;
  get("pause").textContent = paused ? "恢复轮巡" : "暂停轮巡";
  get("stations").replaceChildren(...queue.map(item=>{
    const node = document.createElement("li");
    const time = item.lastScanAt ? new Date(item.lastScanAt).toLocaleTimeString("zh-CN",{hour12:false}) : "—";
    node.textContent = item.channel+" · "+time+" · "+(item.elapsedSec ?? "—")+" 秒 · "+(item.pages ?? "—")+" 页 · "+
      (item.active ?? "—")+" 在投 · "+QcTour.tourQueueLabel(item)+(item.status !== "timeout" && item.pagingNote ? "（"+item.pagingNote+"）" : "");
    return node;
  }));
}
const send = type => update(type).catch(error=>{get("feedback").textContent = error.message;});
get("nextNow").onclick = () => send("GUARD_TOUR_NEXT");
get("pause").onclick = () => send("GUARD_TOUR_PAUSE");
send();
setInterval(()=>send(),1000);
