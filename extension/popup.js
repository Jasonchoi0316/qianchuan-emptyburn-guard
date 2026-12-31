"use strict";
const get = id => document.getElementById(id);
const form = get("config");
let tabId, data, loaded = false;
let working = false;
const request = async (type, extra = {}) => {
  const response = await chrome.runtime.sendMessage({type, tabId, ...extra});
  if (!response?.ok) throw new Error(response?.error || "操作未完成");
  return response;
};
const report = text => { get("message").textContent = text; };
const time = value => value ? new Date(value).toLocaleTimeString("zh-CN", {hour12:false}) : "—";
function action(label, callback) {
  const button = document.createElement("button");
  button.type = "button";
  button.textContent = label;
  button.onclick = () => callback().catch(error => report(error.message));
  return button;
}
function addItems(container, items, muted = false) {
  container.replaceChildren();
  if (!items.length) {
    const empty = document.createElement("p");
    empty.textContent = "暂无";
    container.append(empty);
  }
  for (const item of items) {
    const article = document.createElement("article");
    const head = document.createElement("strong");
    head.textContent = (item.sourceLabel || "") + " " + (item.name || item.title || "页面提醒") + (item.planId ? " · " + item.planId : "");
    const details = document.createElement("p");
    details.textContent = muted ? "静音至 " + time(item.until) + (item.note ? " · " + item.note : "") : time(item.ts)+" · "+item.summary+(item.whitelisted ? " · 白名单标记" : "");
    const buttons = document.createElement("div");
    buttons.className = "actions";
    const update = async mode => { await request("GUARD_MUTE", {key:item.key, mode, targetTabId:item.sourceTabId}); await refresh(); };
    if (muted) buttons.append(action("恢复提醒", () => update("restore")));
    else if (item.key) {
      const copy = action("复制ID", async () => { await navigator.clipboard.writeText(item.planId); report("已复制计划 ID"); });
      copy.disabled = !item.planId;
      const locate = action("📍 定位该行", async () => {
        const payload = {sourceChannel:item.sourceChannel,sourceLabel:item.sourceLabel,planId:item.planId,name:item.name};
        const preview = await request("GUARD_LOCATE_IN_WORK_TAB", {...payload,preview:true});
        const copyId = async () => Boolean(item.planId && await navigator.clipboard.writeText(item.planId).then(() => true, () => false));
        // Copy a missing row before Chrome dismisses the popup on a window switch.
        let copied = !preview.foundRow && await copyId();
        const result = preview.foundWindow ? await request("GUARD_LOCATE_IN_WORK_TAB", payload) : preview;
        if (!result.foundRow && preview.foundRow) copied = await copyId();
        const label = item.sourceLabel || "对应渠道";
        if (result.foundRow) report("已切换到" + label + "操作窗并定位该行 ✓");
        else report((result.foundWindow ? "已切到" + label + "操作窗，该计划不在当前页" : "未找到已打开的" + label + "操作窗（未动挂机窗）") +
          (copied ? "，已复制计划ID " + item.planId + "，直接 Ctrl+V 搜索" : item.planId ? "，计划ID " + item.planId : ""));
      });
      const allow = action(item.idWhitelisted ? "已加白" : "加白",async () => {
        const {whitelist} = await request("GUARD_WHITELIST",{planId:item.planId});
        const input = form.elements.whitelist;
        if (dirty.has("whitelist")) input.value = [...new Set(input.value.split(/\r?\n/).map(line=>line.trim()).filter(Boolean).concat(item.planId))].join("\n");
        else input.value = whitelist;
        report("已加白 "+item.planId);
        await refresh();
      });
      allow.disabled = !item.planId || item.idWhitelisted;
      if (item.muted) buttons.append(action("恢复提醒",()=>update("restore")));
      else buttons.append(action("静音2h",()=>update("hours")),action("今日屏蔽",()=>update("day")));
      buttons.append(allow,locate,copy);
      if(String(item.type).startsWith('material_')) {
        head.textContent=item.label+' · '+head.textContent;
        buttons.append(action('🧹 打开素材抽屉',async()=>{
          await navigator.clipboard.writeText(item.materialId || item.planId).catch(()=>{});
          await request('GUARD_WORK_OPEN_MATERIAL',{alert:item});
        }));
      }
    }
    article.append(head, details, buttons);
    container.append(article);
  }
}

