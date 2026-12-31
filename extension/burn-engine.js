"use strict";
(function () {
  const round2 = value => Math.round(value * 100) / 100;
  const columnLabel = value => String(value || "").replace(/ⓘ/g,"").normalize("NFKC").replace(/\s+|[?？ⓘ]+|\([^)]*\)/g,"");
  const planColumn = value => /^(计划名称|计划|推广计划|商品信息|商品名称|商品|任务名称|调控任务)/.test(value) && !/状态|预算|消耗|ROI|ID|设置/i.test(value);
  const baseCost = ["消耗","综合成本","综合营销成本"];
  const baseOrders = ["净成交订单数","成交订单数","支付订单数"];
  const baseAmount = ["净成交金额","成交金额","支付金额"];
  const mergeKeywords = (base, extra = []) => [...new Set([...base,...extra].map(columnLabel).filter(Boolean))];
  const orderMatches = (label,keyword) => label.includes(keyword) ||
    keyword.endsWith("订单数") && ["单数","订单量"].some(suffix=>label.includes(keyword.slice(0,-3)+suffix));
  const perUnitCost = /(?:成交|转化|点击|展现|曝光|下单|支付|获客|加购|线索|单次|单笔|每次|每单).*成本|^成本$/;
  const rankBy = (words, exclude, match) => value => {
    const label = columnLabel(value);
    const rank = exclude.test(label) ? -1 : words.findIndex(keyword=>match(label,keyword));
    return rank < 0 ? Infinity : rank;
  };
  const includes = (label,keyword) => label.includes(keyword);
  function selectColumn(candidates, rank, label = value=>value.label) {
    let best, priority = Infinity;
    for (const candidate of candidates) {
      const next = rank(label(candidate));
      if (next < priority) { best = candidate; priority = next; }
    }
    return best;
  }
  function parseMetric(value) {
    const text = String(value ?? "").normalize("NFKC").replace(/[,，¥￥\s]/g,"");
    const match = text.match(/^(-?\d+(?:\.\d+)?)(万|千|亿|w|k)?(?:元)?$/i);
    return match ? Number(match[1]) * ({万:1e4,千:1e3,亿:1e8,w:1e4,k:1e3}[match[2]?.toLowerCase()] || 1) : null;
  }
  const missingColumnNames = ["消耗","成交订单数/成交金额"];
  function missingColumns(headers,stable) {
    if (!stable || !Array.isArray(headers) || !headers.some(planColumn)) return null;
    return missingColumnNames.filter((_,index)=>index === 0 ? !headers.some(costColumn) :
      !headers.some(value=>amountColumn(value) || ordersColumn(value)));
  }
  function columnNotice(missing) {
    return "⚠️ 缺"+missing.map(name=>"「"+(name === "消耗" ? "消耗/综合成本" : name)+"」").join("、")+"列，请检查自定义列模板";
  }
  function updateColumnIssue(previous,missing,now,notify) {
    if (!missing.length) return {issue:null,alert:false};
    const alert = notify && (previous?.lastAlertAt == null || now-previous.lastAlertAt >= 7200000);
    return {issue:{missing,lastAlertAt:alert ? now : previous?.lastAlertAt},alert};
  }
  function updateBurnAnchorAndDetect(row, prevAnchor, config, now, todayKey, isMuted) {
    const hasExactGmv = Number.isFinite(row.netGmv);
    const curGmv = hasExactGmv ? row.netGmv :
      !row.roiIsReference && Number.isFinite(row.cost) && Number.isFinite(row.roi) ? round2(row.cost * row.roi) : null;
    const orders = Number.isFinite(row.orders) ? row.orders : null;
    if (!Number.isFinite(row.cost) || (curGmv === null && orders === null)) {
      return { anchor: prevAnchor, burnAmount: null, idleMinutes: null, burn: null, reset: false };
    }

    const sameDay = prevAnchor?.day === todayKey;
    const ordered = curGmv > 0.01 || orders > 0 || (!row.roiIsReference && row.roi > 0);
    const makeAnchor = (anchorCost, anchorGmv, hasOrdered) => ({
      day: todayKey, anchorCost, anchorGmv, anchorExact: hasExactGmv, anchorTs: now, hasOrdered,
      ...(orders === null ? {} : {anchorOrders:orders}),
    });
    if (isMuted) {
      const anchor = makeAnchor(row.cost, curGmv, Boolean(sameDay && prevAnchor.hasOrdered) || ordered);
      return { anchor, burnAmount: 0, idleMinutes: 0, burn: null, reset: true };
    }

    let anchor = prevAnchor;
    let reset = false;
    if (!sameDay || row.cost < prevAnchor.anchorCost - 1) {
      if (!ordered && row.roi !== 0 && orders !== 0 && !(hasExactGmv && curGmv === 0 && row.roi == null)) {
        return { anchor: sameDay ? prevAnchor : undefined, burnAmount: null, idleMinutes: null, burn: null, reset: false };
      }
      anchor = ordered ? makeAnchor(row.cost, curGmv, true) : makeAnchor(0, curGmv === null ? null : 0, false);
      reset = true;
    } else {
      const gmvTol = hasExactGmv && prevAnchor.anchorExact ? 0.01 : Math.max(1, (row.cost + prevAnchor.anchorCost) * 0.006);
      const comparableGmv = curGmv !== null && Number.isFinite(prevAnchor.anchorGmv);
      const gmvDelta = comparableGmv ? curGmv - prevAnchor.anchorGmv : 0;
      const orderDelta = orders !== null && Number.isFinite(prevAnchor.anchorOrders) ? orders-prevAnchor.anchorOrders : 0;
      if (orderDelta > 0 || gmvDelta > gmvTol + 1e-9 || (!prevAnchor.hasOrdered && ordered)) {
        anchor = makeAnchor(row.cost, curGmv, true);
        reset = true;
      } else if (gmvDelta < -gmvTol - 1e-9 || (!comparableGmv && curGmv !== null) || orders !== null) {
        anchor = {...prevAnchor,...((curGmv !== null && (!comparableGmv || gmvDelta < -gmvTol - 1e-9)) ?
          {anchorGmv:curGmv,anchorExact:hasExactGmv} : {}),...(orders === null ? {} : {anchorOrders:orders})};
      }
    }

    const burnAmount = round2(Math.max(0, row.cost - anchor.anchorCost));
    const idleMinutes = Math.max(0, Math.round((now - anchor.anchorTs) / 60000));
    const { longBurnThreshold: threshold, longBurnStep: step } = config;
    const stage = step > 0 ? Math.floor((burnAmount - threshold) / step + 1e-9) + 1 : 1;
    const burn = burnAmount >= threshold ? { kind: anchor.hasOrdered ? "since_order" : "zero_order",
      burnAmount, stage, idleMinutes, anchorCost: anchor.anchorCost } : null;
    return { anchor, burnAmount, idleMinutes, burn, reset };
  }
  function isInDndWindow(now, config) {
    const minutes = value => {
      if (!/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value)) return NaN;
      const [h, m] = value.split(":").map(Number);
      return h * 60 + m;
    };
    const start = minutes(config.dndStart), end = minutes(config.dndEnd), current = now.getHours() * 60 + now.getMinutes();
    return Number.isFinite(start) && Number.isFinite(end) &&
      (start > end ? current >= start || current < end : current >= start && current < end);
  }

  function nextDndEndTimestamp(now, config) {
    const date = new Date(now);
    if (!config.dndEnabled || !config.dndPauseRefresh || !isInDndWindow(date,config)) return null;
    const [hour,minute] = config.dndEnd.split(":").map(Number);
    const end = new Date(date);
    end.setHours(hour,minute,0,0);
    if (end <= date) end.setDate(end.getDate()+1);
    return end.getTime();
  }

  function extractTargetRoiFromRow(settingsCell) {
    const text = typeof settingsCell === "string" ? settingsCell : settingsCell?.innerText || settingsCell?.textContent || "";
    const value = text.match(/(?:净成交ROI目标|支付ROI目标|综合营销ROI目标|ROI目标|目标ROI)\s*[:：]?\s*(\d+(?:\.\d+)?)/i)?.[1];
    return value ? Number(value) : null;
  }

  function extractSettingsBudget(text) {
    const match = text.match(/(?:每日预算|日预算|调控预算|总预算|预算)\s*[:：]?\s*[￥¥]?\s*(\d[\d,]*(?:\.\d+)?)\s*(亿|万|w|千|k)?/i);
    if (!match) return null;
    const factor = { 亿: 1e8, 万: 1e4, w: 1e4, 千: 1e3, k: 1e3 }[match[2]?.toLowerCase()] || 1;
    const amount = Number(match[1].replace(/,/g, "")) * factor;
    return Number.isFinite(amount) && amount > 0 ? round2(amount) : null;
  }

  const defaults = {
    runMode:"single_tab_tour", maxScanPages:12, tourRestMinSec:60, tourRestMaxSec:90,
    multiDayBurnEnabled:false, multiDayBurnThreshold:100, multiDayBurnStep:50, multiDayMinDays:2,
    materialAlertEnabled:true, materialAutoBurnThreshold:30, materialGeneralBurnThreshold:50, materialAutoLowRoiMinCost:60, materialAutoLowRoiFloor:2, materialBurnStep:30, materialCooldownMin:20, materialScanMinPlanCost:30, materialMaxPlansPerRound:20,
    roiAlertEnabled:false, roiMode:"auto", roiMinCost:150, roiTargetRatio:70, roiFloor:0, roiStepCost:50, roiCooldownMin:120,
    autoPagingEnabled:true, maxPages:8, pageTurnDelaySec:6,
    longBurnEnabled: true, longBurnThreshold: 80, longBurnStep: 50,
    shortBurnEnabled: true, shortBurnThreshold: 50, shortBurnWindowMin: 10, shortBurnCooldownMin: 10,
    budgetAlertEnabled: false, budgetWarnPercent: 80, anomalyAlertEnabled: true, staleMinutes: 20,
    refreshIntervalSec: 240, autoAdjustMuteHours: 2, workPopupEnabled: true, localNotifyEnabled: true, dndEnabled: true,
    whitelist:"",
    dndStart: "23:00", dndEnd: "08:00", dndPauseRefresh: false,
  };
  const localDay = (date = new Date()) => [
    date.getFullYear(), String(date.getMonth() + 1).padStart(2, "0"), String(date.getDate()).padStart(2, "0"),
  ].join("-");
  const validDate = value => /^\d{4}-\d{2}-\d{2}$/.test(value || "") &&
    !Number.isNaN(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value;
  const earlier = (value, today) => validDate(value) && value < today;

  const isOverallPage = url => /\/(?:overall-prom|aurora)(?:\/|$)/i.test(url.pathname);
  const overallParamKeys = ["uniVideoTab","adStatusFilterType","sortField","sortType"];
  const driftAnomaly = "乘方页面漂移至「全店托管」且自动切回失败，请手动切回「商品自投」";
  function extractOverallLockedParams(rawUrl) {
    try {
      const url = new URL(rawUrl);
      if (!isOverallPage(url)) return {};
      const params = new URLSearchParams(url.hash.replace(/^#\??/,""));
      return Object.fromEntries(overallParamKeys.map(key => [key,params.get(key)]).filter(([,value]) => value));
    } catch { return {}; }
  }
  const extractOverallSubTab = rawUrl => extractOverallLockedParams(rawUrl).uniVideoTab || "";
  function restoreOverallLockedParamsUrl(rawUrl, lockedParams) {
    const unchanged = {changed:false,url:rawUrl};
    try {
      const url = new URL(rawUrl);
      if (!isOverallPage(url) || !lockedParams) return unchanged;
      const hashStart = rawUrl.indexOf("#");
      const hash = hashStart < 0 ? "" : rawUrl.slice(hashStart);
      const prefix = hash.startsWith("#?") || !hash ? "#?" : "#";
      const text = hash.slice(prefix.length);
      const parts = text ? text.split("&") : [];
      const current = new URLSearchParams(text);
      let changed = false;
      for (const key of overallParamKeys) {
        const value = lockedParams[key];
        if (value == null || String(value) === "" || current.get(key) === String(value)) continue;
        const index = parts.findIndex(part => new URLSearchParams(part).has(key));
        const replacement = key + "=" + encodeURIComponent(value);
        if (index < 0) parts.push(replacement);
        else parts[index] = replacement;
        changed = true;
      }
      return changed ? {changed,url:rawUrl.split("#",1)[0] + prefix + parts.join("&")} : unchanged;
    } catch { return unchanged; }
  }
  const restoreOverallSubTabUrl = (rawUrl,targetTab) => restoreOverallLockedParamsUrl(rawUrl,{uniVideoTab:targetTab});

  function readPageHash(rawUrl) {
    const url = new URL(rawUrl);
    const hashStart = rawUrl.indexOf("#");
    if (hashStart < 0) return null;
    const hash = rawUrl.slice(hashStart);
    const prefix = hash.startsWith("#?") ? "#?" : "#";
    const parts = hash.slice(prefix.length).split("&");
    if (isOverallPage(url)) {
      const index = parts.findIndex(part => part.startsWith("page="));
      if (index >= 0) return {prefix,parts,index,page:decodeURIComponent(parts[index].slice(5))};
    } else if (/\/uni-prom(?:\/|$)/i.test(url.pathname)) {
      const index = parts.findIndex(part => part.startsWith("uni="));
      if (index < 0) return null;
      const outer = JSON.parse(decodeURIComponent(parts[index].slice(4)));
      if (typeof outer?.ad !== "string") return null;
      const ad = JSON.parse(outer.ad);
      if (typeof ad?.p === "number" || typeof ad?.p === "string") return {prefix,parts,index,page:String(ad.p),outer,ad};
    }
    return null;
  }

  const positivePage = value => /^\d+$/.test(value || "") && /[1-9]/.test(value);
  function extractUrlPage(rawUrl) {
    try {
      const page = readPageHash(rawUrl)?.page;
      return positivePage(page) ? page : "";
    } catch { return ""; }
  }

  function resetRefreshPageToFirst(rawUrl) {
    const unchanged = {changed:false,url:rawUrl};
    try {
      const hash = readPageHash(rawUrl);
      if (!positivePage(hash?.page) || hash.page === "1") return unchanged;
      const {prefix,parts,index,outer,ad} = hash;
      if (ad) {
        ad.p = typeof ad.p === "number" ? 1 : "1";
        outer.ad = JSON.stringify(ad);
        parts[index] = "uni=" + encodeURIComponent(JSON.stringify(outer));
      } else parts[index] = "page=1";
      return {changed:true,url:rawUrl.split("#",1)[0] + prefix + parts.join("&")};
    } catch { return unchanged; }
  }

  function buildTodayRefreshUrl(rawUrl, today, {alignSingleDay = false} = {}) {
    const url = new URL(rawUrl);
    let changed = false;
    for (const key of ["dateRange", "dr"]) {
      const range = url.searchParams.get(key)?.split(",");
      if (range?.length === 2 && range[0] === range[1] &&
          (earlier(range[0], today) || alignSingleDay && validDate(range[0]) && range[0] !== today)) {
        url.searchParams.set(key, today + "," + today); changed = true;
      }
    }
    for (const [start, end] of [["start_time", "end_time"], ["startDate", "endDate"]]) {
      const day = url.searchParams.get(start);
      if (day === url.searchParams.get(end) && earlier(day, today)) {
        url.searchParams.set(start, today);
        url.searchParams.set(end, today);
        changed = true;
      }
    }
    const separator = url.hash.indexOf("?");
    const prefix = separator >= 0 ? url.hash.slice(0,separator+1) : "#";
    const parts = url.hash.slice(prefix.length).split("&");
    const kept = parts.flatMap(part => {
      const match = /^(?:dataUpdateTime|dut)=(.*)$/.exec(part);
      const daily = alignSingleDay && /^(dateRange|dr)=(.*)$/.exec(part);
      try {
        if (match && earlier(decodeURIComponent(match[1]).slice(0,10),today)) return [];
        if (daily) {
          const [start,end,...extra] = decodeURIComponent(daily[2]).split(",");
          if (!extra.length && start === end && validDate(start) && start !== today) {
            return [daily[1]+"="+encodeURIComponent(today+","+today)];
          }
        }
      } catch {}
      return [part];
    });
    if (parts.join("&") !== kept.join("&")) {
      url.hash = kept.join("&") ? prefix + kept.join("&") : separator > 1 ? prefix.slice(0,-1) : "";
      changed = true;
    }
    return { changed, url: changed ? url.href : rawUrl };
  }

  function dateInUrl(rawUrl) {
    const { searchParams } = new URL(rawUrl);
    for (const key of ["dateRange", "dr"]) {
      const range = searchParams.get(key)?.split(",");
      if (range?.length === 2 && range.every(validDate)) return range[0] === range[1] ? range[0] : "range";
    }
    for (const [start, end] of [["start_time", "end_time"], ["startDate", "endDate"]]) {
      const first = searchParams.get(start), last = searchParams.get(end);
      if (validDate(first) && validDate(last)) return first === last ? first : "range";
    }
    return "";
  }

  function detectShortBurn(row, snapshots, config, now, today, observeFrom = 0) {
    if (!Number.isFinite(row.cost)) return null;
    const window = config.shortBurnWindowMin;
    let best = null;
    for (const sample of snapshots) {
      const elapsed = (now - sample.ts) / 60000;
      const old = sample.plans[row.key];
      if (sample.day !== today || sample.ts < observeFrom || elapsed < Math.min(3, window) ||
          elapsed > window + 5 || !Number.isFinite(old?.cost)) continue;
      const exact = Number.isFinite(row.netGmv) && Number.isFinite(old.netGmv);
      const orderCounts = [row.orders,old.orders].every(Number.isFinite);
      if (!orderCounts) continue; // missing previous order counts cannot prove zero incremental orders
      if (!exact && !orderCounts && (row.roiIsReference || old.roiIsReference || ![row.roi, old.roi].every(Number.isFinite))) continue;
      const distance = Math.abs(elapsed - window);
      if (!best || distance < best.distance) best = { elapsed, distance, old, exact,orderCounts };
    }
    if (!best) return null;
    const { old, exact, elapsed,orderCounts } = best;
    const deltaCost = round2(row.cost - old.cost);
    const deltaGmv = exact ? row.netGmv - old.netGmv : row.cost * row.roi - old.cost * old.roi;
    const tolerance = exact ? 0.01 : Math.max(1, (row.cost + old.cost) * 0.006);
    const unchanged = orderCounts && row.orders <= old.orders && !exact ? true : deltaGmv <= tolerance + 1e-9;
    return deltaCost >= config.shortBurnThreshold && unchanged && (!orderCounts || row.orders <= old.orders) ?
      { deltaCost, elapsedMinutes: Math.round(elapsed) } : null;
  }

  function updateSnapshots(rows, snapshots, now, day, enabled = true, force = false) {
    const recent = snapshots.filter(sample => sample.day === day && now - sample.ts <= 35 * 60000);
    if (enabled && rows.length && (force || now - (recent.at(-1)?.ts ?? -Infinity) >= 55000)) {
      const plans = Object.fromEntries(rows.map(row => [row.key, {
        cost: row.cost, roi: row.roi, netGmv: row.netGmv, roiIsReference: row.roiIsReference,orders:row.orders,
      }]));
      recent.push({ ts: now, day, plans });
    }
    return recent.slice(-40);
  }

  const pureId = value => /^\d{6,}$/.test(String(value ?? "").trim()) ? String(value).trim() : "";
  function detectSourceChannel(rawUrl, active = "", settings = "", pages) {
    const path = new URL(rawUrl).pathname;
    const isChengfang = pages
      ? path.split("/").some(segment=>pages.overallPathSegments.includes(segment)) || pages.chengfangKeywords.some(keyword=>active.includes(keyword))
      : /\/(?:overall-prom|aurora)(?:\/|$)/.test(path) || /乘方/.test(active);
    if (isChengfang) return {channel:"chengfang",label:"【千川乘方】"};
    if (/\/uni-prom(?:\/|$)/.test(path) || pages?.overallKeywords.some(keyword=>active.includes(keyword))) {
      const mode = settings.match(/(控成本|放量)投放/)?.[1] || active.match(/控成本|放量/)?.[0];
      if (mode === "控成本") return {channel:"quanyu_cost",label:"【全域-控成本】"};
      if (mode === "放量") return {channel:"quanyu_volume",label:"【全域-放量】"};
      return {channel:"quanyu",label:"【全域推广】"};
    }
    return {channel:"other",label:"【千川】"};
  }

  function cloudColumns(columns = {}) {
    const plan = columns.planKeywords ? value => columns.planKeywords.some(keyword=>value.startsWith(keyword) ||
      value.startsWith("推广"+keyword) || value.startsWith("调控"+keyword)) &&
      !/状态|预算|消耗|ROI|ID|设置/i.test(value) : planColumn;
    const costRank = rankBy(mergeKeywords(baseCost,columns.costKeywords),/单价|预算|占比/,
      (label,keyword) => keyword.includes("成本") ? label === keyword && !perUnitCost.test(label) :
        !label.includes("成本") && includes(label,keyword));
    const amountRank = rankBy(mergeKeywords(baseAmount,columns.amountKeywords),/ROI|订单数|成本|占比/i,includes);
    const ordersRank = rankBy(mergeKeywords(baseOrders,columns.orderKeywords),/成本|占比/,orderMatches);
    const cost = value => Number.isFinite(costRank(value));
    const amount = value => Number.isFinite(amountRank(value));
    const orders = value => Number.isFinite(ordersRank(value));
    return {plan,cost,amount,orders,costRank,amountRank,ordersRank,missing(headers) {
      return missingColumnNames.filter((_,index)=>index === 0 ? !headers.some(cost) :
        !headers.some(value=>amount(value) || orders(value)));
    }};
  }

  const {cost:costColumn,amount:amountColumn,orders:ordersColumn} = cloudColumns();

  function updateMultiDayBurn(previous, long, today, now, config, muted) {
    const orderedToday = Boolean(long.anchor?.hasOrdered);
    const fresh = {carryBurn:0,carryDays:0,carryHadOrder:false,lastDay:today,lastDayBurn:0,lastDayHadOrder:orderedToday,lastSeenTs:now};
    if (muted) return {record:{...fresh,lastDayHadOrder:false},burn:null,reset:true};
    if ((long.reset || (previous?.lastDay && previous.lastDay < today)) && orderedToday) {
      return {record:fresh,burn:null,reset:true};
    }
    let {carryBurn=0,carryDays=0,carryHadOrder=false} = previous || {};
    if (previous?.lastDay < today) {
      carryBurn = previous.lastDayBurn > 0 ? round2(carryBurn + previous.lastDayBurn) : 0;
      carryDays = previous.lastDayBurn > 0 ? carryDays + 1 : 0;
      carryHadOrder = previous.lastDayBurn > 0 ? Boolean(carryHadOrder || previous.lastDayHadOrder) : false;
    }
    const todayBurn = Math.max(0, long.burnAmount || 0);
    const totalBurn = round2(carryBurn + todayBurn), spanDays = carryDays + Number(todayBurn > 0);
    const record = {
      ...fresh, carryBurn, carryDays, carryHadOrder, lastDayBurn:todayBurn,
      lastDayHadOrder:orderedToday || Boolean(previous?.lastDay === today && previous.lastDayHadOrder),
    };
    const step = config.multiDayBurnStep, threshold = config.multiDayBurnThreshold;
    const burn = carryBurn > 0 && spanDays >= Math.max(2, config.multiDayMinDays || 2) && totalBurn >= threshold ?
      {totalBurn,carryBurn,todayBurn,spanDays,stage:step > 0 ? Math.floor((totalBurn-threshold)/step+1e-9)+1 : 1} : null;
    return {record,burn,reset:false};
  }

  function detectLowRoi() {
    return null;
  }

  const fastDefaults = {
    listPaths: ["data.list","data.ad_list","data.campaign_list","data.promotion_list","data.items","data.data_list","data.records","list","items","ad_list"],
    idKeys: ["ad_id","campaign_id","plan_id","promotion_id","task_id","id"],
    nameKeys: ["ad_name","campaign_name","plan_name","promotion_name","task_name","name","title"],
    statusKeys: ["status_name","status_text","ad_status_name","delivery_status_name","opt_status","ad_status","campaign_status","delivery_status","marketing_status","status"],
    costKeys: ["stat_cost_for_roi2","stat_cost","cost","overall_cost","total_cost","ad_cost","comprehensive_cost","comprehensive_marketing_cost","marketing_cost"],
    orderKeys: ["net_order_count","net_pay_order_count","net_order_cnt","total_prepay_and_pay_order_count_for_roi2","ecp_convert_cnt","pay_order_count","total_pay_order_count","order_count","convert_cnt","pay_order_cnt","orders"],
    amountKeys: ["net_pay_order_amount","net_gmv","net_pay_amount","total_prepay_and_pay_order_gmv_for_roi2","total_pay_order_gmv_for_roi2","pay_order_amount","pay_order_gmv","gmv","convert_amount","total_order_amount","net_amount"],
    netRoiKeys: ["net_roi","net_pay_order_roi","total_prepay_and_pay_order_roi2_for_roi2","roi2","all_order_roi2","prepay_and_pay_order_roi2"],
    marketingRoiKeys: ["comprehensive_roi","comprehensive_marketing_roi","marketing_roi"],
    payRoiKeys: ["pay_order_roi","prepay_and_pay_order_roi","total_pay_order_roi","overall_pay_roi","roi"],
    targetRoiKeys: ["roi2_goal","net_roi_goal","roi_goal","target_roi","ecp_roi_goal","deep_roi_goal"],
    budgetKeys: ["daily_budget","day_budget","budget","ad_budget","campaign_budget"],
    modeKeys: ["smart_bid_type","bid_mode","delivery_mode","bid_type","marketing_goal_name"],
    subBuckets: ["ad_info","campaign_info","plan_info","promotion_info","base_info","info","metrics","stat","stats","stat_data","report","indicator","delivery_setting","setting","settings","budget_info","bid_info"],
    urlKeywords: ["/ad/api","/api/","uni","overall","prom","campaign","ad_list","plan","list","report"],
  };
  function readPath(obj, dotted) {
    let cur = obj;
    for (const part of String(dotted || "").split(".")) {
      if (!cur || typeof cur !== "object") return undefined;
      cur = cur[part];
    }
    return cur;
  }
  function flattenItem(item, buckets) {
    if (!item || typeof item !== "object") return null;
    const flat = { ...item };
    for (const bucket of buckets) {
      const sub = item[bucket];
      if (sub && typeof sub === "object" && !Array.isArray(sub)) {
        for (const [k, v] of Object.entries(sub)) if (!(k in flat) || flat[k] == null || flat[k] === "") flat[k] = v;
      }
    }
    return flat;
  }
  function pickNumeric(flat, keys, scale = 1) {
    for (const key of keys) {
      if (!(key in flat) || flat[key] === null || flat[key] === undefined || flat[key] === "") continue;
      const raw = flat[key];
      const num = typeof raw === "number" ? raw : parseMetric(raw);
      if (Number.isFinite(num)) return { value: scale === 1 ? num : round2(num * scale), key };
    }
    return null;
  }
  function pickText(flat, keys) {
    for (const key of keys) {
      const val = flat[key];
      if (typeof val === "string" && val.trim()) return val.trim();
      if (typeof val === "number" && Number.isFinite(val)) return String(val);
    }
    return "";
  }
  function parseFastApiPayload(payload, context = {}) {
    if (!payload || typeof payload !== "object") return null;
    const code = payload.code ?? payload.status_code;
    if (code !== undefined && code !== null && Number(code) !== 0 && String(code) !== "0") {
      return { error: String(payload.message || payload.msg || payload.status_msg || "API_ERROR"), code };
    }
    const spec = { ...fastDefaults, ...(context.rules?.fastApi || {}) };
    let list = null;
    for (const path of spec.listPaths) {
      const candidate = readPath(payload, path);
      if (Array.isArray(candidate)) { list = candidate; break; }
    }
    if (!list) return null;
    const pageInfo = readPath(payload, "data.page_info") || readPath(payload, "data.pagination") ||
      readPath(payload, "data.pager") || payload.page_info || payload.data || payload;
    const page = Number(pageInfo?.page ?? pageInfo?.page_no ?? pageInfo?.page_num ?? pageInfo?.pageNum ?? pageInfo?.current) || 1;
    const pageSize = Number(pageInfo?.page_size ?? pageInfo?.pageSize ?? pageInfo?.limit ?? pageInfo?.size) || list.length || 0;
    const total = Number(pageInfo?.total_number ?? pageInfo?.total_count ?? pageInfo?.total ?? pageInfo?.totalCount ?? pageInfo?.count);
    const totalPage = Number(pageInfo?.total_page ?? pageInfo?.totalPage ?? pageInfo?.pages) ||
      (Number.isFinite(total) && pageSize > 0 ? Math.ceil(total / pageSize) : 1);

    const runningWords = context.rules?.status?.runningKeywords || ["投放中","推广中","执行中","进行中","调控中"];
    const excludedWords = context.rules?.status?.excludedKeywords || ["暂停","结束","审核","待投","未投","已停止"];
    const runningCode = /^(?:AD_STATUS_DELIVERY_OK|CAMPAIGN_STATUS_ENABLE|ENABLE|DELIVERY_OK|RUNNING|ACTIVE|ONLINE|IN_DELIVERY)$/i;
    const excludedCode = /PAUSE|DISABLE|STOP|DELETE|AUDIT|REJECT|FROZEN|OFFLINE|END|NOT_START|DRAFT/i;
    const scale = Number.isFinite(context.moneyScale) && context.moneyScale > 0 ? context.moneyScale : 1;
    const pageUrl = context.pageUrl || "https://qianchuan.jinritemai.com/";
    const active = context.activeText || "";
    const rows = [];
    let recognized = 0, inactive = 0;

    for (const rawItem of list) {
      const flat = flattenItem(rawItem, spec.subBuckets);
      if (!flat) continue;
      const planId = pureId(pickText(flat, spec.idKeys));
      const name = pickText(flat, spec.nameKeys);
      const costPick = pickNumeric(flat, spec.costKeys, scale);
      const ordersPick = pickNumeric(flat, spec.orderKeys, 1);
      const amountPick = pickNumeric(flat, spec.amountKeys, scale);
      const netRoiPick = pickNumeric(flat, spec.netRoiKeys, 1);
      const mktRoiPick = !netRoiPick ? pickNumeric(flat, spec.marketingRoiKeys, 1) : null;
      const payRoiPick = !netRoiPick && !mktRoiPick ? pickNumeric(flat, spec.payRoiKeys, 1) : null;
      if ((!planId && !name) || !costPick || (!ordersPick && !amountPick && !netRoiPick && !mktRoiPick && !payRoiPick)) continue;
      recognized++;

      const statusValues = spec.statusKeys.map(k => flat[k]).filter(v => v !== undefined && v !== null && v !== "").map(v => String(v).trim());
      let isExcluded = statusValues.some(v => excludedWords.some(w => v.includes(w)) || excludedCode.test(v));
      let isRunning = statusValues.some(v => runningWords.some(w => v.includes(w)) || runningCode.test(v));
      if (!isRunning && !isExcluded && statusValues.length) {
        isRunning = statusValues.some(v => v === "1" || v === "true");
        if (!isRunning && statusValues.some(v => v === "0" || v === "2" || v === "false")) isExcluded = true;
      }
      if (isExcluded || (statusValues.length && !isRunning)) { inactive++; continue; }

      const targetPick = pickNumeric(flat, spec.targetRoiKeys, 1);
      const budgetPick = pickNumeric(flat, spec.budgetKeys, scale);
      const modeRaw = pickText(flat, spec.modeKeys);
      const modeHint = /NO_BID|放量/i.test(modeRaw) ? "放量投放" :
        (/CONSERVATIVE|CUSTOM|控成本/i.test(modeRaw) || (targetPick?.value > 0)) ? "控成本投放" : "";
      const source = detectSourceChannel(pageUrl, active, modeHint, context.rules?.pages);
      const roiPick = netRoiPick || mktRoiPick || payRoiPick;
      const roiLabel = netRoiPick ? "净成交ROI" : mktRoiPick ? "综合营销ROI" : payRoiPick ? "支付ROI" : "";
      rows.push({
        sourceChannel: source.channel,
        sourceLabel: source.label,
        planId,
        key: planId ? "id:" + planId : "name:" + name,
        name: name || ("计划 " + planId),
        cost: round2(costPick.value),
        roi: roiPick ? round2(roiPick.value) : null,
        roiLabel,
        roiIsReference: Boolean(payRoiPick),
        netGmv: amountPick ? round2(amountPick.value) : null,
        orders: ordersPick ? ordersPick.value : null,
        budget: budgetPick && budgetPick.value > 0 ? round2(budgetPick.value) : null,
        targetRoi: targetPick && targetPick.value > 0 ? round2(targetPick.value) : null,
      });
    }
    if (list.length > 0 && recognized === 0) return null;
    if (list.length === 0 && !(Number.isFinite(total) && total === 0 && spec.urlKeywords.some(k => String(context.url || "").includes(k)))) {
      return null;
    }
    return { rows, total: Number.isFinite(total) ? total : list.length, page, pageSize, totalPage, recognized, inactive, rawCount: list.length };
  }


  function parseMaterialApiPayload(payload, context = {}) {
    if (!payload || payload.code != null && Number(payload.code) !== 0) return [];
    const paths = [...fastDefaults.listPaths,'data.material_list','data.image_list','data.creative_list'];
    const list = paths.map(p=>readPath(payload,p)).find(Array.isArray) || [];
    return list.map(item=>{
      const buckets = ['material_info','image_info','creative_info',...fastDefaults.subBuckets];
      let f = item;
      for (let i=0;i<3;i++) f=flattenItem(f,buckets);
      if (!f || !(/material|image|creative/i.test(context.url || '') || ['material_id','image_id','creative_id','material_source','image_url','url'].some(k=>k in f))) return null;
      const text = keys=>pickText(f,keys);
      const status=text(['delivery_status_name','opt_status','status_name','material_status','status']);
      if (/暂停|移除|删除|拒绝|PAUSE|REMOVE|DELETE|REJECT|DISABLE/i.test(status)) return null;
      const materialName=text(['material_name','file_name','image_name','title','name']);
      const yes=v=>v === true || v === 1 || /^(true|1)$/i.test(String(v));
      const isMain=['is_main_image','is_main','is_primary','is_product_main','main_image'].some(k=>yes(f[k])) || /\[主图\]|主图标签/.test(materialName+' '+text(['tag','label','tags']));
      const removable=!isMain && !['can_remove','can_delete','allow_remove','removable'].some(k=>f[k] === false || f[k] === 0 || /^(false|0)$/i.test(String(f[k])));
      const num=keys=>pickNumeric(f,keys)?.value ?? null;
      const cost=num(fastDefaults.costKeys), amount=num([...fastDefaults.amountKeys,'netGmv','amount']);
      const roi=num([...fastDefaults.netRoiKeys,...fastDefaults.marketingRoiKeys,...fastDefaults.payRoiKeys]) ?? (cost>0 && amount!==null ? round2(amount/cost):null);
      return {materialId:text(['material_id','image_id','creative_id','file_id','id']),materialName,materialSource:text(['material_source_name','source_name','material_source','source','create_source','origin_type','source_type']),status,isMain,removable,cost,orders:num(fastDefaults.orderKeys),roi,adId:text(['ad_id','adid','adId','promotion_id','campaign_id'])};
    }).filter(Boolean).filter(m=>!context.planId || !m.adId || String(m.adId)===String(context.planId));
  }
  function classifyMaterialRisk(m) {
    const name=m.materialName || '', source=m.materialSource || '';
    const auto=/智能扩展|自动抓取|系统抓取|智能生成|AIGC|自动衍生|系统推荐|智能创意|商品自动|系统自动|AUTO|SMART|EXPAND|SYSTEM/i.test(source);
    const sku=/规格图_|sku图/i.test(name), sub=/(?:商品主图_(?:[2-9](?!\d)|\d{2,})|副图)/i.test(name);
    return {isAutoOrSub:auto || sku || sub,categoryLabel:auto?'自动抓取/扩展图':sku?'SKU规格图':sub?'轮播副图':'普通副图'};
  }
  function detectMaterialBurn(m,plan,config) {
    const c={...defaults,...config};
    if (!c.materialAlertEnabled || m.isMain === true || m.removable === false || !Number.isFinite(m.cost) || m.cost<=0) return null;
    const cls=classifyMaterialRisk(m); let kind,label,priority,threshold;
    if (cls.isAutoOrSub && m.orders===0 && m.cost>=c.materialAutoBurnThreshold) [kind,label,priority,threshold]=['material_auto_burn','垃圾素材空烧',88,c.materialAutoBurnThreshold];
    else if (cls.isAutoOrSub && c.materialAutoLowRoiFloor>0 && m.cost>=c.materialAutoLowRoiMinCost && Number.isFinite(m.roi) && m.roi<c.materialAutoLowRoiFloor) [kind,label,priority,threshold]=['material_low_roi','垃圾素材低效',72,c.materialAutoLowRoiMinCost];
    else if (!cls.isAutoOrSub && m.orders===0 && m.cost>=c.materialGeneralBurnThreshold) [kind,label,priority,threshold]=['material_general_burn','单图空烧',80,c.materialGeneralBurnThreshold];
    return kind ? {...m,...cls,kind,label,priority,threshold}:null;
  }
  function buildUniMaterialDrawerUrl(baseUrl,planId,day=localDay()) {
    const u=new URL(baseUrl); if (!/\/uni-prom(?:\/|$)/.test(u.pathname)) return '';
    u.searchParams.set('adid',String(planId)); u.searchParams.set('dr',day+','+day); return u.href;
  }
  function materialSummary(a) {
    return '垃圾素材：'+a.materialName+'（ID：'+a.materialId+'｜'+(a.materialSource || a.categoryLabel)+'） 今日消耗：'+a.amount+'元｜成交：'+a.orders+'单'+(a.type==='material_low_roi'?'｜ROI：'+a.roi:'')+' 建议：打开该计划「素材 → 图片」核对，不自动修改';
  }
  const compareAlerts = (a,b) => (b.priority || 0) - (a.priority || 0) || (b.amount || 0) - (a.amount || 0);
  const api = { parseMaterialApiPayload, classifyMaterialRisk, detectMaterialBurn, buildUniMaterialDrawerUrl, materialSummary, columnLabel,planColumn,costColumn,amountColumn,ordersColumn,cloudColumns,selectColumn,parseMetric,missingColumnNames,missingColumns,columnNotice,updateColumnIssue, compareAlerts, extractUrlPage, resetRefreshPageToFirst, extractOverallLockedParams, restoreOverallLockedParamsUrl, extractOverallSubTab, restoreOverallSubTabUrl, driftAnomaly, detectSourceChannel, updateMultiDayBurn, detectLowRoi, parseFastApiPayload, defaults, localDay, buildTodayRefreshUrl, dateInUrl, updateBurnAnchorAndDetect, detectShortBurn,
    updateSnapshots, isInDndWindow, nextDndEndTimestamp, extractTargetRoiFromRow, extractSettingsBudget, pureId, round2 };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else globalThis.QcGuard = api;
})();
