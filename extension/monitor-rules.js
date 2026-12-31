(() => {
"use strict";
const defaultRules = Object.freeze({
  pages: {
    chengfangKeywords: ["乘方"],
    overallKeywords: ["全域"],
    overallPathSegments: ["overall-prom", "aurora"],
    overallSelfServeLabels: ["商品自选", "商品自投", "商品推广", "商品推"],
    overallManagedLabels: ["全店托管"],
    overallSelfServeTab: "1",
    overallManagedTab: "2",
    activeSelector: "[aria-selected=true],[aria-checked=true],[aria-pressed=true],.ovui-radio-item--checked,.oc-tabs-tab-active,.arco-tabs-header-title-active,.semi-tabs-tab-active,.ant-tabs-tab-active,.aurora-qc-radio-button-wrapper-checked,.aurora-qc-tabs-tab-active,.ant-radio-button-wrapper-checked",
    tabSelector: "[role=tab],button,[role=button],.ovui-radio-item,.oc-tabs-tab,.arco-tabs-header-title,.semi-tabs-tab,.ant-tabs-tab,label,[role=radio],.aurora-qc-radio-button-wrapper,.aurora-qc-tabs-tab,.ant-radio-button-wrapper",
  },
  table: {
    viewSelector: "table,[role=grid],[role=table]",
    headerRowSelector: "thead tr,[role=row]",
    bodyRowSelector: "tbody tr,[role=row]",
    cellSelector: "td,th,[role=cell],[role=gridcell],[role=rowheader],[role=columnheader]",
    loadingSelector: "[aria-busy=true],[class*=skeleton],[class*=loading-mask]",
    summaryPrefixes: ["合计", "总计", "汇总"],
    planIdParameters: ["plan_id", "campaign_id", "ad_id"],
  },
  columns: {
    planKeywords: ["计划", "任务", "商品"],
    statusKeywords: ["状态"],
    costKeywords: ["消耗", "综合成本", "综合营销成本"],
    orderKeywords: ["净成交订单数", "成交订单数", "支付订单数"],
    amountKeywords: ["净成交金额", "成交金额", "支付金额"],
    roiKeywords: ["净成交", "综合营销", "ROI"],
    roiExclusions: ["目标", "出价"],
    settingsKeywords: ["设置"],
    budgetKeywords: ["预算"],
    budgetExclusions: ["组预算", "消耗"],
  },
  status: {
    runningKeywords: ["投放中", "推广中", "执行中", "进行中", "调控中"],
    excludedKeywords: ["暂停", "结束", "审核", "待投", "未投", "已停止"],
  },
  pagination: {
    rootSelector: '[class*="pagination" i],[class*="pager" i],.semi-page,[aria-label*="分页"],nav',
    nextSelector: '[class*="next" i],[aria-label*="下一页"],[aria-label*="next" i],[title*="下一页"],[title*="next" i]',
    controlsSelector: "li,button,a,span,div,[role=button]",
    disabledSelector: '[disabled],[aria-disabled=true],[class*="disabled" i]',
    excludedSelector: '[class*="swiper" i],[class*="carousel" i],[class*="banner" i],[class*="slide" i]',
    activeSelector: '[aria-current=page],.arco-pagination-item-active,.ovui-pagination-item-active,.semi-page-item-active,.oc-pagination-item-active,.ant-pagination-item-active,[class*="item-active" i],[class*="page-active" i]',
    nextLabels: ["下一页", ">", "›"],
    pageSize: 50,
  },
  fastApi: {
    listPaths: ["data.list", "data.ad_list", "data.campaign_list", "data.promotion_list", "data.items", "data.data_list", "data.records", "list", "items", "ad_list"],
    idKeys: ["ad_id", "campaign_id", "plan_id", "promotion_id", "task_id", "id"],
    nameKeys: ["ad_name", "campaign_name", "plan_name", "promotion_name", "task_name", "name", "title"],
    statusKeys: ["status_name", "status_text", "ad_status_name", "delivery_status_name", "opt_status", "ad_status", "campaign_status", "delivery_status", "marketing_status", "status"],
    costKeys: ["stat_cost_for_roi2", "stat_cost", "cost", "overall_cost", "total_cost", "ad_cost", "comprehensive_cost", "comprehensive_marketing_cost", "marketing_cost"],
    orderKeys: ["net_order_count", "net_pay_order_count", "net_order_cnt", "total_prepay_and_pay_order_count_for_roi2", "ecp_convert_cnt", "pay_order_count", "total_pay_order_count", "order_count", "convert_cnt", "pay_order_cnt", "orders"],
    amountKeys: ["net_pay_order_amount", "net_gmv", "net_pay_amount", "total_prepay_and_pay_order_gmv_for_roi2", "total_pay_order_gmv_for_roi2", "pay_order_amount", "pay_order_gmv", "gmv", "convert_amount", "total_order_amount", "net_amount"],
    netRoiKeys: ["net_roi", "net_pay_order_roi", "total_prepay_and_pay_order_roi2_for_roi2", "roi2", "all_order_roi2", "prepay_and_pay_order_roi2"],
    marketingRoiKeys: ["comprehensive_roi", "comprehensive_marketing_roi", "marketing_roi"],
    payRoiKeys: ["pay_order_roi", "prepay_and_pay_order_roi", "total_pay_order_roi", "overall_pay_roi", "roi"],
    targetRoiKeys: ["roi2_goal", "net_roi_goal", "roi_goal", "target_roi", "ecp_roi_goal", "deep_roi_goal"],
    budgetKeys: ["daily_budget", "day_budget", "budget", "ad_budget", "campaign_budget"],
    modeKeys: ["smart_bid_type", "bid_mode", "delivery_mode", "bid_type", "marketing_goal_name"],
    urlKeywords: ["/ad/api", "/api/", "uni", "overall", "prom", "campaign", "ad_list", "plan", "list", "report"],
  },
});

const schema = {
  pages:{chengfangKeywords:"list",overallKeywords:"list",overallPathSegments:"list",overallSelfServeLabels:"list",overallManagedLabels:"list",
    overallSelfServeTab:"text",overallManagedTab:"text",activeSelector:"selector",tabSelector:"selector"},
  table:{viewSelector:"selector",headerRowSelector:"selector",bodyRowSelector:"selector",cellSelector:"selector",
    loadingSelector:"selector",summaryPrefixes:"list",planIdParameters:"list"},
  columns:{planKeywords:"list",statusKeywords:"list",costKeywords:"list",orderKeywords:"list",amountKeywords:"list",
    roiKeywords:"list",roiExclusions:"list",settingsKeywords:"list",budgetKeywords:"list",budgetExclusions:"list"},
  status:{runningKeywords:"list",excludedKeywords:"list"},
  pagination:{rootSelector:"selector",nextSelector:"selector",controlsSelector:"selector",disabledSelector:"selector",
    excludedSelector:"selector",activeSelector:"selector",nextLabels:"list",pageSize:"size"},
};
const text = value => typeof value === "string" && value.trim().length > 0;
function validRules(rules, doc) {
  return Object.entries(schema).every(([group, fields]) => Object.entries(fields).every(([name,type]) => {
    const value = rules?.[group]?.[name];
    if (type === "list") return Array.isArray(value) && value.length > 0 && value.every(text);
    if (type === "size") return Number.isInteger(value) && value > 0 && value <= 1000;
    if (!text(value)) return false;
    if (type === "selector" && doc) {
      try { doc.createDocumentFragment().querySelector(value); } catch { return false; }
    }
    return true;
  }));
}

function pageUrl(raw) {
  try {
    const url = new URL(raw);
    return url.protocol === "https:" && !url.port ? url : null;
  } catch { return null; }
}

const isQianchuanHost = host => host === "qianchuan.jinritemai.com" || host.endsWith(".qianchuan.jinritemai.com");
const isQianchuanPage = raw => isQianchuanHost(pageUrl(raw)?.hostname || "");
const validAadvid = value => typeof value === "string" && /^\d{1,128}$/.test(value);
const shopParameters = ["aadvid","aavid","advertiser_id","advertiserid","advid"];

function decodeRoute(value) {
  try { return decodeURIComponent(value); } catch { return value; }
}

function queryEntries(query) {
  const params = !/[=&]/.test(query) && /%3d/i.test(query) ? decodeRoute(query) : query;
  return new URLSearchParams(params);
}

function shopFromUrl(raw) {
  const url = pageUrl(raw);
  if (!url || !(isQianchuanHost(url.hostname) || ["compass.jinritemai.com","ad.oceanengine.com"].includes(url.hostname))) {
    return {aadvid:"",specified:false};
  }
  const hash = url.hash.slice(1);
  const route = !/[?=&]/.test(hash) && /%3f/i.test(hash) ? decodeRoute(hash) : hash;
  const queryStart = route.indexOf("?");
  const values = new Map();
  for (const [key,value] of [...queryEntries(url.search.slice(1)), ...queryEntries(queryStart >= 0 ? route.slice(queryStart+1) : route)]) {
    const name = key.toLowerCase();
    if (!value || !shopParameters.includes(name)) continue;
    if (!values.has(name)) values.set(name,new Set());
    values.get(name).add(value);
  }
  for (const name of shopParameters) {
    const candidates = values.get(name);
    if (!candidates || ![...candidates].some(validAadvid)) continue;
    return {aadvid:candidates.size === 1 ? candidates.values().next().value : "",specified:true};
  }
  return {aadvid:"",specified:values.size > 0};
}

function aadvid(raw) {
  return shopFromUrl(raw).aadvid;
}


const api={defaultRules,validRules,aadvid,shopFromUrl,isQianchuanPage,validAadvid};
if(typeof module!=="undefined"&&module.exports)module.exports=api;
else globalThis.QcMonitorRules=api;
})();