let operations = false;
let recordFingerprint = "";
const alertsReadKey = "qc_community_guard_alerts_read_at";
let alertsReadAt = 0, markAlertsOnLoad = false;
const unmutedRecords = (records, mutedKeys) => records.filter(item=>!mutedKeys.has(item.key));
function renderAlarmCount(records) {
  const count = records.filter(item=>item.ts > alertsReadAt).length;
  get("alarmCount").textContent = count;
  get("alarmCount").hidden = count === 0;
}
function markAlertsRead() {
  get("alarmCount").hidden = true;
  if (!data) { markAlertsOnLoad = true; return; }
  const mutedKeys = new Set(data.allMuted.map(item=>item.key));
  const records = unmutedRecords(data.records,mutedKeys);
  alertsReadAt = records.reduce((latest,item)=>Math.max(latest,Number(item.ts) || 0),Math.max(alertsReadAt,Date.now()));
  chrome.storage.local.set({[alertsReadKey]:alertsReadAt}).catch(error=>report(error.message));
}
const editable = "input[name],textarea[name],select[name]";
const dirty = new Set();
form.addEventListener("input", event => dirty.add(event.target.name));
form.addEventListener("change", event => dirty.add(event.target.name));
function selectPanel(panel) {
  for (const button of document.querySelectorAll("[data-panel]")) {
    const selected = button.dataset.panel === panel;
    button.setAttribute("aria-pressed",String(selected));
    get(button.dataset.panel).hidden = !selected;
  }
  document.querySelector("main").scrollTop = 0;
  if (panel === "logs") markAlertsRead();
  report("");
}
for (const button of document.querySelectorAll("[data-panel]")) button.onclick = () => selectPanel(button.dataset.panel);

