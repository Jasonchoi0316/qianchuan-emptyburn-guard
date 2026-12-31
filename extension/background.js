"use strict";
importScripts("burn-engine.js", "work-popup.js", "tour.js", "monitor-rules.js", "tour-background.js");
const engine = globalThis.QcGuard;
const keys = {
  journal:"qc_community_guard_journal_v1", guidance:"qc_community_guard_guidance_v1", health:"qc_community_guard_health_v1",
  columnIssues:"qc_community_guard_column_issues_v1",
  tourQueue: "qc_community_guard_tour_queue_v1", tour: "qc_community_guard_tour_v1",
  popupQueue: "qc_community_guard_popup_queue_v1",
  popupUi: "qc_community_guard_popup_ui_v1",
  dailyCooldowns: "qc_community_guard_daily_cooldowns_v1",
  dailyPlans: "qc_community_guard_daily_plans_v1",
  config: "qc_community_guard_config_v1", tabs: "qc_community_guard_watched_tabs_v1", anchors: "qc_community_guard_anchors_v1",
  snapshots: "qc_community_guard_snapshots_v1", settings: "qc_community_guard_plan_settings_v1",
  multi: "qc_community_guard_multiday_v1", muted: "qc_community_guard_muted_v1", cooldowns: "qc_community_guard_cooldowns_v1",
};
const tabStores = ["cooldowns"];
const alarmName = "qc_community_guard_refresh";

const maintenanceAlarm = "qc_community_guard_maintenance";
const validTime = value => /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value || "");
const whitelistEntries = text => text.split(/\r?\n/).map(line=>line.trim()).filter(Boolean);
const retentionMs = 30 * 86400000;

function isWhitelisted(config, planId, name) {
  const title = String(name || "").toLowerCase();
  const numericTokens = title.match(/\d+/g) || [];
  return whitelistEntries(config.whitelist).some(entry=>/^\d+$/.test(entry) ?
    entry === String(planId || "") || numericTokens.includes(entry) : title.includes(entry.toLowerCase()));
}

async function markStarted(state) {
  await recordHealth(state);
  state.guidance.started = true;
  await save(state,["guidance"]);
  await appendOperation(state,"开启挂机","开始单页轮巡");
}

function todayJournal(state, day = engine.localDay()) {
  if (state.journal.day !== day) Object.assign(state.journal,{day,scans:0,plans:{},alerts:[],materialReminders:{}});
  return state.journal;
}

function addBurnCoverage(journal, plan, cost, amount) {
  const existing = journal.plans[plan];
  const ranges = Array.isArray(existing) ? existing : Number.isFinite(existing) ? [[0,existing]] : [];
  const start = Math.max(0,engine.round2(cost-amount));
  const ordered = [...ranges,[start,cost]].sort(([a],[b])=>a-b);
  const merged = [];
  for (const range of ordered) {
    const prior = merged.at(-1);
    if (prior && range[0] <= prior[1]) prior[1] = Math.max(prior[1],range[1]);
    else merged.push([...range]);
  }
  journal.plans[plan] = merged;
}

function dailyTotals(journal) {
  const plans = Object.values(journal.plans);
  const amount = plans.reduce((sum,ranges)=>sum + (Array.isArray(ranges) ?
    ranges.reduce((subtotal,[start,end])=>subtotal+end-start,0) : ranges),0);
  return {scans:journal.scans,plans:plans.length,amount:engine.round2(amount)};
}

function pruneOperations(state, now = Date.now()) {
  const entries = state.journal.operations || [];
  state.journal.operations = entries.filter(entry=>entry.ts > now-retentionMs);
  return entries.length !== state.journal.operations.length;
}

async function appendOperation(state, action, detail) {
  pruneOperations(state);
  state.journal.operations.push({ts:Date.now(),action,detail});
  await save(state,["journal"]);
}

const hosts = new Set(["qianchuan.jinritemai.com", "compass.jinritemai.com", "ad.oceanengine.com"]);
const loginPath = value => /(?:^|\/)(?:login|passport|signin|sso)(?:\/|$)/i.test(value);
let stateQueue = Promise.resolve();

function allowed(rawUrl) {
  try {
    const url = new URL(rawUrl);
    return url.protocol === "https:" && hosts.has(url.hostname) && !url.port;
  } catch { return false; }
}
const storageKeyList = () => Object.values(keys);
const activeRules = () => QcMonitorRules.defaultRules;
function resolveShopId(state,rawUrl) {
  return QcMonitorRules.aadvid(rawUrl||"") || "";
}
async function checkMonitoredShop(state,id,rawUrl) {
  // Pure local page identity guard; no authorization service.
  if(!allowed(rawUrl)||loginPath(new URL(rawUrl).pathname))return false;
  const entry=state.tour.tabId===id?tourItem(state):state.tabs[id];
  if(!entry)return false;
  const a=QcMonitorRules.shopFromUrl(entry.url||""),b=QcMonitorRules.shopFromUrl(rawUrl);
  return !(a.specified&&!a.aadvid||b.specified&&!b.aadvid||a.aadvid&&b.aadvid!==a.aadvid);
}
let rawStoredCache = null;
let cachedRawConfigRef = null;
let cachedSanitizedConfig = null;
const popupSyncSignatures = new Map();

chrome.storage?.onChanged?.addListener?.((changes, area) => {
  if (area !== "local" || !rawStoredCache) return;
  const tracked = new Set(storageKeyList());
  for (const [storageKey, change] of Object.entries(changes)) {
    if (!tracked.has(storageKey)) continue;
    if (Object.hasOwn(change, "newValue")) rawStoredCache[storageKey] = change.newValue;
    else delete rawStoredCache[storageKey];
    if (storageKey === keys.config) { cachedRawConfigRef = null; cachedSanitizedConfig = null; }
  }
});

function runState(task) {
  const work = stateQueue.then(async () => {
    try {
      const stored = rawStoredCache || (rawStoredCache = await chrome.storage.local.get(storageKeyList()));
      const state = Object.fromEntries(Object.entries(keys).map(([name, key]) => [name, stored[key] || {}]));
      const popupQueue = stored[keys.popupQueue];
      state.popupQueue = {
        items: Array.isArray(popupQueue?.items) ? popupQueue.items : [],
        activeTabId: Number.isInteger(popupQueue?.activeTabId) ? popupQueue.activeTabId : null,
      };
      state.popupUi = {x:null,y:null,collapsed:false,...stored[keys.popupUi]};
      const rawConfig = stored[keys.config];
      if(rawConfig&&rawConfig===cachedRawConfigRef&&cachedSanitizedConfig){state.config={...cachedSanitizedConfig};}
      else{
        state.config=sanitizeConfig(rawConfig||{dndPauseRefresh:false,phaseOne:true});
        cachedRawConfigRef=rawConfig;cachedSanitizedConfig={...state.config};
      }
      const storedQueue = stored[keys.tourQueue];
      state.tourQueue = QcTour.uniqueQueue(storedQueue,item=>allowed(item.url));
      if (Array.isArray(storedQueue) && storedQueue.length !== state.tourQueue.length) await save(state,["tourQueue"]);
      const migrateMode = rawConfig?.runMode === "multi_tab" && !rawConfig.phaseOne;
      if (migrateMode) {
        state.config.runMode = "single_tab_tour";
        const {alerts} = await migrateTour(state);
        if (alerts.length) queueMicrotask(()=>deliverAlerts(alerts,state.config));
        if (state.tour.tabId || !Object.keys(state.tabs).length) state.config.phaseOne = true;
        else state.config.runMode = "multi_tab";
      }
      if (!rawConfig || migrateMode && state.config.phaseOne) await save(state,["config"]);
      return await task(state);
    } catch (error) {
      rawStoredCache = null;
      cachedRawConfigRef = null;
      cachedSanitizedConfig = null;
      throw error;
    }
  });
  stateQueue = work.catch(() => {});
  return work;
}
async function save(state, names) {
  const payload = Object.fromEntries(names.map(name => [keys[name], state[name]]));
  if (rawStoredCache) Object.assign(rawStoredCache, payload);
  if (names.includes("config")) { cachedRawConfigRef = null; cachedSanitizedConfig = null; }
  await chrome.storage.local.set(payload);
}
function tabStore(state, name, id) {
  return state[name][id] ||= {};
}
function clearTab(state, id) {
  delete state.tabs[id];
  for (const name of tabStores) delete state[name][id];
}
function prepareDailyCooldowns(state, day) {
  if (state.dailyCooldowns.day === day) return;
  const entries = {};
  if (!state.dailyCooldowns.day) {
    // Carry forward today's plan alerts from the previous per-tab format.
    for (const list of Object.values(state.cooldowns)) {
      for (const [key,item] of Object.entries(list)) {
        if (!/^(?:long_burn|short_burn|budget|low_roi):/.test(key) || engine.localDay(new Date(item.ts)) !== day) continue;
        const previous = entries[key];
        if (!previous || (key.startsWith("long_burn:") && item.stage > previous.stage) ||
            (item.stage >= previous.stage && item.ts > previous.ts)) entries[key] = item;
      }
    }
  }
  state.dailyCooldowns = {day,entries};
}
const planChannel = (rows,url) => rows?.[0]?.sourceChannel ||
  (allowed(url) ? engine.detectSourceChannel(url).channel : "other");

