"use strict";
const {tourAlarm,tourLabels,tourRest,tourMinutes,tourDeadline,timedOut,nextTimeoutCount,missingTabIds,tourRisk,tourDiagnostic} = globalThis.QcTour;

const idleUrl = () => chrome.runtime.getURL("idle.html");
const tourItem = state => state.tourQueue.find(item => item.id === state.tour.itemId);
const tourNext = state => state.tourQueue[(state.tourQueue.findIndex(item => item.id === state.tour.itemId)+1) % state.tourQueue.length];
const protectedTab = (state,id) => Boolean(state.tabs[id] || state.tour.tabId === id);
const tourAlert = (title,summary) => ({title,summary,priority:4,amount:0});
const noDiscard = id => chrome.tabs.update(id,{autoDiscardable:false}).catch(() => {});
const releaseDiscard = (id,entry) => chrome.tabs.update(id,{autoDiscardable:entry?.autoDiscardable ?? true}).catch(() => {});

async function probeTourPage(id,func,args = []) {
  let timer;
  try {
    const [result] = await Promise.race([
      chrome.scripting.executeScript({target:{tabId:id},func,args}),
      new Promise(resolve=>{timer=setTimeout(()=>resolve([]),500);}),
    ]);
    return result?.result || "";
  } catch { return ""; }
  finally { clearTimeout(timer); }
}

function tourTarget(item,day) {
  const dated = engine.buildTodayRefreshUrl(item.url,day,{alignSingleDay:true});
  const restored = engine.restoreOverallLockedParamsUrl(dated.url,item.lockedOverallParams);
  return engine.resetRefreshPageToFirst(restored.url).url;
}

async function queueTab(state,tab,watched) {
  if (!allowed(tab.url) || tourRisk(new URL(tab.url).pathname,"")) throw new Error("请打开可巡检的千川计划列表");
  const pages = activeRules(state).pages;
  const detected = engine.detectSourceChannel(tab.url,watched?.sourceLabel || "","",pages);
  let channel = watched?.latestRows?.[0]?.sourceChannel || detected.channel;
  if (channel === "quanyu") {
    const active = await probeTourPage(tab.id,selector=>[
      ...document.querySelectorAll(selector),
    ].map(node=>node.textContent).join(" "),[pages.activeSelector]);
    channel = engine.detectSourceChannel(tab.url,active,"",pages).channel;
  }
  if (!Object.hasOwn(tourLabels,channel)) throw new Error("请先选中乘方、全域控成本或放量视图");
  const lockedOverallParams = watched?.lockedOverallParams || engine.extractOverallLockedParams(tab.url);
  const item = {id:crypto.randomUUID(),channelKey:channel,channel:tourLabels[channel],url:tab.url,lockedOverallParams,updatedAt:Date.now()};
  item.url = tourTarget(item,engine.localDay());
  const station = QcTour.replaceStation(state.tourQueue,item);
  return {station,updated:station.id !== item.id};
}

async function scheduleTour(state) {
  const {tour,config} = state;
  if (config.runMode !== "single_tab_tour" || !tour.tabId ||
      !["idle","scan"].includes(tour.phase) || (tour.phase === "idle" && !state.tourQueue.length)) {
    await chrome.alarms.clear(tourAlarm);
    return;
  }
  const wake = engine.nextDndEndTimestamp(Date.now(),config);
  const materialStarted = state.tabs[tour.tabId]?.materialPending;
  const when = tour.phase === "scan" ? (materialStarted ? materialStarted + 25000 : wake === null ? tourDeadline(tour.started,tour.progress,tour.scanStage) : Date.now()) :
    Math.max(tour.nextAt || 0,wake === null ? 0 : wake+2000);
  const scheduled = Math.max(Date.now()+50,when);
  const current = await chrome.alarms.get(tourAlarm);
  if (current?.scheduledTime !== scheduled) await chrome.alarms.create(tourAlarm,{when:scheduled});
}

async function disconnectTour(state,reason) {
  if (!state.tour.tabId) return [];
  await releaseDiscard(state.tour.tabId,state.tabs[state.tour.tabId]);
  clearTab(state,state.tour.tabId);
  state.tour = {phase:"disconnected",reason,itemId:state.tour.itemId};
  await save(state,["tour","tabs",...tabStores]);
  await scheduleTour(state);
  return [{...tourAlert("🚨 挂机页已断开",reason),localOnly:true}];
}