function render() {
  const {config,tourView:view,guidance,totals,records,operationLogs,allMuted} = data;
  const {tour,queue} = view;
  const running = Boolean(tour.tabId && queue.length && ["scan","idle"].includes(tour.phase));
  const canBind = Boolean(data.bindable);
  get("lockStatus").textContent = running ? "挂机中" : "已暂停";
  get("lockStatus").dataset.running = String(running);
  get("refreshStatus").textContent = [QcTour.tourTopStatus(view),tour.reason].filter(Boolean).join(" · ");
  get("toggleLock").textContent = running ? "暂停挂机" : "开启挂机";
  get("toggleLock").disabled = working || !running && !queue.length;
  get("tourAdd").disabled = !canBind;
  get("tourNext").disabled = !queue.length || tour.phase !== "idle" || view.dndPaused;
  get("windowWarning").hidden = !view.minimized;
  get("scanSummary").textContent = data.monitorReason || "";
  get("scanSummary").hidden = !data.monitorReason;

  if (config.runMode === "multi_tab") {
    const locked = "已锁定 "+data.watchedCount+" 页";
    get("refreshStatus").textContent = data.dndRefreshPaused && data.watchedCount ?
      (data.tab ? "免打扰已暂停刷新（至 "+config.dndEnd+" 自动恢复） · "+locked :
        locked+" · 免打扰暂停刷新至 "+config.dndEnd) : locked;
    const notices = data.watchedTabs.filter(tab=>tab.offlineReason || tab.columnWarning);
    const summary = get("scanSummary");
    summary.hidden = !data.monitorReason && !notices.length;
    for (const tab of notices) {
      const note = document.createElement("span");
      note.textContent = tab.offlineReason || tab.columnWarning;
      if (tab.offlineReason) {
        note.className = "offline";
        note.append(" ",action("移除",async()=>{await request("GUARD_UNLOCK",{tabId:tab.tabId});await refresh();}));
      }
      summary.append(note);
    }
  }
  for (const input of form.querySelectorAll(editable)) {
    if (loaded && dirty.has(input.name)) continue;
    if (input.type === "checkbox") input.checked = Boolean(config[input.name]);
    else {
      const displayValue = String(config[input.name] ?? "");
      if (input.value !== displayValue) input.value = displayValue;
    }
  }
  loaded = true;

  const stages = [
    [queue.length > 0,"1. 绑定千川监控页",()=>get("tourAdd").click()],
    [guidance.started || running,"2. 开启挂机",()=>get("toggleLock").click()],
  ];
  get("guide").hidden = guidance.dismissed || stages.every(([done])=>done);
  if (!get("guide").hidden) get("guideSteps").replaceChildren(...stages.map(([done,label,next])=>{
    const button = action((done ? "✓ " : "")+label,async()=>next());
    button.disabled = Boolean(done) || label.startsWith("1.") && !canBind || label.startsWith("2.") && get("toggleLock").disabled;
    return button;
  }));
  get("tourQueue").replaceChildren(...["chengfang","quanyu_volume","quanyu_cost"].map(channel=>{
    const item = queue.find(station=>station.channelKey === channel);
    const row = document.createElement("li");
    const title = document.createElement("strong");
    title.textContent = QcTour.tourLabels[channel].slice(1,-1);
    const status = document.createElement("span");
    status.textContent = !item ? "待绑定" : tour.phase === "scan" && tour.itemId === item.id ?
      "巡检中 · "+(tour.pagesScanned || 0)+"页" :
      [item.lastScanAt && time(item.lastScanAt),item.pages != null && item.pages+"页",
        item.scanEngine === "fast_api" && item.status === "ok" ? "极速" : "",
        QcTour.tourQueueLabel(item)].filter(Boolean).join(" · ");
    row.append(title,status);
    if (item) {
      const remove = action("移出",()=>tourAction("GUARD_TOUR_REMOVE",{id:item.id}));
      remove.setAttribute("aria-label","移出"+title.textContent);
      row.append(remove);
    }
    return row;
  }));
  get("totals").replaceChildren(...[
    ["今日巡检",totals.scans+" 次"],["监测空烧",totals.plans+" 条"],["累计盯防","¥"+totals.amount.toFixed(2)],
  ].map(([label,value])=>{
    const tile = document.createElement("div");
    const count = document.createElement("strong");
    count.textContent = value;
    tile.append(label,count);
    return tile;
  }));

  const mutedKeys = new Set(allMuted.map(item=>item.key));
  renderAlarmCount(unmutedRecords(records,mutedKeys));
  const fingerprint = JSON.stringify([records,allMuted,operationLogs]);
  if (fingerprint === recordFingerprint) return;
  recordFingerprint = fingerprint;
  addItems(get("activeAlerts"),records.map(item=>({...item,muted:mutedKeys.has(item.key)})));
  addItems(get("mutedAlerts"),allMuted,true);
  get("mutedSection").hidden = !allMuted.length;
  const list = get("operationLogs");
  const logRows = document.createDocumentFragment();
  for (const entry of operationLogs) {
    const row = document.createElement("article");
    row.textContent = [new Date(entry.ts).toLocaleString("zh-CN",{hour12:false}),entry.action,entry.channel,entry.name,entry.planId,entry.detail,entry.result,entry.failure,entry.recovery].filter(Boolean).join(" · ");
    logRows.append(row);
  }
  list.replaceChildren(operationLogs.length ? logRows : "暂无操作日志");
}
let refreshInFlight = null;
let storageRefreshTimer = null;
async function refresh() {
  if (refreshInFlight) return refreshInFlight;
  refreshInFlight = (async () => {
    data = await request("GUARD_STATE");
    if (markAlertsOnLoad) {
      markAlertsOnLoad = false;
      markAlertsRead();
    }
    render();
  })().finally(() => { refreshInFlight = null; });
  return refreshInFlight;
}
function scheduleReactiveRefresh() {
  if (storageRefreshTimer) return;
  storageRefreshTimer = setTimeout(() => {
    storageRefreshTimer = null;
    refresh().catch(error => report(error.message));
  }, 150);
}
async function save(panel) {
  const fields = [...get(panel).querySelectorAll(editable)];
  for (const input of fields) {
    if (!input.checkValidity()) {
      if (input.closest("details")) input.closest("details").open = true;
      input.reportValidity();
      throw new Error("请检查设置项");
    }
  }
  const config = Object.fromEntries(fields.filter(input=>dirty.has(input.name)).map(input=>[
    input.name,input.type === "checkbox" ? input.checked : input.value,
  ]));
  await request("GUARD_CONFIG",{config});
  for (const field of Object.keys(config)) dirty.delete(field);
}
async function tourAction(type, extra) {
  const result = await request(type,extra);
  if (result.queueChange) {
    const {channel,updated} = result.queueChange;
    tourFeedback((updated ? "已更新" : "已绑定")+channel+"轮巡网址");
  }
  await refresh();
}
function tourFeedback(text,error = false) {
  const node = get("tourFeedback");
  node.textContent = text;
  node.dataset.error = String(error);
  node.hidden = !text;
}
get("tourAdd").onclick = () => tourAction("GUARD_TOUR_ADD",{bindOnly:true}).catch(error=>tourFeedback(error.message,true));
get("tourNext").onclick = () => tourAction("GUARD_TOUR_NEXT").catch(error=>tourFeedback(error.message,true));
get("closeGuide").onclick = async () => {
  try { await request("GUARD_GUIDE_CLOSE"); await refresh(); }
  catch (error) { report(error.message); }
};
for (const [id,showOperations] of [["showAlerts",false],["showOperations",true]]) {
  get(id).onclick = () => {
    operations = showOperations;
    get("showAlerts").setAttribute("aria-pressed",String(!operations));
    get("showOperations").setAttribute("aria-pressed",String(operations));
    get("alertRecords").hidden = operations;
    get("operationLogs").hidden = !operations;
  };
}