function prepareDailyPlans(state, day, now = Date.now()) {
  const prior = state.dailyPlans;
  if (prior.day === day && prior.anchors && prior.settings && prior.muted && prior.snapshots) return false;
  const fresh = {day,anchors:{},settings:{},muted:{},snapshots:{}};
  if (prior.day === day) Object.assign(fresh,prior);
  if (!prior.day) {
    for (const list of Object.values(state.anchors)) {
      for (const [key,anchor] of Object.entries(list)) {
        const previous = fresh.anchors[key];
        if (anchor.day === day && (!previous || anchor.anchorTs > previous.anchorTs ||
            (anchor.anchorTs === previous.anchorTs && anchor.anchorGmv > previous.anchorGmv))) fresh.anchors[key] = anchor;
      }
    }
    const settingsIds = Object.keys(state.settings).sort((a,b) =>
      (state.tabs[a]?.lastScanAt || 0) - (state.tabs[b]?.lastScanAt || 0));
    for (const id of settingsIds) {
      if (state.tabs[id]?.day && state.tabs[id].day !== day) continue;
      for (const [key,item] of Object.entries(state.settings[id])) {
        fresh.settings[key] = {...fresh.settings[key],...item};
      }
    }
    for (const list of Object.values(state.muted)) {
      for (const [key,item] of Object.entries(list)) {
        if (item.until > now && item.until > (fresh.muted[key]?.until || 0)) fresh.muted[key] = item;
      }
    }
    for (const [id,samples] of Object.entries(state.snapshots)) {
      const tab = state.tabs[id];
      const channel = planChannel(tab?.latestRows,tab?.url);
      (fresh.snapshots[channel] ||= []).push(...samples.filter(sample => sample.day === day));
    }
    for (const [channel,samples] of Object.entries(fresh.snapshots)) {
      fresh.snapshots[channel] = samples.sort((a,b) => a.ts-b.ts).slice(-40);
    }
  }
  state.dailyPlans = fresh;
  return true;
}
function sanitizeConfig(values) {
  const output = { ...engine.defaults };
  const limits = {
    materialAutoBurnThreshold:[.01,1e8], materialGeneralBurnThreshold:[.01,1e8], materialAutoLowRoiMinCost:[.01,1e8], materialAutoLowRoiFloor:[0,1000], materialBurnStep:[0,1e8], materialCooldownMin:[1,1440], materialScanMinPlanCost:[0,1e8], materialMaxPlansPerRound:[1,20],
    longBurnThreshold: [0.01, 1e8], longBurnStep: [0, 1e8], shortBurnThreshold: [0.01, 1e8],
    shortBurnWindowMin: [3, 30], shortBurnCooldownMin: [1, 1440], budgetWarnPercent: [1, 100],
    multiDayBurnThreshold:[0.01,1e8], multiDayBurnStep:[0,1e8], multiDayMinDays:[2,365], maxPages:[1,15], pageTurnDelaySec:[4,15],
    roiMinCost:[0.01,1e8], roiTargetRatio:[10,150], roiFloor:[0,1000], roiStepCost:[0,1e8], roiCooldownMin:[1,1440],
    refreshIntervalSec: [60, 86400], autoAdjustMuteHours: [0, 48], staleMinutes: [1, 1440],
    maxScanPages:[0,30], tourRestMinSec:QcTour.tourRestBounds, tourRestMaxSec:QcTour.tourRestBounds,
  };
  for (const [key, fallback] of Object.entries(engine.defaults)) {
    const value = values[key];
    if (typeof fallback === "boolean" && typeof value === "boolean") output[key] = value;
    else if (key === "roiFloor" && (value === "" || value === null)) output[key] = 0;
    else if (limits[key] && Number.isFinite(Number(value)) && value !== "") {
      const [min, max] = limits[key];
      output[key] = Math.max(min, Math.min(max, Number(value)));
    } else if (["dndStart","dndEnd"].includes(key)) {
      if (/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value || "")) output[key] = value;
    } else if (typeof fallback === "string" && typeof value === "string") output[key] = value.trim();
  }
  if (!["single_tab_tour","multi_tab"].includes(output.runMode)) output.runMode = engine.defaults.runMode;
  if (!["auto","target","floor"].includes(output.roiMode)) output.roiMode = engine.defaults.roiMode;
  if (output.runMode === "single_tab_tour") output.autoPagingEnabled = true;
  output.roiAlertEnabled = false;
  output.budgetAlertEnabled = false;
  output.phaseOne = Boolean(values.phaseOne);
  output.maxScanPages = Math.floor(output.maxScanPages);
  output.materialMaxPlansPerRound = Math.floor(output.materialMaxPlansPerRound);
  Object.assign(output,QcTour.alignTourRest(output.tourRestMinSec,output.tourRestMaxSec));
  return output;
}
const nextDue = (tab, config) => Math.max(tab.deferUntil || 0, tab.lastRefreshAt + config.refreshIntervalSec * 1000);
const isRefreshPausedByDnd = (config,now = Date.now()) => engine.nextDndEndTimestamp(now,config) !== null;
async function scheduleRefresh(state) {
  const online = Object.entries(state.tabs).filter(([id,tab]) => Number(id) !== state.tour.tabId && !tab.offlineReason).map(([,tab])=>tab);
  if (!online.length) { await chrome.alarms.clear(alarmName); return; }
  const due = Math.min(...online.map(tab => nextDue(tab,state.config)));
  const now = Date.now();
  const wakeAt = engine.nextDndEndTimestamp(now,state.config);
  const when = Math.max(now + 5000, wakeAt === null ? due : wakeAt + 2000);
  const current = await chrome.alarms.get(alarmName);
  if (wakeAt !== null) {
    if (current?.scheduledTime !== when) await chrome.alarms.create(alarmName,{when});
    return;
  }
  if (!current || current.scheduledTime < due || current.scheduledTime <= now || Math.abs(current.scheduledTime - when) > 1500) {
    await chrome.alarms.create(alarmName, {when});
  }
}
async function inject(id) {
  try {
    await chrome.scripting.executeScript({ target: {tabId: id}, files: ["burn-engine.js", "tour.js", "monitor-rules.js", "watcher-content.js"] });
  } catch {
    // Loading and protected browser documents are handled by the tab lifecycle.
  }
}

function pruneDaily(state, id, day, now) {
  const tab = state.tabs[id];
  if (tab.day === day) return;
  tab.day = day;
  tab.lastFingerprint = "";
  tab.lastChangeAt = now;
  tab.currentAlerts = [];
  tab.latestRows = [];
  tab.summary = null;
  for (const name of tabStores) delete state[name][id];
}
function money(amount) { return "¥" + amount.toFixed(2); }

function temporaryPageAnomaly(anomaly) {
  return anomaly !== engine.driftAnomaly && !QcTour.tourRisk("",anomaly) &&
    /服务异常|网络异常|接口报错|接口异常|加载失败|请求失败|系统异常|获取数据失败/.test(anomaly);
}
const pageAnomalyScope = (id,station) => station ? "channel:"+station.channelKey : "tab:"+id;
async function clearPageAnomaly(state,id,owner,station) {
  delete owner.temporaryAnomalyRounds;
  delete owner.pageAnomalyEpisode;
  if (!state.popupQueue?.items.length) return;
  const scope = pageAnomalyScope(id,station);
  const remaining = state.popupQueue.items.filter(item=>item.pageAnomalyScope !== scope);
  if (remaining.length === state.popupQueue.items.length) return;
  state.popupQueue.items = remaining;
  await save(state,["popupQueue"]);
  await updateVisiblePopup(state);
}
function pageAnomalyStillCurrent(state,card) {
  if (!card.pageAnomalyScope) return true;
  const [type,key] = card.pageAnomalyScope.split(":");
  const owner = type === "channel" ? state.tourQueue.find(item=>item.channelKey === key) : state.tabs[key];
  return owner?.pageAnomalyEpisode === card.pageAnomalyEpisode;
}