async function reconcileTabs(state) {
  if (!Object.keys(state.tabs).length && !state.tour.tabId) return [];
  const existing = new Set((await chrome.tabs.query({})).map(tab => tab.id));
  const alerts = state.tour.tabId && !existing.has(state.tour.tabId) ? await disconnectTour(state,"专用挂机页已关闭") : [];
  const orphaned = missingTabIds(state.tabs,existing);
  if (orphaned.length) {
    for (const id of orphaned) clearTab(state,id);
    await save(state,["tabs",...tabStores]);
    await scheduleRefresh(state);
  }
  return alerts;
}

async function pauseTour(state,reason,risk = false) {
  const {tour} = state;
  if (tour.phase === "paused" && tour.reason === reason) return [];
  if (risk && tour.phase === "scan") QcTour.appendTrace(tour,{code:"blocked"});
  tour.phase = "paused";
  tour.reason = reason;
  tour.riskPaused = risk;
  await save(state,["tour"]);
  await scheduleTour(state);
  await chrome.tabs.sendMessage(tour.tabId,{type:"GUARD_STOP"}).catch(() => {});
  return risk ? [{...tourAlert("🚨 轮巡已暂停",reason+"，请在专用挂机页手动处理后恢复轮巡"),localOnly:true}] : [];
}