get("exportRecords").onclick = async () => {
  try {
    const kind = operations;
    const {entries} = await request("GUARD_EXPORT",{operations:kind});
    const format = get("exportFormat").value;
    const headers = kind ? ["时间","操作","渠道","计划名称","计划ID","触发原因与数据","结果","失败原因","恢复状态"] : ["时间","类型","渠道","计划ID","详情"];
    const rows = [headers,...entries.map(entry=>{
      const at = new Date(entry.ts).toLocaleString("zh-CN",{hour12:false});
      return kind ? [at,entry.action,entry.channel,entry.name,entry.planId,entry.detail,entry.result,entry.failure,entry.recovery] : [at,entry.title,entry.sourceLabel,entry.planId,entry.summary];
    })];
    const csvCell = value => {
      const safe = String(value ?? "");
      const escaped = /^[\s]*[=+\-@]|^[\t\r\n]/.test(safe) ? "'"+safe : safe;
      return '"'+escaped.replace(/"/g,'""')+'"';
    };
    const content = rows.map(row=>format === "csv" ? row.map(csvCell).join(",") :
      row.map(value=>String(value ?? "").replace(/[\t\r\n]+/g," ")).join("\t")).join("\r\n");
    const url = URL.createObjectURL(new Blob(["\ufeff",content],{type:format === "csv" ? "text/csv" : "text/plain"}));
    const link = document.createElement("a");
    link.href = url;
    link.download = (kind ? "操作日志" : "今日报警")+"."+format;
    link.click();
    setTimeout(()=>URL.revokeObjectURL(url),1000);
  } catch (error) { report(error.message); }
};
get("copyDiagnostic").onclick = async () => {
  try {
    const {diagnostic} = await request("GUARD_TOUR_DIAGNOSTIC");
    await navigator.clipboard.writeText(diagnostic);
    report("已复制脱敏诊断摘要");
  } catch (error) { report(error.message); }
};

get("toggleLock").onclick = async () => {
  if (working) return;
  working = true;
  render();
  try {
    const {tour} = data.tourView;
    if (tour.tabId) await request("GUARD_TOUR_PAUSE");
    else await request("GUARD_LOCK",{useQueue:true});
    await refresh();
  } catch (error) { report(error.message); }
  finally { working = false; render(); }
};
form.onsubmit = async event => {
  event.preventDefault();
  try {
    await save(event.submitter?.closest("section").id || (get("rules").hidden ? "notifications" : "rules"));
    await refresh();
    report("设置已保存");
  } catch (error) { report(error.message); }
};
get("testPopup").onclick = async () => {
  try {
    await save("notifications");
    const {shown} = await request("GUARD_TEST_POPUP");
    report(shown ? "已在操作窗弹出测试卡片 ✓" : "未找到未挂机的千川/罗盘操作窗（未动挂机窗）");
  } catch (error) { report(error.message); }
};
const pluginVersion = chrome.runtime.getManifest().version;
get("pluginVersion").textContent = "v"+pluginVersion;
chrome.storage.onChanged.addListener((changes,area)=>{
  if (area !== "local") return;
  if (Object.keys(changes).some(k => k !== alertsReadKey)) {
    scheduleReactiveRefresh();
  }
});

(async () => {
  const [tab] = await chrome.tabs.query({active:true, currentWindow:true});
  tabId = tab?.id;
  const stored = await chrome.storage.local.get(alertsReadKey);
  alertsReadAt = Number(stored[alertsReadKey]) || 0;
  markAlertsOnLoad ||= !get("logs").hidden;
  await refresh();
  setInterval(() => {
    if (data?.tourView && data.config?.runMode !== "multi_tab") {
      get("refreshStatus").textContent = [QcTour.tourTopStatus(data.tourView), data.tourView.tour.reason].filter(Boolean).join(" · ");
    }
  }, 1000);
  setInterval(() => refresh().catch(error => report(error.message)), 5000);
})().catch(error => report(error.message));