async function recordScan(state, id, message, url) {
  const tab = state.tabs[id];
  const now = Date.now(), day = engine.localDay(new Date(now)), config = state.config;
  const station = state.tour.tabId === id ? tourItem(state) : null;
  const pathname = new URL(url).pathname;
  const risk = QcTour.tourRisk(pathname,message.anomaly || "") ||
    (["登录失效","页面无权限","需要人工验证"].includes(message.risk) ? message.risk : "");
  const anomaly = loginPath(pathname) || risk === "登录失效" ? "千川登录失效，请重新登录" :
    risk || message.anomaly || "";
  prepareDailyPlans(state,day,now);
  prepareDailyCooldowns(state,day);
  const planCooldowns = state.dailyCooldowns.entries;
  pruneDaily(state, id, day, now);
  tab.lastScanAt = now;
  tab.url = url;
  if (tab.lockedSubTab === undefined && !anomaly) {
    const subTab = engine.extractOverallSubTab(url);
    if (subTab && subTab !== "2") tab.lockedSubTab = subTab;
  }
  tab.pagesScanned = message.pagesScanned || 1;
  tab.pagingNote = message.pagingNote || "";
  tab.scanEngine = message.scanEngine || "dom_fallback";
  tab.sourceLabel = message.sourceLabel || message.rows[0]?.sourceLabel || engine.detectSourceChannel(url).label;
  for (const [key, rec] of Object.entries(state.multi)) if (now - rec.lastSeenTs > 14 * 86400000) delete state.multi[key];
  const rows = message.rows;
  const journal = todayJournal(state,day);
  const {anchors,settings,muted,snapshots:buckets} = state.dailyPlans;
  const cooldowns = tabStore(state,"cooldowns",id);
  const channel = planChannel(rows,url);
  const snapshots = buckets[channel] ||= [];
  const alerts = [], currentAlerts = [];
  let adjusted = false;
  const totals = { active: rows.length, long: 0, short: 0, multi: 0, budget: 0, roi: 0 };

  function scheduleAlert(pool, key, alert, cooldownMin, stage = 1, cost = null, force = false) {
    const previous = pool[key];
    const stepped = cost !== null ? Number.isFinite(previous?.cost) && config.longBurnStep > 0 &&
      cost - previous.cost >= config.longBurnStep : stage > (previous?.stage || 1);
    if (!force && previous && !stepped && now - previous.ts < cooldownMin * 60000) return;
    pool[key] = { ts: now, stage, cost };
    alerts.push({priority:4,amount:0,...alert});
  }
  const urlDay = engine.dateInUrl(url);
  const date = urlDay || message.displayedDay;
  const outOfDate = Boolean(date && date !== day);
  const drifted = anomaly === engine.driftAnomaly;
  const fingerprint = JSON.stringify(rows.map(row => [row.key, row.cost, row.roi, row.netGmv, row.budget, row.targetRoi]));
  if (!drifted && fingerprint !== tab.lastFingerprint) {
    tab.lastFingerprint = fingerprint;
    tab.lastChangeAt = now;
  }
  if (anomaly) {
    const owner = station || tab;
    const pool = station ? (station.pageAnomalyCooldowns ||= {}) : cooldowns;
    const scope = pageAnomalyScope(id,station);
    const temporary = temporaryPageAnomaly(anomaly);
    owner.temporaryAnomalyRounds = temporary ? (owner.temporaryAnomalyRounds || 0)+1 : 0;
    owner.pageAnomalyEpisode ||= crypto.randomUUID();
    if (config.anomalyAlertEnabled) {
      const alert = {title:"🚨 千川页面异常",summary:anomaly,localOnly:state.tour.tabId === id,
        pageAnomalyScope:scope,pageAnomalyEpisode:owner.pageAnomalyEpisode,
        sourceChannel:station?.channelKey || channel,sourceLabel:tab.sourceLabel,sourceTabId:id};
      if (!temporary) {
        const key = anomaly === engine.driftAnomaly ? "anomaly-drift" : risk ? "anomaly:"+risk : "anomaly";
        scheduleAlert(pool,key,alert,15);
      }
      else if (owner.temporaryAnomalyRounds === 1) {
        scheduleAlert(pool,"anomaly-transient-notice",alert,15);
      } else {
        const notice = pool["anomaly-transient-notice"];
        scheduleAlert(pool,"anomaly-transient-popup",{
          ...alert,title:"⚠️ 千川页面连续异常",
          summary:anomaly+" · 可等待下轮补扫或刷新千川，恢复后自动消失",
          localOnly:alert.localOnly || Boolean(notice && now-notice.ts < 900000),
        },15);
      }
    }
  } else {
    if (!station) {
      if (!outOfDate && !message.timedOut) await clearPageAnomaly(state,id,tab);
      else delete tab.temporaryAnomalyRounds;
    }
    if (config.anomalyAlertEnabled && !isRefreshPausedByDnd(config,now) &&
        now - Math.max(tab.lastChangeAt || 0, tab.lastLoadedAt || tab.lockedAt) >= config.staleMinutes * 60000) {
      scheduleAlert(cooldowns,"stale", { title: "🚨 千川数据卡死", summary: "页面无刷新，且连续 " + config.staleMinutes + " 分钟没有数据变化" }, 15);
    }
  }
  if (!urlDay && outOfDate && date < day && !cooldowns["old-date"]) {
    scheduleAlert(cooldowns,"old-date", { title: "⚠️ 千川页面日期仍停留在昨日", summary: "请切回今天（当前 " + date + "）" }, 1440);
  }

  if (!outOfDate && !anomaly) {
    for (const row of rows) {
      const existing = settings[row.key] || {};
      const next = {...existing,lastCost:row.cost};
      const hasIncrease = engine.round2(row.cost-(existing.lastCost ?? 0)) > 0;
      const changes = [];
      for (const [field, label, threshold] of [["budget", "预算", 1], ["targetRoi", "目标ROI", 0.01]]) {
        if (!(row[field] > 0)) continue;
        if (existing[field] > 0 && engine.round2(Math.abs(row[field] - existing[field])) >= threshold) {
          changes.push(label + " " + existing[field] + "→" + row[field]);
          if (field === "budget") delete planCooldowns["budget:" + row.key];
        }
        next[field] = row[field];
      }
      settings[row.key] = next;
      const muteRecord = muted[row.key];
      const activeMute = muteRecord?.until > now ? muteRecord : null;
      const isManualMuted = Boolean(activeMute && activeMute.reason !== "auto_adjust");
      const manualRebasing = isManualMuted || Boolean(existing.wasManualMuted ||
        (existing.wasMuted && muteRecord?.reason !== "auto_adjust"));
      const justAdjusted = changes.length > 0 && config.autoAdjustMuteHours > 0 && !isManualMuted;
      if (justAdjusted) {
        const until = now + config.autoAdjustMuteHours * 3600000;
        muted[row.key] = { until, name:row.name, planId:row.planId, reason:"auto_adjust", sourceLabel:row.sourceLabel,
          note:changes.join(" · "),baseCost:row.cost,startedAt:now };
        adjusted = true;
      }
      const rebasing = manualRebasing || justAdjusted;
      next.wasManualMuted = isManualMuted;
      delete next.wasMuted;
      const previous = anchors[row.key];
      const long = Number.isFinite(row.orders) ? engine.updateBurnAnchorAndDetect(row, previous, config, now, day, rebasing) : {anchor:previous,burnAmount:null,burn:null,reset:false};
      if (long.anchor) anchors[row.key] = long.anchor;
      if ((previous && long.reset) || rebasing) {
        delete planCooldowns["long_burn:" + row.key];
        delete planCooldowns["short_burn:" + row.key];
        if (rebasing) delete planCooldowns["low_roi:" + row.key];
        next.observeFrom = now;
      }
      if (justAdjusted || isManualMuted) continue;
      if (manualRebasing) { delete muted[row.key]; continue; }
      const short = config.shortBurnEnabled && Number.isFinite(row.orders) ? engine.detectShortBurn(row, snapshots, config, now, day, next.observeFrom) : null;
      const longTriggered = Boolean(config.longBurnEnabled && Number.isFinite(row.orders) && long.burn);
      const multiKey=(resolveShopId(state,url)||"unknown")+"|"+channel+"|"+row.key;
      // Unknown evidence is not an observed zero day.
      const multi=Number.isFinite(long.burnAmount)&&Number.isFinite(row.orders)?
        engine.updateMultiDayBurn(state.multi[multiKey],long,day,now,config,rebasing||isManualMuted):{burn:null};
      if(multi.record)state.multi[multiKey]=multi.record;
      const multiTriggered=Boolean(config.multiDayBurnEnabled&&multi.burn);

      const cooling = activeMute?.reason === "auto_adjust";
      const breaker = cooling && (longTriggered || Boolean(short) || multiTriggered);
      if (cooling && !breaker) continue;
      delete muted[row.key];
      const suffix = breaker ? "（调价冷静期熔断）" : "";

      const details = {planId:row.planId,key:row.key,name:row.name,sourceChannel:row.sourceChannel,sourceLabel:row.sourceLabel,sourceTabId:id,currentCost:row.cost};
      const reasons = [];
      function note(metric, title, summary, {cooldownMin, stage, cost, priority, amount}) {
        totals[metric]++;
        reasons.push(summary+suffix);
        if (!hasIncrease && planCooldowns[metric + "_burn:" + row.key]) return;
        scheduleAlert(planCooldowns,metric + "_burn:" + row.key,
          { title, summary: row.name + " · " + summary + suffix, ...details, priority, amount, metric },
          cooldownMin, stage, cost, false);
      }
      if (longTriggered) {
        const burn = long.burn;
        const label = burn.kind === "zero_order" ? "0成交累计空烧 " : "距上单已空烧 ";
        const duration = burn.kind === "zero_order" ? "" : "已" + burn.idleMinutes + "分钟未出单 · ";
        note("long", "🔥 长线空烧", label + money(burn.burnAmount) + "（" + duration + "第" + burn.stage + "次提醒）",
          {cooldownMin:config.longBurnStep > 0 ? Infinity : 120,stage:burn.stage,priority:2,amount:burn.burnAmount});
      }
      if (short) note("short", "🚨 短时急烧", "近 " + short.elapsedMinutes + " 分钟突然空烧 " + money(short.deltaCost) +
        "（0 新增成交）｜今日总耗 " + money(row.cost),
        {cooldownMin:config.shortBurnCooldownMin,cost:row.cost,priority:3,amount:short.deltaCost});
      if(multiTriggered){
        const burn=multi.burn;
        note("multi","跨日空烧观察","已观测 "+burn.spanDays+" 日，累计 "+money(burn.totalBurn),
          {cooldownMin:120,stage:burn.stage,priority:2,amount:burn.todayBurn});
      }
      if (reasons.length) currentAlerts.push({ key: row.key, planId: row.planId, name: row.name, sourceChannel:row.sourceChannel, sourceLabel:row.sourceLabel, reasons });
    }
  }
  for (const [key, item] of Object.entries(muted)) {
    if (item.until > now) continue;
    if (item.reason === "auto_adjust" && settings[key]) delete settings[key].wasMuted;
    if (item.reason === "auto_adjust" || !(settings[key]?.wasManualMuted || settings[key]?.wasMuted)) delete muted[key];
  }
  if (!drifted) {
    buckets[channel] = engine.updateSnapshots(rows, snapshots, now, day,
      !outOfDate && !anomaly && config.shortBurnEnabled, adjusted);
    tab.latestRows = !outOfDate && !anomaly ? rows : [];
    tab.currentAlerts = currentAlerts;
  }
  if (!outOfDate && !anomaly) journal.scans++;
  for (const alert of alerts) {
    alert.shop = resolveShopId(state, url);
    journal.alerts.push(journalRecord(alert,now));
    alert.journaled = true;
    const {key,planId,amount,todayAmount,metric,currentCost} = alert;
    if (key && metric !== "budget" && metric !== "roi") {
      const plan = planId ? "id:"+planId : "key:"+key;
      addBurnCoverage(journal,plan,currentCost,todayAmount ?? amount);
    }
  }
  tab.summary = { ...totals, date: date || day, outOfDate, anomaly: anomaly || "" };
  await save(state, ["tabs", ...tabStores, "multi", "dailyCooldowns", "dailyPlans", "journal", ...(station && anomaly ? ["tourQueue"] : [])]);
  return { summary: tab.summary, alerts, config };
}