async function goIdle(state,wait) {
  const {tour} = state;
  const tab = await chrome.tabs.get(tour.tabId).catch(() => null);
  const url = tab?.pendingUrl || tab?.url;
  if (url !== idleUrl()) {
    const risk = tourRisk(allowed(url) ? new URL(url).pathname : "","") || (url && /\/login(?:[/?#]|$)/i.test(url) ? "登录失效" : "");
    if (risk) return pauseTour(state,risk,true);
    if (!allowed(url)) return disconnectTour(state,"专用挂机页已离开千川");
    const screenRisk = await checkCurrentTourRisk(tab.id);
    if (screenRisk) return pauseTour(state,screenRisk,true);
  }
  tour.phase = "idle";
  tour.reason = "";
  tour.riskPaused = false;
  tour.idleSince = Date.now();
  tour.nextAt = tour.idleSince+wait;
  delete tour.scanStage;
  delete tour.pagesScanned;
  delete tour.activeScanned;
  delete tour.trace;
  await save(state,["tour","tourQueue"]);
  if (url !== idleUrl()) {
    try { await chrome.tabs.update(tour.tabId,{url:idleUrl()}); }
    catch { return disconnectTour(state,"专用挂机页无法进入休眠"); }
  }
  await scheduleTour(state);
  return [];
}

async function completeTour(state,status,message = {}) {
  const item = tourItem(state), now = Date.now();
  const alerts = [];
  if (item) {
    QcTour.appendTrace(state.tour,{code:status === "timeout" ?
      (message.timedOut ? "watcher_timeout" : "alarm_timeout") : "done",stage:message.scanStage},now);
    item.trace = state.tour.trace;
    Object.assign(item,{status,lastScanAt:now,elapsedSec:Math.round((now-state.tour.started)/1000),
      pages:message.pagesScanned ?? state.tour.pagesScanned ?? 0,active:message.rows?.length ?? state.tour.activeScanned ?? 0,
      scanEngine:message.scanEngine || item.scanEngine || "dom_fallback",
      timeouts:nextTimeoutCount(item.timeouts,status)});
    if (status === "missing_columns") item.missingColumns = message.missing;
    else delete item.missingColumns;
    if (message.pagingNote) item.pagingNote = message.pagingNote;
    else delete item.pagingNote;
    if (status === "timeout") item.timeoutStage = QcTour.tourStage(message.scanStage || state.tour.scanStage);
    else delete item.timeoutStage;
    if (status !== "error") delete item.temporaryAnomalyRounds;
    if (status === "ok") {
      item.alerts = state.tabs[state.tour.tabId].currentAlerts;
      await clearPageAnomaly(state,state.tour.tabId,item,item);
      await recordHealth(state);
    } else if (state.config.anomalyAlertEnabled) {
      const kind = /登录/.test(message.anomaly || "") ? "login" : "page";
      alerts.push(...await recordHealth(state,kind,item.channel+" · "+QcTour.tourResultLabel(item)));
    }
  }
  return [...alerts,...await goIdle(state,tourRest(state.config))];
}

async function advanceTour(state,immediate = false) {
  const alerts = await reconcileTabs(state);
  const {tour,config} = state, now = Date.now();
  if (config.runMode !== "single_tab_tour" || !tour.tabId) return alerts;
  if (tour.phase === "scan") {
    const materialStarted = state.tabs[tour.tabId]?.materialPending;
    if (materialStarted) {
      if (now - materialStarted >= 25000) {
        delete state.tabs[tour.tabId].materialPending;
        await save(state,["tabs"]);
        return [...alerts,...await completeTour(state,"ok")];
      }
      await scheduleTour(state);
      return alerts;
    }
    if (isRefreshPausedByDnd(config,now)) return [...alerts,...await goIdle(state,0)];
    if (timedOut(now,tour.started,tour.progress,tour.scanStage)) return [...alerts,...await completeTour(state,"timeout")];
  } else if (tour.phase === "idle" && state.tourQueue.length && !isRefreshPausedByDnd(config,now) &&
      (immediate || tour.nextAt <= now)) {
    const tab = await chrome.tabs.get(tour.tabId).catch(() => null);
    if ((tab?.pendingUrl || tab?.url) !== idleUrl()) {
      if (!tab || !allowed(tab.pendingUrl || tab.url)) return [...alerts,...await disconnectTour(state,"专用挂机页已离开休眠页")];
      await scheduleTour(state);
      return alerts;
    }
    const item = tourNext(state);
    const started = Date.now();
    const target = tourTarget(item,engine.localDay(new Date(started)));
    Object.assign(tour,{phase:"scan",itemId:item.id,token:crypto.randomUUID(),started,progress:started,nextAt:0,
      scanStage:"header",pagesScanned:0,activeScanned:0,trace:[],healUsed:false,restarting:false,headerReadyAt:0,
      documentId:null,previousDocumentId:null});
    QcTour.appendTrace(tour,{code:"navigation"},started);
    const entry = state.tabs[tour.tabId];
    delete entry.missingColumns;
    Object.assign(entry,{lockedOverallParams:item.lockedOverallParams,lockedSubTab:item.lockedOverallParams?.uniVideoTab || "",
      lastLoadedAt:now,sourceLabel:item.channel});
    await save(state,["tour","tabs"]);
    await noDiscard(tour.tabId);
    try { await chrome.tabs.update(tour.tabId,{url:target}); }
    catch {
      QcTour.appendTrace(tour,{code:"navigation_failed"});
      item.trace = tour.trace;
      await save(state,["tourQueue"]);
      return [...alerts,...await disconnectTour(state,"专用挂机页无法打开巡检页面")];
    }
  }
  await scheduleTour(state);
  return alerts;
}

async function startTour(state,tab,sourceUrl) {
  if (state.tour.tabId) return [];
  if (state.popupQueue.activeTabId === tab.id) await clearWorkPopup(state);
  const now = Date.now();
  state.tabs[tab.id] ||= {lockedAt:now,lastScanAt:0,lastRefreshAt:now,url:tab.url,title:tab.title,autoDiscardable:tab.autoDiscardable};
  state.tour = {tabId:tab.id,phase:"idle"};
  if (sourceUrl) Object.assign(state.tour,{idleSince:now,nextAt:now});
  await noDiscard(tab.id);
  await save(state,["config","tabs","tour","tourQueue"]);
  await scheduleRefresh(state);
  if (sourceUrl) {
    await scheduleTour(state);
    return [];
  }
  return goIdle(state,tourRest(state.config));
}

async function migrateTour(state,preferred) {
  const candidates = [];
  if (state.tour.tabId) return {alerts:[],released:0};
  for (const [id,entry] of Object.entries(state.tabs)) {
    const tab = await chrome.tabs.get(Number(id)).catch(() => null);
    if (!tab || !allowed(tab.url)) continue;
    try { await queueTab(state,tab,entry); candidates.push(tab); } catch {}
  }
  const keep = candidates.find(tab => tab.id === preferred) || candidates[0];
  if (!keep) return {alerts:[],released:0};
  let released = 0;
  for (const id of Object.keys(state.tabs).map(Number)) {
    if (id === keep.id) continue;
    await releaseDiscard(id,state.tabs[id]);
    clearTab(state,id);
    released++;
    await chrome.tabs.sendMessage(id,{type:"GUARD_STOP"}).catch(() => {});
  }
  return {alerts:await startTour(state,keep),released};
}

async function tourView(state) {
  const {config,tour,tourQueue} = state;
  const ids = config.runMode === "single_tab_tour" ? (tour.tabId ? [tour.tabId] : []) : Object.keys(state.tabs).map(Number);
  const tabs = await Promise.all(ids.map(id=>chrome.tabs.get(id).catch(()=>null)));
  const windowIds = new Set(tabs.filter(Boolean).map(tab=>tab.windowId));
  const windows = await Promise.all([...windowIds].map(id=>chrome.windows.get(id).catch(()=>null)));
  const hint = tourNext(state)?.channel || "";
  const wake = engine.nextDndEndTimestamp(Date.now(),config);
  const queue = tourQueue.map(({url,lockedOverallParams,alerts,...item}) =>
    ({...item,columnWarning:item.missingColumns?.length ? engine.columnNotice(item.missingColumns) : ""}));
  return {tour:{...tour,riskPaused:tour.riskPaused ?? (tour.phase === "paused" && tour.reason !== "已手动暂停")},queue,
    currentChannel:tourItem(state)?.channel,nextChannel:hint,minutes:tourMinutes(queue.length,config),minimized:windows.some(QcTour.isMinimized),
    dndPaused:wake !== null,nextAt:Math.max(tour.nextAt || 0,wake === null ? 0 : wake+2000)};
}


async function healTourScan(state, sender, tour) {
  const now = Date.now();
  const item = tourItem(state);
  if (!tour || item?.channelKey !== "chengfang" || tour.healUsed || !sender.documentId ||
      tour.documentId !== sender.documentId || tour.pagesScanned || !tour.headerReadyAt ||
      now-tour.headerReadyAt < 22000 || isRefreshPausedByDnd(state.config,now) ||
      (engine.dateInUrl(sender.url) && engine.dateInUrl(sender.url) !== engine.localDay())) return {locked:true};
  const tab = await chrome.tabs.get(tour.tabId).catch(()=>null);
  if (!tab || tab.pendingUrl && tab.pendingUrl !== sender.url || tab.url !== sender.url ||
      !await checkMonitoredShop(state,tour.tabId,tab.url) || await checkCurrentTourRisk(tour.tabId)) return {locked:true};
  const oldToken = tour.token;
  Object.assign(tour,{healUsed:true,previousDocumentId:sender.documentId,restarting:true,token:crypto.randomUUID(),
    scanStage:"header",progress:now,headerReadyAt:0});
  delete tour.documentId;
  QcTour.appendTrace(tour,{code:"self_reload"});
  await save(state,["tour"]);
  await scheduleTour(state);
  try {
    await noDiscard(tour.tabId);
    await chrome.tabs.reload(tour.tabId);
    return {locked:false};
  } catch {
    Object.assign(tour,{restarting:false,token:oldToken,documentId:sender.documentId});
    delete tour.previousDocumentId;
    QcTour.appendTrace(tour,{code:"self_reload_failed"});
    await save(state,["tour"]);
    return {locked:true};
  }
}

async function updateTourTab(state,change,tab) {
  const url = change.url || tab.pendingUrl || tab.url;
  if (url === idleUrl()) return [];
  const path = (()=>{try{return new URL(url).pathname;}catch{return "";}})();
  const risk = tourRisk(path,"");
  if (risk) return pauseTour(state,risk,true);
  if (!allowed(url)) return disconnectTour(state,"专用挂机页已离开千川");
  if (!await checkMonitoredShop(state,tab.id,url)) return [];
  if (state.tour.phase === "scan" && change.status === "complete") {
    if (state.tour.restarting) {
      state.tour.restarting = false;
      await save(state,["tour"]);
    }
    await noDiscard(tab.id);
    await inject(tab.id);
  }
  return [];
}

async function checkCurrentTourRisk(id) {
  const tab = await chrome.tabs.get(id).catch(()=>null);
  const url = tab?.pendingUrl || tab?.url;
  if (!allowed(url)) return "";
  const text = await probeTourPage(id,()=>[
    document.title,...[...document.querySelectorAll("h1,h2,[role=alert],[role=dialog],[class*=captcha],iframe[src*=captcha]")]
      .filter(node=>node.getClientRects().length)
      .map(node=>node.matches("iframe") ? "安全验证" : node.textContent.slice(0,240)),
  ].join(" "));
  return tourRisk(new URL(url).pathname,text);
}

async function handleTourControl(state,message,fromPopup,idleTabId) {
  if (!fromPopup && state.tour.tabId !== idleTabId) throw new Error("此页不是专用挂机页");
  const alerts = await reconcileTabs(state);
  let released = 0;
  let queueChange;
  switch (message.type) {
    case "GUARD_TOUR_STATE": break;
    case "GUARD_TOUR_ADD": {
      if (!fromPopup) throw new Error("请从扩展弹窗加入队列");
      const tab = await chrome.tabs.get(message.tabId);
      const {station,updated} = await queueTab(state,tab,state.tabs[tab.id]);
      queueChange = {channel:station.channel,updated};
      await save(state,["tourQueue"]);
      if (message.bindOnly) await appendOperation(state,updated ? "更新监控页" : "绑定监控页",station.channel);
      if (updated && state.tour.phase === "scan" && state.tour.itemId === station.id) {
        alerts.push(...await goIdle(state,tourRest(state.config)));
      }
      if (!message.bindOnly && state.config.runMode === "single_tab_tour" && !state.tour.tabId) {
        if (Object.keys(state.tabs).length) {
          const migrated = await migrateTour(state,tab.id);
          released = migrated.released;
          alerts.push(...migrated.alerts);
        }
        if (!state.tour.tabId) alerts.push(...await startTour(state,tab));
      }
      break;
    }
    case "GUARD_TOUR_REMOVE":
      if (!fromPopup) throw new Error("请从扩展弹窗移出队列");
      {
        const index = state.tourQueue.findIndex(item => item.id === message.id);
        if (index < 0) break;
        const [removed] = state.tourQueue.splice(index,1);
        if (state.tour.itemId === message.id) {
          state.tour.itemId = state.tourQueue[(index-1+state.tourQueue.length)%state.tourQueue.length]?.id;
          if (state.tour.phase === "scan") alerts.push(...await goIdle(state,tourRest(state.config)));
        }
        await save(state,["tour","tourQueue"]);
        await scheduleTour(state);
      }
      break;
    case "GUARD_TOUR_MIGRATE": {
      if (!fromPopup) throw new Error("请从扩展弹窗迁移");
      state.config.runMode = "single_tab_tour";
      await save(state,["config"]);
      const migrated = await migrateTour(state,message.tabId);
      released = migrated.released;
      alerts.push(...migrated.alerts);
      break;
    }
    case "GUARD_TOUR_NEXT":
      if (state.tour.phase === "idle") alerts.push(...await advanceTour(state,true));
      break;
    case "GUARD_TOUR_PAUSE":
      if (!state.tour.tabId) throw new Error("请先加入轮巡队列");
      if (state.tour.phase === "paused") {
        const risk = await checkCurrentTourRisk(state.tour.tabId);
        if (risk) throw new Error(risk+"，请完成处理后再恢复");
        await recordHealth(state);
        alerts.push(...await goIdle(state,0));
        await appendOperation(state,"恢复挂机","恢复单页轮巡");
      } else {
        await pauseTour(state,"已手动暂停");
        await recordHealth(state);
        await appendOperation(state,"暂停挂机","手动暂停轮巡");
      }
      break;
    case "GUARD_TOUR_DIAGNOSTIC": {
      if (!fromPopup) throw new Error("请从扩展弹窗复制诊断摘要");
      const time = ts => ts ? new Date(ts).toLocaleTimeString("zh-CN",{hour12:false}) : "—";
      const entries = state.config.runMode === "single_tab_tour" ? state.tourQueue : Object.values(state.tabs).map(tab=>({
        channel:tab.sourceLabel || tourLabels[tab.columnChannel] || "【千川】",lastScanAt:tab.lastScanAt,
        pages:tab.pagesScanned,active:tab.summary?.active,missingColumns:tab.missingColumns,
      }));
      const diagnostic = tourDiagnostic(chrome.runtime.getManifest().version,state.config,entries,state.tour,
        time,line=>sanitizeDiagnostic(line,state.config,Infinity));
      const traces = state.tourQueue.map(item=>QcTour.formatTrace(item.channelKey,item.trace)).filter(Boolean);
      const activeTrace = QcTour.formatTrace(tourItem(state)?.channelKey,state.tour.trace);
      if (activeTrace) traces.push("进行中 "+activeTrace);
      return {diagnostic:sanitizeDiagnostic([diagnostic,...traces].join("\n"),state.config,Infinity),alerts,config:state.config};
    }
    default: throw new Error("不支持的轮巡操作");
  }
  return {view:await tourView(state),released,queueChange,alerts,config:state.config};
}
