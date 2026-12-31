(() => {
"use strict";

const tourAlarm = "qc_guard_tour";
const tourPageTimeout = 35000;
const tourStationTimeout = 240000;
const tourFirstScreenWait = 70000;
const tourStages = Object.freeze({header:"等待表头",prepare:"筛选排序",paging:"翻页中"});
const tourStageLimits = Object.freeze({header:85000,prepare:85000,paging:60000});
const tourStage = value => Object.hasOwn(tourStages,value) ? value : "header";
const traceLabels = Object.freeze({
  navigation:"打开巡检页", navigation_failed:"导航失败", watcher:"巡检脚本已连接",
  blocked:"页面异常、风险或日期不符", loading:"页面仍在加载中", empty_data:"表格为空数据态",
  unknown_running:"检测到行但未识别出在投状态", virtual_wake:"已唤醒虚拟表格",
  self_reload:"已原地刷新重试",self_reload_failed:"原地刷新失败", no_table:"未找到可见表格",
  no_header:"可见表格未识别到计划表头", missing_columns:"核心列缺失",
  prepare_degraded:"筛选排序未确认，已兜底直接读表",
  header_ready:"已识别计划表头", no_rows:"表头已识别，但没有可扫描的在投行",
  view_missing:"当前渠道不符，未找到目标视图控件", view_switch:"已请求切换目标视图",
  row_channel_mismatch:"已找到在投行，但行所属渠道不符", rows_ready:"已取得首屏在投行",
  unparsed_running:"有在投状态，但计划名或消耗无法解析", inactive_more_pages:"首屏无在投，后续页仍存在",
  zero_confirmed:"已确认首屏无在投计划",
  fast_api:"已命中网页内部数据通道极速直采", fast_fallback:"内部通道未命中，已自动降级读表格",
  script_error:"巡检脚本异常", watcher_timeout:"页面等待超时", alarm_timeout:"后台超时，未收到完成报告",
  done:"巡检结束",
});
const traceChannel = value => Object.hasOwn(tourLabels,value) || value === "quanyu" || value === "other" ? value : "";
function appendTrace(tour,event,now = Date.now()) {
  if (!Object.hasOwn(traceLabels,event?.code)) return false;
  const row = {code:event.code,stage:tourStage(event.stage || tour.scanStage),
    second:Math.max(0,Math.min(3600,Math.floor((now-(tour.started || now))/1000)))};
  const observed = traceChannel(event.observed);
  if (observed) row.observed = observed;
  if (row.code === "unknown_running" && Number.isSafeInteger(event.count) && event.count >= 0) row.count = event.count;
  const previous = tour.trace?.at(-1);
  if (previous?.code === row.code && previous.stage === row.stage && previous.observed === row.observed && previous.count === row.count) return false;
  const history = [...(tour.trace || []),row];
  tour.trace = history.length > 16 ? [history[0],...history.slice(-15)] : history;
  return true;
}
function formatTrace(channel,rows) {
  if (!Object.hasOwn(tourLabels,channel) || !Array.isArray(rows)) return "";
  const events = rows.filter(row=>Object.hasOwn(traceLabels,row?.code) && Number.isInteger(row.second) && row.second >= 0 && row.second <= 3600);
  if (!events.length) return "";
  return tourLabels[channel]+" "+events.slice(-16).map(row=>{
    const observed = traceChannel(row.observed);
    const label = tourLabels[observed] || ({quanyu:"全域未识别细分",other:"未识别"})[observed];
    return "+"+row.second+"s "+tourStages[tourStage(row.stage)]+"/"+(row.code === "unknown_running" && Number.isSafeInteger(row.count) && row.count >= 0 ? "检测到 "+row.count+" 行但未识别出在投状态" : traceLabels[row.code])+(label ? "（识别："+label+"）" : "");
  }).join(" → ");
}
const tourResultLabel = item => item.status === "timeout" ? "超时（"+tourStages[tourStage(item.timeoutStage)]+"）" :
  ({ok:"完成",error:"页面异常",out_of_date:"日期异常"})[item.status] || "待巡检";
function tourQueueLabel(item) {
  if (item.status === "timeout") {
    return item.timeouts >= 2 ? "连续加载超时（请检查网络或千川登录）" : "千川加载偏慢 · 下轮自动补扫";
  }
  if (item.status === "error" && item.temporaryAnomalyRounds === 1) return "千川接口偶发波动 · 下轮自动补扫";
  return item.columnWarning || tourResultLabel(item);
}
const tourLabels = {chengfang:"【千川乘方】",quanyu_cost:"【全域-控成本】",quanyu_volume:"【全域-放量】"};
const tourPageLimit = config => config.autoPagingEnabled === false ? 1 : config.maxScanPages || Infinity;
const tourPageDelay = (random = Math.random()) => 1500 + Math.floor(random * 1001);
const tourRest = (config, random = Math.random()) => Math.round((config.tourRestMinSec +
  (config.tourRestMaxSec - config.tourRestMinSec) * random) * 1000);
const tourMinutes = (count,config) => Math.ceil(count * (45 + (config.tourRestMinSec + config.tourRestMaxSec) / 2) / 60);
const tourRestBounds = [40,86400];
const validTourRest = value => value !== "" && value != null && Number.isInteger(Number(value)) &&
  Number(value)>=tourRestBounds[0] && Number(value)<=tourRestBounds[1];
const alignTourRest = (min,max) => ({tourRestMinSec:Number(min),tourRestMaxSec:Math.max(Number(min),Number(max))});
const isMinimized = win => win?.state === "minimized";
function tourTopStatus(view,now = Date.now()) {
  const {tour,queue,dndPaused,nextAt,currentChannel} = view;
  let label;
  if (tour.phase === "paused") label = tour.riskPaused ? "异常急停（待处理）" : "轮巡已暂停";
  else if (!tour.tabId) label = tour.phase === "disconnected" ? "轮巡已断开" : "轮巡未启动";
  else if (dndPaused) label = "免打扰暂停中";
  else if (tour.phase === "scan") label = "正在巡检"+(currentChannel || "");
  else if (!queue.length) label = "等待加入轮巡队列";
  else label = "下次巡检 "+Math.max(0,Math.ceil((nextAt-now)/1000))+" 秒";
  return label+" · 队列 "+queue.length+" 站";
}
const tourDeadline = (started,progress,stage) => Math.min(started + tourStationTimeout,
  progress + (Object.hasOwn(tourStageLimits,stage) ? tourStageLimits[stage] : tourPageTimeout));
const timedOut = (now,started,progress,stage) => now >= tourDeadline(started,progress,stage);
const nextTimeoutCount = (previous,status) => status === "timeout" ? (previous || 0) + 1 : status === "missing_columns" ? previous || 0 : 0;
const missingTabIds = (tracked,existing) => Object.keys(tracked).map(Number).filter(id => !existing.has(id));
function uniqueQueue(queue, valid) {
  const result = new Map();
  for (const item of Array.isArray(queue) ? queue : []) {
    if (!item || typeof item.id !== "string" || !Object.hasOwn(tourLabels,item.channelKey) || !valid(item)) continue;
    const old = result.get(item.channelKey);
    if (!old || (item.updatedAt || 0) >= (old.updatedAt || 0)) result.set(item.channelKey,item);
  }
  return [...result.values()];
}
function replaceStation(queue,item) {
  const index = queue.findIndex(entry=>entry.channelKey === item.channelKey);
  if (index === -1) queue.push(item);
  else queue[index] = {...item,id:queue[index].id};
  return index === -1 ? item : queue[index];
}
function tourRisk(path,text) {
  if (/\/(?:login|passport|signin|sso)(?:\/|$)/i.test(path) || /登录失效|登录已过期|请重新登录|请先登录|会话已过期/.test(text)) return "登录失效";
  if (/\/(?:403|forbidden|no-permission|access-denied)(?:\/|$)/i.test(path) || /无权限|没有权限|权限不足|无权访问|禁止访问/.test(text)) return "页面无权限";
  if (/\/(?:captcha|verify)(?:\/|$)/i.test(path) || /滑块|图形验证码|请输入验证码|安全验证|人机验证|风控验证|风险验证|人工验证/.test(text)) return "需要人工验证";
  return "";
}
function redactDiagnostic(value,config,limit = 80) {
  let message = String(value || "未知错误").replace(/https?:\/\/\S+/gi,"[地址已隐藏]")
    .replace(/\b(?:key|token)\s*=\s*[^&\s]+/gi,"[凭证已隐藏]");
  return message.slice(0,limit);
}
function tourDiagnostic(version,config,queue,tour,formatTime,sanitize) {
  const rows = queue.map(item => (item.channel || tourLabels[item.channelKey]) + " " + formatTime(item.lastScanAt) + " " +
    (item.elapsedSec ?? "—") + "秒/" + (item.pages ?? "—") + "页/" + (item.active ?? "—") + "在投/" +
    (item.missingColumns?.length ? "缺"+item.missingColumns.map(name=>"「"+name+"」").join("、")+"列，请检查自定义列模板" : tourResultLabel(item)));
  const lines = [
    "千川空烧哨兵 " + version,
    "模式 " + (config.runMode === "single_tab_tour" ? "单页分时轮巡" : "多页常驻") + " · 队列 " + queue.length + " 站",
    "翻页上限 " + (config.maxScanPages || "不限") + " · 休眠 " + config.tourRestMinSec + "～" + config.tourRestMaxSec + " 秒",
    "渠道 " + (rows.join("；") || "暂无"),
    "轮巡 " + (tour.phase || "未启动") + (tour.reason ? " · " + tour.reason : ""),
  ];
  return lines.map(line => sanitize(line)).join("\n");
}

const api = {tourAlarm,tourPageTimeout,tourStationTimeout,tourFirstScreenWait,tourLabels,tourStages,tourStage,tourStageLimits,tourResultLabel,tourQueueLabel,tourPageLimit,tourPageDelay,tourRest,tourMinutes,tourRestBounds,validTourRest,alignTourRest,isMinimized,tourTopStatus,tourDeadline,timedOut,nextTimeoutCount,missingTabIds,tourRisk,tourDiagnostic,redactDiagnostic,uniqueQueue,replaceStation,appendTrace,formatTrace};
if (typeof module !== "undefined") module.exports = api;
else globalThis.QcTour = api;
})();