async function pickWorkPopupTab(state, alerts) {
  const tabs = await chrome.tabs.query({url:[...hosts].map(host => "https://" + host + "/*")});
  const focused = await chrome.windows.getLastFocused().catch(() => null);
  const channel = alerts[0]?.sourceChannel;
  const candidates = tabs.filter(tab => !protectedTab(state,tab.id) && allowed(tab.url) && !loginPath(new URL(tab.url).pathname));
  const rank = tab => tab.active ? (tab.windowId === focused?.id ? 2 : 1) : 0;
  candidates.sort((a,b) => rank(b)-rank(a));
  const first = candidates[0];
  if (!first || rank(first) === 2 || !channel) return first || null;
  for (const tab of candidates.filter(tab => rank(tab) === rank(first))) {
    const source = engine.detectSourceChannel(tab.url).channel;
    if (source === channel) return tab;
    if (source === "quanyu" && ["quanyu_cost","quanyu_volume"].includes(channel)) {
      const [probe] = await chrome.scripting.executeScript({target:{tabId:tab.id},func:workPageProbe,args:["","",false,channel]}).catch(() => []);
      if (probe?.result?.eligible) return tab;
    }
  }
  return first;
}
const popupCardId = alert => (alert.pageAnomalyScope || alert.key || alert.title) + "::" + alert.title;
const popupEnabled = state => state.config.workPopupEnabled && state.popupQueue.items.length > 0;
function freshPopupItems(items, now = Date.now()) {
  const day = engine.localDay(new Date(now));
  return items.filter(item => item.day === day && now - item.ts <= 86400000);
}
async function enqueuePopupAlerts(state, alerts) {
  const now = Date.now(), day = engine.localDay(new Date(now));
  const byId = new Map(freshPopupItems(state.popupQueue.items,now).map(item => [item.cardId,item]));
  for (const alert of alerts) {
    const cardId = popupCardId(alert);
    byId.set(cardId,{...alert,cardId,day,ts:now});
  }
  state.popupQueue.items = [...byId.values()].sort(engine.compareAlerts).slice(0,50);
  await save(state,["popupQueue"]);
}
async function clearWorkPopup(state) {
  const {activeTabId} = state.popupQueue;
  if (activeTabId === null) return;
  popupSyncSignatures.delete(activeTabId);
  if (!state.tabs[activeTabId]) {
    await chrome.scripting.executeScript({target:{tabId:activeTabId},func:renderWorkPopup,args:[[],"",true]}).catch(() => {});
  }
  state.popupQueue.activeTabId = null;
  await save(state,["popupQueue"]);
}
async function syncWorkPopupToTab(state, targetTab) {
  const fresh = freshPopupItems(state.popupQueue.items);
  if (fresh.length !== state.popupQueue.items.length) {
    state.popupQueue.items = fresh;
    await save(state,["popupQueue"]);
  }
  if (!popupEnabled(state)) {
    await clearWorkPopup(state);
    return false;
  }
  if (!targetTab?.id || protectedTab(state,targetTab.id) || !allowed(targetTab.url) ||
      loginPath(new URL(targetTab.url).pathname)) return false;
  if (state.popupQueue.activeTabId !== targetTab.id) await clearWorkPopup(state);
  const signature = JSON.stringify([targetTab.url, state.popupQueue.items, state.popupUi]);
  if (state.popupQueue.activeTabId === targetTab.id && popupSyncSignatures.get(targetTab.id) === signature) return true;
  const [result] = await chrome.scripting.executeScript({
    target:{tabId:targetTab.id},func:renderWorkPopup,args:[state.popupQueue.items,targetTab.url,true,state.popupUi],
  }).catch(() => []);
  if (result?.result !== true) {
    popupSyncSignatures.delete(targetTab.id);
    return false;
  }
  popupSyncSignatures.set(targetTab.id, signature);
  state.popupQueue.activeTabId = targetTab.id;
  await save(state,["popupQueue"]);
  return true;
}
async function showWorkPopupInTab(state, alerts) {
  const current = alerts.filter(alert=>pageAnomalyStillCurrent(state,alert));
  if (alerts.length && !current.length) return false;
  await enqueuePopupAlerts(state,current);
  const tab = popupEnabled(state) ? await pickWorkPopupTab(state,state.popupQueue.items) : null;
  return syncWorkPopupToTab(state,tab);
}
async function updateVisiblePopup(state, senderTabId) {
  const id = state.popupQueue.activeTabId;
  if (id === null) return;
  if (!state.popupQueue.items.length && id === senderTabId) {
    state.popupQueue.activeTabId = null;
    await save(state,["popupQueue"]);
    return;
  }
  const tab = state.popupQueue.items.length ? await chrome.tabs.get(id).catch(() => null) : null;
  await syncWorkPopupToTab(state,tab);
}
function sanitizeDiagnostic(value,config,limit=80) {
  return QcTour.redactDiagnostic(value,config,limit);
}
function journalRecord({key,title,summary,name,planId,sourceChannel,sourceLabel,sourceTabId,shop},ts) {
  return {ts,key,title,summary,name,planId,sourceChannel,sourceLabel,sourceTabId,shop};
}

function collectMaterialAlerts(state,scans,id,url) {
  const journal=todayJournal(state), now=Date.now(), config=state.config, alerts=[];
  journal.materialReminders ||= {};
  for(const scan of scans.slice(0,20)) {
    const plan=state.tabs[id]?.latestRows?.find(p=>String(p.planId)===String(scan.planId));
    if(!plan) continue;
    for(const m of (scan.materials || []).slice(0,500)) {
      if(m.adId && String(m.adId)!==String(plan.planId)) continue;
      const r=engine.detectMaterialBurn(m,plan,config); if(!r) continue;
      const key='mat:'+plan.key+':'+(m.materialId || m.materialName), prev=journal.materialReminders[key];
      if(prev && (now-prev.ts<config.materialCooldownMin*60000 || config.materialBurnStep>0 && r.cost-prev.cost<config.materialBurnStep)) continue;
      journal.materialReminders[key]={ts:now,cost:r.cost};
      const a={type:r.kind,label:r.label,priority:r.priority,planId:plan.planId,name:plan.name,sourceChannel:plan.sourceChannel,sourceLabel:plan.sourceLabel,key:plan.key,sourceTabId:id,materialId:m.materialId,materialName:m.materialName,materialSource:m.materialSource,categoryLabel:r.categoryLabel,amount:r.cost,orders:r.orders,roi:r.roi,drawerUrl:engine.buildUniMaterialDrawerUrl(url,plan.planId),title:r.label+' · '+plan.name+' · '+plan.planId};
      a.summary=engine.materialSummary(a);alerts.push(a);
    }
  }
  return alerts;
}
async function deliverAlerts(alerts, config) {
  if (!alerts?.length) return;
  const sorted = [...alerts].sort(engine.compareAlerts);
  const ts = Date.now();
  const records = sorted.filter(alert=>!alert.journaled);
  if (records.length) await runState(async state=>{
    const day = engine.localDay(new Date(ts));
    if (day !== engine.localDay()) return;
    todayJournal(state,day).alerts.push(...records.map(alert=>journalRecord(alert,ts)));
    await save(state,["journal"]);
  }).catch(console.error);
  let popupTimeout;
  const cards = sorted;
  const popup = config.workPopupEnabled && cards.length && Promise.race([
    runState(state => state.config.workPopupEnabled && showWorkPopupInTab(state,cards)),
    new Promise(resolve => { popupTimeout = setTimeout(resolve,5000); }),
  ]).finally(() => clearTimeout(popupTimeout));
  if(config.localNotifyEnabled){
    for(const alert of sorted.slice(0,5)){
      await chrome.notifications.create({type:"basic",iconUrl:"icons/icon48.png",title:String(alert.title||"千川空烧提醒").slice(0,90),message:String(alert.summary||"请核查").slice(0,230)}).catch(()=>{});
    }
  }
  await Promise.resolve(popup).catch(()=>{});

}

function columnChannel(state,id,message,url) {
  const tab = state.tabs[id];
  return (state.tour.tabId === id && tourItem(state)?.channelKey) ||
    (Object.hasOwn(tourLabels,message.sourceChannel) && message.sourceChannel) ||
    tab.latestRows?.[0]?.sourceChannel || engine.detectSourceChannel(url,tab.sourceLabel || "").channel;
}

async function handleColumnReport(state,id,message,url) {
  const tab = state.tabs[id], channel = columnChannel(state,id,message,url);
  const missing = engine.missingColumnNames.filter(name=>Array.isArray(message.missing) && message.missing.includes(name));
  if (!missing.length) throw new Error("缺列结果无效");
  const now = Date.now(), config = state.config;
  const notify = Boolean(config.localNotifyEnabled || config.workPopupEnabled);
  const result = engine.updateColumnIssue(state.columnIssues[channel],missing,now,notify);
  state.columnIssues[channel] = result.issue;
  Object.assign(tab,{missingColumns:missing,columnChannel:channel,lastScanAt:now,pagingSince:0});
  await save(state,["tabs","columnIssues"]);
  const alerts = result.alert ? [{title:"⚠️ 自定义列缺失",sourceLabel:tourLabels[channel] || tab.sourceLabel || "【千川】",
    summary:engine.columnNotice(missing),priority:4,amount:0}] : [];
  if (state.tour.tabId === id) alerts.push(...await completeTour(state,"missing_columns",{missing}));
  return {locked:false,config,alerts,code:"MISSING_COLUMNS"};
}

async function recoverColumns(state,id,message,url) {
  if (!message.checkedColumns || message.risk || message.anomaly) return;
  const tab = state.tabs[id], channel = columnChannel(state,id,message,url);
  const changed = tab.missingColumns || state.columnIssues[channel];
  delete tab.missingColumns;
  delete state.columnIssues[channel];
  if (changed) await save(state,["tabs","columnIssues"]);
}

async function mutePlan(state, message) {
  const key = message.key;
  if (typeof key !== "string" || !/^(?:id|name):.+/.test(key)) throw new Error("无效的计划");
  const now = Date.now();
  prepareDailyPlans(state,engine.localDay(new Date(now)),now);
  const {muted,settings} = state.dailyPlans;
  const wasAuto = muted[key]?.reason === "auto_adjust";
  if (message.mode === "restore") {
    delete muted[key];
  } else if (["hours", "day"].includes(message.mode)) {
    const find = tab => tab?.latestRows?.find(item => item.key === key);
    const row = find(state.tabs[message.targetTabId ?? message.tabId]) || Object.values(state.tabs).map(find).find(Boolean) ||
      state.tourQueue.flatMap(item => item.alerts || []).find(item => item.key === key) || todayJournal(state).alerts.find(item=>item.key === key);
    if (!row) throw new Error("计划已离开当前列表");
    muted[key] = { until:message.mode === "day" ? new Date(now).setHours(23,59,59,999) : now + 7200000,
      name:row.name, planId:row.planId, sourceLabel:row.sourceLabel, reason: message.mode === "day" ? "manual_day" : "manual_2h" };
    for (const tab of Object.values(state.tabs)) {
      if (tab.currentAlerts) tab.currentAlerts = tab.currentAlerts.filter(item => item.key !== key);
    }
    for (const item of state.tourQueue) if (item.alerts) item.alerts = item.alerts.filter(row => row.key !== key);
  } else throw new Error("无效的静音操作");
  settings[key] = { ...settings[key], wasManualMuted:message.mode !== "restore" || !wasAuto, observeFrom:now };
  delete settings[key].wasMuted;
  const stores = ["tabs", "dailyPlans", "multi", "tourQueue"];
  const items = state.popupQueue.items.filter(item => item.key !== key);
  if (message.mode !== "restore") {
    for(const k of Object.keys(state.multi))if(k.endsWith("|"+message.key))delete state.multi[k];
    if (items.length !== state.popupQueue.items.length) {
      state.popupQueue.items = items;
      stores.push("popupQueue");
    }
  }
  await save(state,stores);
  if (stores.includes("popupQueue")) await updateVisiblePopup(state);
  return {};
}

chrome.runtime.onMessage.addListener((message, sender, respond) => {
  if (typeof message?.type === "string" && message.type.startsWith("GUARD_TOUR_")) {
    const fromPopup = sender.url === chrome.runtime.getURL("popup.html");
    const fromIdle = sender.url === idleUrl() && sender.frameId === 0 && sender.tab?.id;
    if (!fromPopup && !fromIdle) { respond({ok:false}); return; }
    runState(state => handleTourControl(state,message,fromPopup,fromIdle)).then(async ({alerts,config,...data}) => {
      await deliverAlerts(alerts,config);
      respond({ok:true,...data});
    },error=>respond({ok:false,error:error.message})).catch(()=>respond({ok:false}));
    return true;
  }
  if (message?.type === "GUARD_SLEEP") {
    if (!sender.tab?.id || sender.frameId !== 0 || !allowed(sender.url)) {
      respond({ok:false});
      return;
    }
    const ms = Math.max(50,Math.min(20000,Math.round(Number(message.ms) || 0)));
    setTimeout(() => respond({ok:true}),ms);
    return true;
  }

  if(message?.type==='GUARD_WORK_OPEN_MATERIAL') {
    if(sender.url!==chrome.runtime.getURL('popup.html') && (!sender.tab?.id || sender.frameId!==0 || !allowed(sender.url))) return;
    runState(async state=>{
      if(sender.tab && protectedTab(state,sender.tab.id)) throw Error('挂机窗不可执行此操作');
      const a=message.alert || message;
      const url=new URL(a.drawerUrl);
      if(!allowed(url.href) || !/\/uni-prom(?:\/|$)/.test(url.pathname) || /(?:delete|remove|pause|edit|update|create|enable|disable|save)/i.test(url.pathname) || url.searchParams.get('adid')!==String(a.planId)) throw Error('无效的素材地址');
      const work=(await chrome.tabs.query({})).find(t=>!protectedTab(state,t.id) && allowed(t.url || '') && /\/uni-prom/.test(t.url) && new URL(t.url).searchParams.get('aavid')===url.searchParams.get('aavid'));
      await chrome.tabs.create({url:url.href,active:true,...(work?{windowId:work.windowId}:{})});return {};
    }).then(r=>respond({ok:true,...r}),e=>respond({ok:false,error:e.message})); return true;
  }
  if(message?.type==='GUARD_MATERIAL_SCAN') {
    if(!sender.tab?.id || sender.frameId!==0 || !allowed(sender.url)) return;
    runState(async state=>{
      const id=sender.tab.id, tab=state.tabs[id], tour=state.tour.tabId===id?state.tour:null;
      if(!tab || !tab.materialPending || tour && message.tourToken!==tour.token || !await checkMonitoredShop(state,id,sender.url)) return {alerts:[]};
      delete tab.materialPending;
      const alerts=collectMaterialAlerts(state,message.materialScans || [],id,sender.url);
      tab.materialDiag=message.materialDiag;
      await save(state,['tabs','journal']);
      if(tour) alerts.push(...await completeTour(state,'ok',{}));
      return {alerts,config:state.config};
    }).then(async r=>{respond({ok:true});await deliverAlerts(r.alerts,r.config);},e=>respond({ok:false,error:e.message}));return true;
  }
  if (["GUARD_SCAN","GUARD_WATCH_STATUS","GUARD_PAGING_STATE","GUARD_SCAN_TRACE","GUARD_SCAN_HEAL"].includes(message?.type)) {
    const id = sender.tab?.id;
    if (!id || sender.frameId !== 0 || !allowed(sender.url)) { respond({ok:false, locked:false}); return; }
    runState(async state => {
      if (!state.tabs[id] || state.tabs[id].offlineReason) return { locked:false };
      if (!await checkMonitoredShop(state,id,sender.url)) return {locked:false,code:"UNAUTHORIZED"};
      const tour = state.tour.tabId === id ? state.tour : null;
      if (tour && (tour.phase !== "scan" || tour.restarting ||
          tour.previousDocumentId && tour.previousDocumentId === sender.documentId ||
          tour.healUsed && tour.documentId && tour.documentId !== sender.documentId)) return {locked:false};
      if (message.type === "GUARD_WATCH_STATUS") {
        if (tour) {
          tour.documentId = sender.documentId;
          QcTour.appendTrace(tour,{code:"watcher"});
          await save(state,["tour"]);
        }
        return { locked:true, config:state.config, lockedSubTab:state.tabs[id].lockedSubTab || "",
        tourToken:tour?.token, healUsed:tour?.healUsed, tourChannel:tour && tourItem(state)?.channelKey,
        rules:activeRules(state) };
      }
      if (tour && message.tourToken !== tour.token) return {locked:false};
      if (message.type === "GUARD_SCAN_HEAL") return healTourScan(state,sender,tour);
      if (message.type === "GUARD_SCAN_TRACE") {
        if (!tour) return {locked:false};
        const headerReady = message.event?.code === "header_ready" && !tour.headerReadyAt;
        if (headerReady) tour.headerReadyAt = Date.now();
        const traced = QcTour.appendTrace(tour,message.event);
        if (headerReady) tour.progress = tour.headerReadyAt;
        if (headerReady || traced) await save(state,["tour"]);
        if (headerReady) await scheduleTour(state);
        return {locked:true};
      }
      if (message.type === "GUARD_PAGING_STATE") {
        if (tour) {
          if (timedOut(Date.now(),tour.started,tour.progress,tour.scanStage)) {
            return {locked:false,config:state.config,alerts:await completeTour(state,"timeout")};
          }
          tour.scanStage = QcTour.tourStage(message.scanStage);
          if (Number.isSafeInteger(message.pagesScanned) && message.pagesScanned >= 0 && message.pagesScanned >= (tour.pagesScanned || 0)) {
            tour.pagesScanned = message.pagesScanned;
            if (Number.isSafeInteger(message.activeScanned) && message.activeScanned >= 0) tour.activeScanned = message.activeScanned;
          }
          tour.progress = Date.now();
          await save(state,["tour"]); await scheduleTour(state);
          return {locked:true};
        }
        state.tabs[id].pagingSince = message.paging ? Date.now() : 0;
        await save(state, ["tabs"]); await scheduleRefresh(state); return {locked:true};
      }
      if (tour) {
        const risk = ["登录失效","页面无权限","需要人工验证"].includes(message.risk) && message.risk;
        if (risk) return {locked:false,config:state.config,alerts:await pauseTour(state,risk,true)};
        if (message.code === "MISSING_COLUMNS") return handleColumnReport(state,id,message,sender.url);
        if (message.timedOut || timedOut(Date.now(),tour.started,tour.progress,tour.scanStage)) {
          return {locked:false,config:state.config,alerts:await completeTour(state,"timeout",message)};
        }
        await recoverColumns(state,id,message,sender.url);
        const result = await recordScan(state,id,message,sender.url);
        if(message.materialPending && !message.anomaly && !result.summary.outOfDate) {
          state.tabs[id].materialPending=Date.now(); tour.progress=Date.now();
          await save(state,['tabs','tour']);
          await scheduleTour(state);
          setTimeout(()=>runState(async s=>{if(s.tabs[id]?.materialPending && s.tour.token===message.tourToken){delete s.tabs[id].materialPending;await save(s,['tabs']);return {alerts:await completeTour(s,'ok',{}),config:s.config};}return {alerts:[]};}).then(r=>deliverAlerts(r.alerts,r.config)).catch(console.error),25000);
          return {locked:true,...result,materialPending:true};
        }
        result.alerts.push(...await completeTour(state,message.anomaly ? "error" : result.summary.outOfDate ? "out_of_date" : "ok",message));
        return {locked:false,...result};
      }
      if (message.code === "MISSING_COLUMNS") return handleColumnReport(state,id,message,sender.url);
      await recoverColumns(state,id,message,sender.url);
      const result=await recordScan(state,id,message,sender.url);
      const materialPending=Boolean(message.materialPending && !result.summary.outOfDate && !message.anomaly);
      if(materialPending) {state.tabs[id].materialPending=Date.now();await save(state,['tabs']);}
      return {locked:true,...result,materialPending};
    }).then(async data => {
      await deliverAlerts(data.alerts, data.config);
      respond({ok:true, materialPending:data.materialPending, locked:data.locked, lockedSubTab:data.lockedSubTab, tourToken:data.tourToken, healUsed:data.healUsed, tourChannel:data.tourChannel,
        rules:data.rules,
        summary:data.summary, code:data.code, config:data.config && {autoPagingEnabled:data.config.autoPagingEnabled,maxPages:data.config.maxPages,
          pageTurnDelaySec:data.config.pageTurnDelaySec,maxScanPages:data.config.maxScanPages,materialAlertEnabled:data.config.materialAlertEnabled,materialScanMinPlanCost:data.config.materialScanMinPlanCost,materialAutoBurnThreshold:data.config.materialAutoBurnThreshold,materialGeneralBurnThreshold:data.config.materialGeneralBurnThreshold,materialMaxPlansPerRound:data.config.materialMaxPlansPerRound}});
    }).catch(() => respond({ok:false}));
    return true;
  }
  if (["GUARD_WORK_LOCATE","GUARD_WORK_MUTE","GUARD_WORK_DISMISS","GUARD_WORK_UI"].includes(message?.type)) {
    if (!sender.tab?.id || sender.frameId !== 0 || !allowed(sender.url) || loginPath(new URL(sender.url).pathname)) return;
    runState(async state => {
      if (protectedTab(state,sender.tab.id)) throw new Error("挂机窗不可执行此操作");
      if (message.type === "GUARD_WORK_UI") {
        const validPosition = value => value === null || (Number.isFinite(value) && value >= 0);
        for (const axis of ["x","y"]) {
          if (!Object.hasOwn(message,axis)) continue;
          if (!validPosition(message[axis])) throw new Error("无效的弹窗坐标");
          state.popupUi[axis] = message[axis];
        }
        if (Object.hasOwn(message,"collapsed")) {
          if (typeof message.collapsed !== "boolean") throw new Error("无效的弹窗状态");
          state.popupUi.collapsed = message.collapsed;
        }
        await save(state,["popupUi"]);
        if (state.popupQueue.activeTabId !== sender.tab.id) await updateVisiblePopup(state);
        return {};
      }
      if (message.type === "GUARD_WORK_DISMISS") {
        if (message.all === true) state.popupQueue.items = [];
        else if (typeof message.cardId === "string") state.popupQueue.items = state.popupQueue.items.filter(item => item.cardId !== message.cardId);
        else throw new Error("无效的关闭操作");
        await save(state,["popupQueue"]);
        await updateVisiblePopup(state,sender.tab.id);
        return {};
      }
      const {sourceChannel, planId, name, key, mode, targetTabId} = message;
      if (message.type === "GUARD_WORK_LOCATE") return locateWorkTab(state, {sourceChannel, planId, name, preview:Boolean(message.preview)});
      if (mode !== "hours" || typeof key !== "string" || !Number.isInteger(targetTabId)) throw new Error("无效的静音操作");
      return mutePlan(state, {key, mode, targetTabId});
    }).then(data => respond({ok:true,...data}), error => respond({ok:false,error:error.message}));
    return true;
  }
  if (sender.url !== chrome.runtime.getURL("popup.html")) return;
  runState(async state => {
    switch (message?.type) {
      case "GUARD_STATE": {
        const alerts = await reconcileTabs(state);
        if (alerts.length) queueMicrotask(()=>deliverAlerts(alerts,state.config));
        const now = Date.now();
        if (prepareDailyPlans(state,engine.localDay(new Date(now)),now)) await save(state,["dailyPlans"]);
        const tab = state.tabs[message.tabId];
        const entries = Object.entries(state.dailyPlans.muted).filter(([,item]) => item.until > now);
        const currentKeys = new Set(tab?.latestRows?.map(row => row.key));
        const muted = entries.filter(([key]) => currentKeys.has(key));
        const watchedTabs = Object.entries(state.tabs).map(([tabId,e]) => ({tabId:Number(tabId),sourceLabel:e.sourceLabel || tourLabels[e.columnChannel],summary:e.summary,lastScanAt:e.lastScanAt,lastRefreshAt:e.lastRefreshAt,pagesScanned:e.pagesScanned,pagingNote:e.pagingNote,offlineReason:e.offlineReason,title:e.title,url:e.url,
          columnWarning:e.missingColumns?.length ? engine.columnNotice(e.missingColumns) : ""}));
        const allAlerts = watchedTabs.filter(({tabId})=>tabId !== state.tour.tabId)
          .flatMap(({tabId}) => (state.tabs[tabId].currentAlerts || []).map(row => ({...row,sourceTabId:tabId})));
        if (state.tour.tabId) for (const item of state.tourQueue) {
          if (item.lastScanAt && engine.localDay(new Date(item.lastScanAt)) !== engine.localDay(new Date(now))) continue;
          allAlerts.push(...(item.alerts || []).map(row=>({...row,sourceTabId:state.tour.tabId})));
        }
        const sourceByKey = new Map();
        if (entries.length) for (const watched of watchedTabs) {
          for (const row of state.tabs[watched.tabId].latestRows || []) sourceByKey.set(row.key,watched);
        }
        const allMuted = entries.map(([key,item]) => {
          const source = sourceByKey.get(key);
          return {key,...item,sourceTabId:source?.tabId,sourceLabel:item.sourceLabel || source?.sourceLabel};
        });
        const selected = Number.isInteger(message.tabId) ? await chrome.tabs.get(message.tabId).catch(()=>null) : null;
        const selectedUrl = selected?.url;
        const currentShop = resolveShopId(state,selectedUrl);
        const monitorReason = "";
        const journal = todayJournal(state);
        if (pruneOperations(state)) await save(state,["journal"]);
        const allowedIds = new Set(whitelistEntries(state.config.whitelist));
        return { guidance:state.guidance, totals:dailyTotals(journal), bindable:Boolean(selected && allowed(selectedUrl) && !protectedTab(state,selected.id)),
          records:[...journal.alerts].reverse().map(item=>{
            const itemShop = item.shop || currentShop;
            return {...item,shop:itemShop,whitelisted:isWhitelisted(state.config,item.planId,item.name),idWhitelisted:allowedIds.has(item.planId)};
          }),
          operationLogs:[...state.journal.operations].reverse(), monitorReason, config:state.config, tab, currentTab:tab, muted, watchedTabs, allAlerts, allMuted,
          watchedCount:watchedTabs.length, dndRefreshPaused:isRefreshPausedByDnd(state.config,now), tourView:await tourView(state) };
      }
      case "GUARD_EXPORT": {
        const journal = todayJournal(state);
        pruneOperations(state);
        return {entries:message.operations ? journal.operations : journal.alerts};
      }
      case "GUARD_GUIDE_CLOSE":
        state.guidance.dismissed = true;
        await save(state,["guidance"]);
        return {};
      case "GUARD_WHITELIST": {
        const id = String(message.planId || "");
        if (!/^\d+$/.test(id)) throw new Error("该记录没有可用的计划 ID");
        const entries = whitelistEntries(state.config.whitelist);
        if (!entries.includes(id)) {
          state.config.whitelist = [...entries,id].join("\n");
          await save(state,["config"]);
        }
        return {whitelist:state.config.whitelist};
      }
      case "GUARD_CONFIG": {
        const changes = message.config || {};
        for (const field of ["tourRestMinSec","tourRestMaxSec"]) {
          if (Object.hasOwn(changes,field) && !QcTour.validTourRest(changes[field])) throw new Error("休眠秒数须为 40～86400 的整数");
        }
        const previous = state.config;
        const previousMode = state.config.runMode;
        const merged={...state.config,...changes,phaseOne:state.config.phaseOne||Object.hasOwn(changes,"runMode")};
        state.config=sanitizeConfig(merged);
        if (!state.config.workPopupEnabled) {
          state.popupQueue.items = [];
          await clearWorkPopup(state);
          await save(state,["config","popupQueue"]);
        } else await save(state, ["config"]);
        if (previousMode !== state.config.runMode && state.config.runMode === "single_tab_tour") {
          const {alerts,released} = await migrateTour(state,message.tabId);
          if (alerts.length) queueMicrotask(()=>deliverAlerts(alerts,state.config));
          if (released) return {released};
        } else if (state.config.runMode === "multi_tab" && state.tour.tabId) {
          const id = state.tour.tabId;
          await releaseDiscard(id,state.tabs[id]);
          clearTab(state,id);
          state.tour = {};
          await save(state,["tour","tabs",...tabStores]);
          await chrome.tabs.sendMessage(id,{type:"GUARD_STOP"}).catch(() => {});
        }
        if (state.tour.phase === "idle" && state.tour.tabId &&
            (previous.tourRestMinSec !== state.config.tourRestMinSec || previous.tourRestMaxSec !== state.config.tourRestMaxSec)) {
          const now = Date.now();
          state.tour.nextAt = Math.max(now,(state.tour.idleSince || now)+QcTour.tourRest(state.config));
          await save(state,["tour"]);
        }
        await scheduleRefresh(state);
        await scheduleTour(state);
        return {};
      }
      case "GUARD_TEST_POPUP":
        return {shown:state.config.workPopupEnabled && await showWorkPopupInTab(state,[{
          title:"千川空烧哨兵测试",summary:"操作窗小弹窗测试",priority:1,amount:0,isTest:true,
        }])};
      case "GUARD_LOCK": {
        if (message.useQueue) {
          if (state.tour.tabId) return {};
          const station = tourNext(state);
          if (!station) throw new Error("请先绑定千川监控页");
          if (state.config.runMode !== "single_tab_tour") throw new Error("请打开已绑定的千川页面，再试一次");
          const tab = await chrome.tabs.create({url:idleUrl(),active:false});
          await startTour(state,tab,station.url);
          await markStarted(state);
          return {};
        }
        const tab = await chrome.tabs.get(message.tabId);
        if (!allowed(tab.url)) throw new Error("请先打开千川、罗盘或巨量引擎页面");
        if (state.config.runMode === "single_tab_tour") {
          await queueTab(state,tab,state.tabs[tab.id]);
          await save(state,["tourQueue"]);
          const alerts = await startTour(state,tab);
          await markStarted(state);
          if (alerts.length) queueMicrotask(()=>deliverAlerts(alerts,state.config));
          return {};
        }
        if (!state.tabs[tab.id]) {
          if (state.popupQueue.activeTabId === tab.id) await clearWorkPopup(state);
          const now = Date.now();
          state.tabs[tab.id] = {
            lockedOverallParams:engine.extractOverallLockedParams(tab.url), lockedSubTab:engine.extractOverallSubTab(tab.url),
            url:tab.url, title:tab.title, lockedAt:now, lastRefreshAt:now, lastScanAt:0, autoDiscardable:tab.autoDiscardable,
          };
          await save(state, ["tabs"]);
          await scheduleRefresh(state);
        }
        await noDiscard(tab.id);
        await inject(tab.id);
        return {};
      }
      case "GUARD_UNLOCK":
        if (state.tabs[message.tabId]) await releaseDiscard(message.tabId,state.tabs[message.tabId]);
        if (state.tour.tabId === message.tabId) {
          state.tour = {phase:"stopped"};
          await recordHealth(state);
          await appendOperation(state,"停止挂机","释放专用挂机页");
          await save(state,["tour"]);
          await scheduleTour(state);
        }
        prepareDailyPlans(state,engine.localDay());
        prepareDailyCooldowns(state,engine.localDay());
        clearTab(state, message.tabId);
        await save(state, ["tabs", ...tabStores, "dailyCooldowns", "dailyPlans"]);
        await scheduleRefresh(state);
        await chrome.tabs.sendMessage(message.tabId, {type:"GUARD_STOP"}).catch(() => {});
        return {};
      case "GUARD_LOCATE_IN_WORK_TAB": return locateWorkTab(state, message);
      case "GUARD_MUTE": return mutePlan(state, message);
      default: throw new Error("不支持的操作");
    }
  }).then(data => respond({ok:true, ...data}), error => respond({ok:false, error:error.message}));
  return true;
});

function flagOffline(entry, url, config, now, alerts) {
  const login = loginPath(url || "");
  const reason = login ? "登录失效" : "页面异常或已离开千川";
  const changed = entry.offlineReason !== reason;
  entry.offlineReason = reason;
  entry.pagingSince = 0;
  if (config.anomalyAlertEnabled && (changed || now-(entry.lastOfflineAlertAt || 0) >= 900000)) {
    entry.lastOfflineAlertAt = now;
    alerts.push({title:login ? "🚨 千川登录失效" : "🚨 挂机页暂离线", summary:(entry.title || "挂机页") + " · " + reason,priority:4,amount:0});
  }
}
const deliverOffline = result => result && deliverAlerts(result.alerts,result.config);
async function updateRefreshUrl(id, targetUrl, hashOnly, safeToRotate) {
  await chrome.tabs.update(id,safeToRotate ? {url:targetUrl,active:true} : {url:targetUrl});
  if (!hashOnly) return;
  await new Promise(resolve => setTimeout(resolve,300));
  const current = await chrome.tabs.get(id);
  if (!allowed(current?.url) || loginPath(new URL(current.url).pathname)) return current || {};
  await chrome.tabs.reload(id);
}
chrome.alarms.onAlarm.addListener(handleRefreshAlarm);
async function recordHealth(state, kind, reason) {
  const day = engine.localDay();
  const health = state.health;
  if (health.day !== day) Object.assign(health,{day,sent:{}});
  if (!kind) {
    health.kind = "";
    health.rounds = 0;
  } else {
    health.rounds = health.kind === kind ? health.rounds + 1 : 1;
    health.kind = kind;
  }
  const ready = kind && health.rounds >= 2 && (health.sent[kind] || 0) < 2 &&
    (state.config.localNotifyEnabled || state.config.workPopupEnabled);
  if (ready) {
    health.sent[kind] = (health.sent[kind] || 0) + 1;
    health.rounds = 0;
  }
  await save(state,["health"]);
  return ready ? [{title:"⚠️ 哨兵已失联",summary:reason+"，当前无法监控，请尽快处理",
    priority:9,amount:0}] : [];
}

async function maintainGuard(state) {
  const alerts = await reconcileTabs(state);
  const {tour,config} = state;
  if (config.anomalyAlertEnabled && (tour.phase === "disconnected" || tour.phase === "paused" && tour.riskPaused)) {
    const kind = tour.phase === "disconnected" ? "missing" : /登录/.test(tour.reason) ? "login" : "page";
    alerts.push(...await recordHealth(state,kind,tour.reason || "千川页面异常"));
  }
  if (pruneOperations(state)) await save(state,["journal"]);
  return {alerts,config:state.config};
}

async function ensureMaintenanceAlarm() {
  if (!await chrome.alarms.get(maintenanceAlarm)) {
    await chrome.alarms.create(maintenanceAlarm,{periodInMinutes:1});
  }
}
ensureMaintenanceAlarm().catch(console.error);
chrome.runtime.onInstalled.addListener(()=>ensureMaintenanceAlarm().catch(console.error));

function handleRefreshAlarm(alarm) {
  if (alarm.name === maintenanceAlarm) return runState(maintainGuard).then(deliverOffline).catch(console.error);
  if (alarm.name === tourAlarm) return runState(async state=>({alerts:await advanceTour(state),config:state.config})).then(deliverOffline).catch(console.error);
  if (alarm.name !== alarmName) return;
  return runState(async state => {
    const now = Date.now(), day = engine.localDay(new Date(now)), alerts = await reconcileTabs(state);
    if (isRefreshPausedByDnd(state.config,now)) {
      await scheduleRefresh(state);
      return;
    }
    prepareDailyCooldowns(state,day);
    const online = Object.entries(state.tabs).filter(([id,entry])=>Number(id) !== state.tour.tabId && !entry.offlineReason)
      .sort(([,a],[,b])=>nextDue(a,state.config)-nextDue(b,state.config));
    let stagger = 0;
    for (const [key,entry] of online) {
      if (nextDue(entry,state.config) > now) continue;
      const id=Number(key), tab=await chrome.tabs.get(id).catch(()=>null);
      if (!allowed(tab?.url) || loginPath(new URL(tab.url).pathname)) { flagOffline(entry,tab?.url,state.config,now,alerts); continue; }
      if (!await checkMonitoredShop(state,id,tab.url)) continue;
      if (entry.pagingSince && now-entry.pagingSince < 180000) { entry.deferUntil=now+30000; continue; }
      if (stagger) { entry.deferUntil=now+stagger++*50000; continue; }
      pruneDaily(state,id,day,now);
      const next = engine.buildTodayRefreshUrl(tab.url,day);
      const params = entry.lockedOverallParams || (entry.lockedSubTab ? {uniVideoTab:entry.lockedSubTab} : null);
      const restored = engine.restoreOverallLockedParamsUrl(next.url,params);
      const paged = engine.resetRefreshPageToFirst(restored.url);
      const targetUrl = paged.url;
      if (!await checkMonitoredShop(state,id,targetUrl)) continue;
      const changed = next.changed || restored.changed || paged.changed;
      const hashOnly = changed && targetUrl.split("#",1)[0] === tab.url.split("#",1)[0];
      entry.lastRefreshAt=now; entry.lastLoadedAt=now; entry.deferUntil=0; stagger=1;
      try {
        const [activeTab] = await chrome.tabs.query({windowId:tab.windowId,active:true}).catch(() => []);
        const safeToRotate = !tab.active && Boolean(activeTab && state.tabs[activeTab.id]);
        if (changed) {
          const offline = await updateRefreshUrl(id,targetUrl,hashOnly,safeToRotate);
          if (offline) flagOffline(entry,offline.url,state.config,now,alerts);
        } else {
          if (safeToRotate) await chrome.tabs.update(id,{active:true}).catch(() => {});
          await chrome.tabs.reload(id);
        }
      } catch {
        const current = await chrome.tabs.get(id).catch(() => null);
        if (!allowed(current?.url) || loginPath(new URL(current.url).pathname)) {
          flagOffline(entry,current?.url,state.config,now,alerts);
        }
      }
    }
    await save(state,["tabs",...tabStores,"dailyCooldowns"]);
    await scheduleRefresh(state);
    return {alerts,config:state.config};
  }).then(deliverOffline).catch(console.error);
}
async function followWorkPopup(state, tab) {
  if (!tab?.active) return;
  const focused = await chrome.windows.getLastFocused().catch(() => null);
  if (focused?.id === tab.windowId) await syncWorkPopupToTab(state,tab);
}
const warmHasPopup = () => Boolean(rawStoredCache && rawStoredCache[keys.config]?.workPopupEnabled &&
  Array.isArray(rawStoredCache[keys.popupQueue]?.items) && rawStoredCache[keys.popupQueue].items.length > 0);
const warmTracksTab = id => Boolean(rawStoredCache && (rawStoredCache[keys.tabs]?.[id] || rawStoredCache[keys.tour]?.tabId === id));

chrome.tabs.onActivated.addListener(({tabId}) => {
  if (rawStoredCache && (!warmHasPopup() || rawStoredCache[keys.tabs]?.[tabId])) return;
  runState(async state => {
    if (!popupEnabled(state) || state.tabs[tabId]) return;
    await followWorkPopup(state,await chrome.tabs.get(tabId).catch(() => null));
  }).catch(console.error);
});
chrome.windows.onFocusChanged.addListener(windowId => {
  if (windowId === chrome.windows.WINDOW_ID_NONE) return;
  if (rawStoredCache && !warmHasPopup()) return;
  runState(async state => {
    if (!popupEnabled(state)) return;
    const [tab] = await chrome.tabs.query({active:true,windowId});
    await followWorkPopup(state,tab);
  }).catch(console.error);
});
chrome.tabs.onUpdated.addListener((id,change,tab) => {
  if (!change.url && change.status !== "complete") return;
  if (change.status === "complete" || change.url) popupSyncSignatures.delete(id);
  if (rawStoredCache && !warmTracksTab(id) && (!warmHasPopup() || !tab.active || change.status !== "complete")) return;
  runState(async state=>{
    if (state.tour.tabId === id) return {alerts:await updateTourTab(state,change,tab),config:state.config};
    const entry=state.tabs[id];
    if (!entry) {
      if (tab.active && change.status === "complete" && popupEnabled(state)) await followWorkPopup(state,tab);
      return;
    }
    const url=change.url || tab.url, alerts=[];
    if (!allowed(url) || loginPath(new URL(url).pathname)) {
      flagOffline(entry,url,state.config,Date.now(),alerts);
      await save(state,["tabs"]); await scheduleRefresh(state);
    } else if (!await checkMonitoredShop(state,id,url)) {
      return;
    } else if ((change.status==="complete" || entry.offlineReason && change.url && tab.status==="complete")) {
      if (entry.offlineReason) { delete entry.offlineReason; entry.lastRefreshAt=Date.now(); entry.deferUntil=0; }
      entry.pagingSince=0; entry.url=url; entry.title=tab.title; entry.lastLoadedAt=Date.now();
      await save(state,["tabs"]); await scheduleRefresh(state); await inject(id);
    }
    return {alerts,config:state.config};
  }).then(deliverOffline).catch(console.error);
});
chrome.tabs.onRemoved.addListener(id => {
  popupSyncSignatures.delete(id);
  if (rawStoredCache && !warmTracksTab(id) && rawStoredCache[keys.popupQueue]?.activeTabId !== id) return;
  runState(async state => {
    if (state.popupQueue.activeTabId === id) {
      state.popupQueue.activeTabId = null;
      await save(state,["popupQueue"]);
    }
    if (state.tour.tabId === id) return {alerts:await disconnectTour(state,"专用挂机页已关闭"),config:state.config};
    if (!state.tabs[id]) return;
    prepareDailyPlans(state,engine.localDay());
    prepareDailyCooldowns(state,engine.localDay());
    clearTab(state, id);
    await save(state, ["tabs", ...tabStores, "dailyCooldowns", "dailyPlans"]);
    await scheduleRefresh(state);
  }).then(deliverOffline).catch(console.error);
});
chrome.runtime.onStartup.addListener(() => {
  runState(async state => {
      const alerts = await reconcileTabs(state);
    for (const id of Object.keys(state.tabs).map(Number)) {
      const tab = await chrome.tabs.get(id).catch(() => null);
      if (id === state.tour.tabId) {
        if (tab) alerts.push(...await updateTourTab(state,{status:tab.status},tab));
        continue;
      }
      if (allowed(tab?.url) && !loginPath(new URL(tab.url).pathname)) {
        if (await checkMonitoredShop(state,id,tab.url)) {
          delete state.tabs[id].offlineReason; await noDiscard(id); await inject(id);
        }
      } else flagOffline(state.tabs[id],tab?.url,state.config,Date.now(),alerts);
    }
    await save(state, ["tabs", ...tabStores]);
    await scheduleRefresh(state);
    await scheduleTour(state);
    return {alerts,config:state.config};
  }).then(deliverOffline).catch(console.error);
});

function workPageProbe(id, name, locate, channel) {
  const active = [...document.querySelectorAll('[aria-selected="true"],[aria-checked="true"],[aria-pressed="true"],.ovui-radio-item--checked,.oc-tabs-tab-active,.arco-tabs-header-title-active,.semi-tabs-tab-active,.ant-tabs-tab-active')]
    .map(node => node.textContent).join(" ");
  const mode = /控成本/.test(active) ? "quanyu_cost" : /放量/.test(active) ? "quanyu_volume" : "";
  const path = location.pathname;
  if (channel === "chengfang" ? !/\/(?:overall-prom|aurora)(?:\/|$)/.test(path) : !/\/uni-prom(?:\/|$)/.test(path) || mode !== channel) return {mode,found:false,eligible:false};
  if (!locate && !id) return {mode,found:false,eligible:true};
  const rows = [...document.querySelectorAll("tbody tr,[role=row]")].filter(row => row.getClientRects().length);
  const row = (id && rows.find(candidate => candidate.dataset.rowKey === id ||
    (candidate.innerText || "").match(/\d{6,}/g)?.includes(id))) ||
    (locate && name && rows.find(candidate => (candidate.innerText || "").includes(name)));
  if (!locate || !row) return {mode,found:Boolean(row),eligible:true};
  const clear = () => {
    clearTimeout(window.__qcGuardLocateTimer);
    delete window.__qcGuardLocateTimer;
    for (const attr of ["data-qc-guard-located","data-qc-guard-located-lead"]) {
      document.querySelectorAll("["+attr+"]").forEach(node => node.removeAttribute(attr));
    }
    document.querySelectorAll("[data-qc-guard-locate-tag],#qc-guard-locate-style").forEach(node => node.remove());
  };
  clear();
  const rowKey = row.dataset.rowKey;
  const top = row.getBoundingClientRect().top;
  const view = row.closest("table,[role=grid],[role=table]");
  const matched = rows.filter(other => {
    if (other === row) return true;
    if (rowKey && other.dataset.rowKey) return rowKey === other.dataset.rowKey;
    if (view && other.closest("table,[role=grid],[role=table]") === view) return false;
    return Math.abs(other.getBoundingClientRect().top - top) <= 14;
  });
  const style = document.createElement("style");
  style.id = "qc-guard-locate-style";
  style.textContent = [
    // The filter keeps the pulse visible over the important cell background.
    "@keyframes qcGuardLocatePulse{0%,100%{background-color:#fef08a;filter:brightness(1)}50%{background-color:#fde047;filter:brightness(.95) saturate(1.5)}}",
    '[data-qc-guard-located="1"],[data-qc-guard-located="1"] > td,[data-qc-guard-located="1"] > [role="cell"],[data-qc-guard-located="1"] > [role="gridcell"]{',
    "background-color:#fef08a!important;box-shadow:inset 0 2px 0 #f59e0b,inset 0 -2px 0 #f59e0b!important;animation:qcGuardLocatePulse .65s ease-in-out 3}",
    '[data-qc-guard-located="1"] > [data-qc-guard-located-lead="1"]{box-shadow:inset 6px 0 0 #dc2626,inset 0 2px 0 #f59e0b,inset 0 -2px 0 #f59e0b!important}',
    "[data-qc-guard-locate-tag]{display:inline-block;margin:0 0 4px 0;padding:1px 6px;border-radius:4px;background:#dc2626;color:#fff;font:600 12px/1.4 system-ui}",
  ].join("");
  (document.head || document.documentElement).append(style);
  let lead, left = Infinity;
  for (const part of matched) {
    part.setAttribute("data-qc-guard-located","1");
    for (const cell of part.children) {
      if (!cell.matches('td,[role="cell"],[role="gridcell"]') || !cell.getClientRects().length) continue;
      const x = cell.getBoundingClientRect().left;
      if (x < left) { lead = cell; left = x; }
    }
  }
  if (lead) {
    lead.setAttribute("data-qc-guard-located-lead","1");
    const tag = document.createElement("span");
    tag.setAttribute("data-qc-guard-locate-tag","");
    tag.textContent = "📍 当前定位计划";
    lead.prepend(tag);
  }
  row.scrollIntoView({behavior:"smooth",block:"center"});
  window.__qcGuardLocateTimer = setTimeout(clear,10000);
  return {mode,found:true};
}
async function locateWorkTab(state, {sourceChannel,planId,name,preview}) {
  const notFound = {foundWindow:false,foundRow:false};
  if (!["chengfang","quanyu_cost","quanyu_volume"].includes(sourceChannel)) return notFound;
  const tabs = (await chrome.tabs.query({url:[...hosts].map(host => "https://" + host + "/*")}))
    .filter(tab => !protectedTab(state,tab.id) && allowed(tab.url) && !loginPath(new URL(tab.url).pathname) && (sourceChannel === "chengfang" ?
      /\/(?:overall-prom|aurora)(?:\/|$)/.test(new URL(tab.url).pathname) : /\/uni-prom(?:\/|$)/.test(new URL(tab.url).pathname)));
  const probe = async (tab, locate) => (await chrome.scripting.executeScript({
    target:{tabId:tab.id},func:workPageProbe,args:[engine.pureId(planId), String(name || ""), locate, sourceChannel],
  }).catch(() => []))[0]?.result;
  let target, foundRow = false;
  for (const tab of tabs) {
    const result = await probe(tab,false);
    if (!result?.eligible) continue;
    target ||= tab;
    if (result.found) { target = tab; foundRow = true; break; }
  }
  if (!target) return notFound;
  if (preview) return {foundWindow:true,foundRow};
  try {
    // Activate the eligible tab first so focusing its window cannot surface a watched tab.
    await chrome.tabs.update(target.id,{active:true});
    await chrome.windows.update(target.windowId,{focused:true});
    return {foundWindow:true,foundRow:Boolean((await probe(target,true))?.found)};
  } catch { return notFound; }
}
