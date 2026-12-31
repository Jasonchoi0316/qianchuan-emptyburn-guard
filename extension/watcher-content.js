"use strict";
(() => {
  const sessionKey = "__qcEmptyBurnGuardSession";
  if (globalThis[sessionKey]) return;
  globalThis[sessionKey] = true;
  const engine = globalThis.QcGuard;
  const tourRules = globalThis.QcTour;
  const monitorRules = globalThis.QcMonitorRules;
  let rules, columns;
  const has = (text,values) => values.some(value=>text.includes(value));
  const authorized = () => Boolean(rules && !stopped);
  const sourceOf = (active,settings = "") => engine.detectSourceChannel(location.href,active,settings,rules.pages);
  const badge = document.createElement("aside");
  badge.id = "qc-empty-burn-guard";
  badge.style.cssText = "position:fixed;top:12px;right:16px;z-index:2147483000;pointer-events:none";
  const shadow = badge.attachShadow({mode:"open"});
  const status = document.createElement("span");
  status.style.cssText = "display:block;padding:5px 10px;border-radius:999px;border:1px solid #dbe4ec;background:#fff;color:#166534;font:12px/1.4 system-ui;box-shadow:0 2px 10px #0f172a14";
  shadow.append(status);
  const clean = value => (value || "").normalize("NFKC").replace(/\s+/g, " ").trim();
  const read = cell => cell?.textContent ?? "";
  function linesOf(cell) {
    const parts = [];
    function collect(node) {
      if (node.nodeType === 3) { parts.push(node.textContent); return; }
      if (node.nodeType !== 1 || node.matches("script,style,svg,[hidden],[aria-hidden=true]")) return;
      const block = node.matches("br,div,p,li,section");
      if (block) parts.push("\n");
      for (const child of node.childNodes) collect(child);
      if (block) parts.push("\n");
    }
    for (const child of cell?.childNodes || []) collect(child);
    return parts.join("").split(/\r?\n/).map(clean).filter(Boolean);
  }
  const isVisible = node => Boolean(node) && !node.hidden && node.getAttribute?.("aria-hidden") !== "true" &&
    (node.offsetParent !== null || node.getClientRects().length > 0);
  const metric = cell => engine.parseMetric(linesOf(cell)[0]);
  const cellsOf = row => [...row.children].filter(cell => cell.matches(rules.table.cellSelector));

  const summary = text => rules.table.summaryPrefixes.some(prefix=>clean(text).startsWith(prefix)) ||
    /^共\s*\d+\s*(条计划|个商品|条)/.test(clean(text));
  function headerCells(view) {
    const rows = [...view.querySelectorAll(rules.table.headerRowSelector)].filter(row => row.closest(rules.table.viewSelector) === view);
    const leaf = rows.filter(row => {
      const cells = cellsOf(row);
      return !summary(read(row)) && cells.some(cell => cell.matches("th,[role=columnheader]") && /[\p{L}]/u.test(read(cell))) &&
        cells.filter(cell => metric(cell) !== null).length <= cells.length / 2;
    }).at(-1);
    return leaf ? cellsOf(leaf) : [];
  }

  function tableLoading() {
    return document.readyState === "loading" || [...document.querySelectorAll(rules.table.loadingSelector)].some(isVisible);
  }
  function planTableShowsEmpty() {
    const selector = rules.table.viewSelector;
    const views = [...document.querySelectorAll(selector)].filter(isVisible)
      .map(view=>({view,headers:headerCells(view)}));
    const planHeader = ({headers}) => headers.some(cell=>columns.plan(engine.columnLabel(read(cell))));
    const empty = view => [...view.querySelectorAll('[role=status],td,[class*="empty" i]')].some(node=>
      isVisible(node) && node.closest(selector) === view &&
      /^(?:暂无数据|暂无计划|暂无符合条件的计划|没有符合条件的计划)(?:[，,。.]?\s*请调整筛选条件[。.]?)?$/.test(clean(read(node))));
    for (const {view} of views.filter(planHeader)) {
      if (empty(view)) return true;
      for (let outer=view.parentElement, depth=0; outer && outer !== document.body && depth<6; outer=outer.parentElement,depth++) {
        const peers = views.filter(peer=>peer.view !== view && outer.contains(peer.view) &&
          !peer.view.contains(view) && !view.contains(peer.view));
        if (peers.some(planHeader)) break;
        const bodies = peers.filter(peer=>!peer.headers.length);
        if (bodies.length) {
          if (bodies.some(({view:body})=>empty(body))) return true;
          break;
        }
      }
    }
    return false;
  }

  function inspectColumns(allowLoading = false) {
    if (!authorized() || !allowLoading && tableLoading()) return null;
    const tables = [...document.querySelectorAll(rules.table.viewSelector)].filter(isVisible).map(view=>({
      view,headers:headerCells(view).filter(isVisible).map(cell=>engine.columnLabel(read(cell))).filter(Boolean),
    }));
    const candidates = tables.filter(table=>table.headers.some(columns.plan));
    if (!candidates.length) return null;
    const groups = candidates.map(table=>{
      const headers = [...table.headers];
      for (let outer=table.view.parentElement,depth=0;outer && outer!==document.body && depth<6;outer=outer.parentElement,depth++) {
        if (candidates.some(other=>other!==table && outer.contains(other.view))) break;
        const nearby = tables.filter(other=>outer.contains(other.view)).flatMap(other=>other.headers);
        if (nearby.length>headers.length) headers.splice(0,headers.length,...nearby);
        if (headers.some(columns.cost) && headers.some(label=>columns.amount(label)||columns.orders(label))) break;
      }
      return headers;
    });
    const ready = groups.filter(headers=>headers.length>=2);
    if (!ready.length) return null;
    const headers = ready.find(headers=>columns.missing(headers).length===0) || ready[0];
    return {headers,missing:columns.missing(headers)};
  }

  function planIdentity(row, nameCell, header, name) {
    let planId = engine.pureId(row.dataset.planId || row.dataset.campaignId);
    const raw = linesOf(nameCell).join("\n");
    planId ||= engine.pureId(raw.match(/(?:计划|任务)\s*ID\s*[:：]?\s*(\d{6,})\b/i)?.[1]);
    for (const link of row.querySelectorAll("a[href]")) {
      if (planId) break;
      try {
        const params = new URL(link.href, location.href).searchParams;
        planId ||= rules.table.planIdParameters.map(name=>engine.pureId(params.get(name))).find(Boolean);
      } catch { continue; }
    }
    planId ||= engine.pureId(raw.match(/(?:^|[\s（(])ID\s*[:：]?\s*(\d{16})(?!\d)/i)?.[1]);
    if (!planId && /^\d{16}$/.test(row.dataset.rowKey || "")) planId = row.dataset.rowKey;
    if (!planId && /计划|任务/.test(header)) {
      planId = engine.pureId(raw.match(/(?:^|[\s（(])ID\s*[:：]?\s*(\d{6,})\b/i)?.[1] || row.dataset.rowKey);
    }
    return { planId, key: planId ? "id:" + planId : "name:" + name };
  }

  const overallControls = "label,[role=radio],.aurora-qc-radio-button-wrapper,.aurora-qc-tabs-tab,.ant-radio-button-wrapper";
  function activeText() {
    const active = [...document.querySelectorAll(rules.pages.activeSelector)].filter(isVisible);
    if (location.pathname.split("/").some(segment=>rules.pages.overallPathSegments.includes(segment))) {
      const checked = 'label:has(input[type=radio]:checked),[class$="-checked"],[class*="-checked "]';
      for (const node of document.querySelectorAll(overallControls+","+checked)) {
        const label = clean(read(node));
        if (isVisible(node) && selectedControl(node) &&
            [...rules.pages.overallManagedLabels,...rules.pages.overallSelfServeLabels].includes(label)) active.push(node);
      }
    }
    return [...new Set(active)].map(read).join(" ");
  }

  const rowKey = row => row.dataset.rowKey || "";
  function scanPlans(observation) {
    if (!authorized()) return [];
    const active = activeText(), results = new Map();
    const tables = [...document.querySelectorAll(rules.table.viewSelector)].filter(isVisible).map(view => ({view, header:headerCells(view),
      rows:[...view.querySelectorAll(rules.table.bodyRowSelector)].filter(row => row.closest(rules.table.viewSelector) === view && isVisible(row) &&
        !summary(read(row)) && !cellsOf(row).some(cell => cell.matches("th,[role=columnheader]")))
    }));
    const columnsFor = group => group.flatMap(table => table.header.map((cell,i) => ({table,i,rect:cell.getBoundingClientRect(),
      label:engine.columnLabel(read(cell))})));
    const select = candidates => {
      const spec = rules.columns;
      const find = (keywords,exclusions = []) => candidates.find(col=>has(col.label,keywords) && !has(col.label,exclusions));
      const name = candidates.find(col=>columns.plan(col.label));
      const status = find(spec.statusKeywords);
      const cost = engine.selectColumn(candidates,columns.costRank);
      const preferredRoi = spec.roiKeywords.filter(keyword=>keyword.toUpperCase() !== "ROI");
      const ranking = preferredRoi.map(keyword=>candidates.find(col=>/ROI/i.test(col.label) &&
        col.label.includes(keyword) && !has(col.label,spec.roiExclusions))).find(Boolean);
      const roi = ranking || find(spec.roiKeywords,spec.roiExclusions);
      const orders = engine.selectColumn(candidates,columns.ordersRank);
      const prefix = roi?.label.match(/^\d+小时/)?.[0];
      const amount = engine.selectColumn(candidates,columns.amountRank);
      const gmv = (prefix && amount && candidates.find(col=>col.label.startsWith(prefix) &&
        columns.amountRank(col.label) === columns.amountRank(amount.label))) || amount;
      return name && status && cost && (orders || gmv) ? [name,status,cost,roi,gmv,find(spec.settingsKeywords),find(spec.budgetKeywords,spec.budgetExclusions),orders,!ranking] : null;
    };
    const scanned = new Set();
    for (const table of tables.filter(t => t.header.length)) {
      if (scanned.has(table)) continue;
      let group = [table], selection = select(columnsFor(group));
      for (let outer = table.view.parentElement, depth=0; (!selection || group.every(t=>!t.rows.length)) && outer && outer !== document.body && depth<6; outer=outer.parentElement,depth++) {
        group = tables.filter(t=>outer.contains(t.view));
        selection = select(columnsFor(group));
      }
      if (!selection) continue;
      const [nameColumn,status,costCol,roi,gmv,settingsCol,budget,orders,reference] = selection;
      const chosen = [nameColumn,status,costCol,roi,gmv,settingsCol,budget,orders];
      const bodies = chosen.map(col => {
        if (!col || col.table.rows.length) return col?.table;
        const center = (col.rect.left+col.rect.right)/2;
        return group.filter(t=>t.rows.length && !t.header.length).find(t => {
          const rect=t.view.getBoundingClientRect(); return center>=rect.left-2 && center<=rect.right+2;
        });
      });
      if (!bodies[0]?.rows.length) continue;
      for (const col of chosen) if (col) scanned.add(col.table);
      const anchor = bodies[0], indexes = new Map(), anchorTops = new Map();
      const columns = chosen.map((col,n) => {
        const body = bodies[n];
        if (!col || !body) return null;
        if (!indexes.has(body)) {
          indexes.set(body, {byKey:new Map(body.rows.filter(rowKey).map(row => [rowKey(row),row])),
            cells:new Map(body.rows.map(row => [row,cellsOf(row)]))});
        }
        const index = indexes.get(body);
        const firstCells = index.cells.get(body.rows[0]);
        let cellIndex = col.i;
        if (body !== col.table && firstCells?.length !== col.table.header.length) {
          const center = (col.rect.left+col.rect.right)/2;
          const resolved = firstCells?.findIndex(cell => {
            const rect = cell.getBoundingClientRect();
            return center >= rect.left-2 && center <= rect.right+2;
          });
          if (resolved >= 0) cellIndex = resolved;
        }
        return {body,index,cellIndex};
      });
      const aligned = anchor.rows.map((row,rowIndex) => columns.map(column => {
        if (!column) return null;
        const {body,index,cellIndex} = column;
        let match = body === anchor ? row : index.byKey.get(rowKey(row));
        if (!match) {
          index.tops ||= body.rows.map(other => other.getBoundingClientRect().top);
          if (!anchorTops.has(row)) anchorTops.set(row,row.getBoundingClientRect().top);
          const position = index.tops.findIndex(top => Math.abs(top-anchorTops.get(row)) <= 14);
          match = body.rows[position] || body.rows[rowIndex];
        }
        return index.cells.get(match)?.[cellIndex];
      }));
      const [nameIdx,statusIdx,costIdx,selectedRoi,gmvIdx,settingsIdx,budgetIdx]=[0,1,2,3,4,5,6];
      for (const cells of aligned) {
        if (observation) observation.total++;
        if (!cells[nameIdx] || !cells[statusIdx] || !cells[costIdx]) continue;
        const state = clean(read(cells[statusIdx]));
        const excluded = has(state,rules.status.excludedKeywords);
        const running = has(state,rules.status.runningKeywords);
        if (excluded || !running) {
          if (observation && excluded && !running && clean(read(cells[nameIdx]))) observation.inactive++;
          continue;
        }
        const name = clean(linesOf(cells[nameIdx]).find(line => line && !/^(扶持中|升级乘方|投放中)$|^(?:计划\s*)?ID\s*[:：]/i.test(line))).replace(/(?:计划\s*)?ID\s*[:：]?\s*\d+.*$/i, "").trim();
        const cost = metric(cells[costIdx]);
        if (!name || cost === null) {
          if (observation) observation.unparsedRunning++;
          continue;
        }
        const identity = planIdentity(cells[nameIdx].parentElement, cells[nameIdx], nameColumn.label, name);
        const settings = read(cells[settingsIdx]);
        const source = sourceOf(active,settings);
        const roiLabel = roi?.label ? (/净成交/.test(roi.label) ? "净成交ROI" : /综合营销/.test(roi.label) ? "综合营销ROI" : "支付ROI") : "";
        results.set(identity.key, {
          sourceChannel:source.channel,sourceLabel:source.label,
          ...identity, name, cost, roi:metric(cells[selectedRoi]), roiLabel, netGmv:metric(cells[gmvIdx]),orders:metric(cells[7]),
          roiIsReference: Boolean(roi && reference),
          budget:metric(cells[budgetIdx]) || engine.extractSettingsBudget(settings),
          targetRoi:engine.extractTargetRoiFromRow(settings),
        });
      }
    }
    return [...results.values()];
  }

  function readPageState() {
    const selectors = "[role=alert],[role=dialog],[class*=modal],[class*=toast],[class*=error]";
    const messages = [...document.querySelectorAll(selectors)].filter(isVisible).map(node => clean(read(node)).slice(0, 240));
    const login = /(?:^|\/)(?:login|passport|signin|sso)(?:\/|$)/i.test(location.pathname) ||
      messages.some(text => /登录失效|登录已过期|请重新登录|请先登录|会话已过期/.test(text));
    const error = messages.find(text => /网络异常|接口报错|接口异常|加载失败|请求失败|系统异常|服务异常|获取数据失败/.test(text));
    const picker = [...document.querySelectorAll("input[type=date],input[placeholder*=日期],[class*=date-picker],[class*=datepicker],[data-testid*=date]")]
      .filter(isVisible).find(node => /\d{4}[-/]\d{2}[-/]\d{2}/.test(node.value || read(node)));
    const displayedDay = (picker?.value || read(picker)).match(/\d{4}[-/]\d{2}[-/]\d{2}/)?.[0].replaceAll("/", "-");
    const risk = tourRules.tourRisk(location.pathname,[document.title,...messages,
      ...[...document.querySelectorAll("h1,h2,[class*=captcha],iframe[src*=captcha]")].filter(isVisible)
        .map(node => node.matches("iframe") ? "需要安全验证" : clean(read(node)).slice(0,240))].join(" "));
    return { anomaly: login ? "千川登录失效，请重新登录" : error || "", displayedDay,risk };
  }

  let timer, pendingDelay, stopped = false, retries = 0, perfStyle;
  const isContextInvalidated = error => !globalThis.chrome?.runtime?.id ||
    /Extension context invalidated/i.test(String(error?.message || error || ""));
  function stop() {
    if (stopped) return;
    stopped = true;
    clearTimeout(timer); pendingDelay?.(); badge.remove();
    perfStyle?.remove();
    try { chrome.runtime.onMessage.removeListener(onMessage); } catch {}
    delete globalThis[sessionKey];
  }
  function isRunning() {
    if (isContextInvalidated()) stop();
    return !stopped;
  }
  function onMessage(message) { if (message?.type === "GUARD_STOP") stop(); }
  if (!isRunning()) return;
  chrome.runtime.onMessage.addListener(onMessage);
  const delay = ms => new Promise(resolve => {
    if (!isRunning()) { resolve(); return; }
    let fallback;
    const finish = () => {
      if (pendingDelay !== finish) return;
      clearTimeout(fallback);
      pendingDelay = null;
      resolve();
    };
    pendingDelay = finish;
    async function sleep() {
      try {
        const result = await chrome.runtime.sendMessage({type:"GUARD_SLEEP",ms});
        if (pendingDelay !== finish || !isRunning()) return;
        if (result?.ok) { finish(); return; }
      } catch (error) {
        if (pendingDelay !== finish) return;
        if (isContextInvalidated(error)) { stop(); return; }
      }
      fallback = setTimeout(() => { isRunning(); finish(); },ms);
    }
    sleep();
  });
  async function waitFor(readValue, timeout = 12000, interval = 250) {
    const end = Date.now() + timeout;
    while (isRunning() && Date.now() < end) {
      const value = readValue();
      if (value) return value;
      const remaining = end - Date.now();
      if (remaining <= 0) break;
      await delay(Math.min(interval,remaining));
    }
    return isRunning() ? readValue() || null : null;
  }
  const enabled = node => node && isVisible(node) && !node.closest(rules.pagination.disabledSelector);
  function pagers() {
    if (!authorized()) return [];
    const {rootSelector,nextSelector,controlsSelector,excludedSelector} = rules.pagination;
    return [...document.querySelectorAll(rootSelector)].filter(root => {
      if (root.closest(excludedSelector) || !isVisible(root)) return false;
      return /条\s*\/\s*页/.test(read(root)) || [...root.querySelectorAll(controlsSelector)].some(node =>
        !node.closest(excludedSelector) && (clean(read(node)) === "1" || node.matches(nextSelector)));
    }).sort((a,b) => b.getBoundingClientRect().top - a.getBoundingClientRect().top);
  }
  function pageControls() {
    const root = pagers()[0];
    const {controlsSelector,excludedSelector} = rules.pagination;
    return root ? [...root.querySelectorAll(controlsSelector)].filter(node => !node.closest(excludedSelector)) : [];
  }
  const pageButton = page => pageControls().find(node => enabled(node) && clean(read(node)) === String(page));
  const nextButton = page => pageButton(page+1) || pageControls().find(node =>
    enabled(node) && (node.matches(rules.pagination.nextSelector) || rules.pagination.nextLabels.includes(clean(read(node)))));
  const firstButton = () => pageButton(1);
  function clickPage(node) {
    if (stopped || !authorized() || !enabled(node) || !pagers()[0]?.contains(node)) return;
    if (!/^\d+$/.test(clean(read(node))) && !rules.pagination.nextLabels.includes(clean(read(node))) &&
      !/下一页|next/i.test((node.getAttribute("aria-label") || "")+" "+(node.title || "")+" "+node.className)) return;
    node.scrollIntoView({behavior:"instant",block:"nearest"});
    for (const type of ["mousedown","mouseup","click"]) node.dispatchEvent(new MouseEvent(type,{bubbles:true,cancelable:true,view:window}));
  }
  function domActivePage() {
    const selected = pagers()[0]?.querySelectorAll(rules.pagination.activeSelector);
    return [...(selected || [])].filter(isVisible).map(node => clean(read(node))).find(text => /^\d+$/.test(text)) || "";
  }
  const activePage = () => domActivePage() || engine.extractUrlPage(location.href);
  const keysOf = rows => new Set(rows.map(row => row.key));
  const differentKeys = (rows, before) => rows.length !== before.size || rows.some(row => !before.has(row.key));
  async function returnToFirst(rows, advanced = false, readRows = scanPlans) {
    if (!advanced && activePage() === "1") return rows;
    const first = await waitFor(firstButton);
    if (!first || !isRunning() || pageBlocked(readPageState())) return null;
    const before = keysOf(rows);
    clickPage(first);
    await delay(600);
    return waitFor(() => {
      const page = activePage();
      const fresh = readRows();
      return (!page || page === "1") && fresh?.length > 0 && differentKeys(fresh,before) ? fresh : null;
    });
  }
  const overallDrifted = () => engine.extractOverallSubTab(location.href) === rules.pages.overallManagedTab ||
    has(activeText(),rules.pages.overallManagedLabels);
  function selfServeTab() {
    const tabs = rules.pages.tabSelector+","+overallControls;
    const groups = "[role=tablist],[role=group],nav,.oc-tabs-nav,.arco-tabs-header-nav,.semi-tabs-bar,.ant-tabs-nav,.ovui-radio-group,.aurora-qc-radio-group,.aurora-qc-tabs-nav,.ant-radio-group";
    const options = [...document.querySelectorAll(tabs)].filter(node => enabled(node) && !node.closest(rules.table.viewSelector));
    return options.find(node => {
      if (!rules.pages.overallSelfServeLabels.includes(clean(read(node))) || !/^商品(?:自选|自投|推广|推)$/.test(clean(read(node)))) return false;
      const group = node.closest(groups) || node.parentElement;
      return options.some(other => rules.pages.overallManagedLabels.includes(clean(read(other))) &&
        (other.closest(groups) || other.parentElement) === group);
    });
  }
  async function restoreOverallView() {
    if (!authorized()) return false;
    const before = keysOf(scanPlans());
    const restored = () => {
      if (overallDrifted()) return false;
      const rows = scanPlans();
      return rows.length > 0 && differentKeys(rows,before);
    };
    const button = selfServeTab();
    if (button) {
      button.click();
      await delay(600);
      if (await waitFor(restored,8000)) return true;
    }
    if (!isRunning() || !authorized()) return false;
    const target = engine.restoreOverallSubTabUrl(location.href,rules.pages.overallSelfServeTab);
    if (target.changed) location.hash = new URL(target.url).hash;
    await delay(600);
    return waitFor(restored,8000);
  }
  const pageBlocked = state => {
    const date = engine.dateInUrl(location.href) || state.displayedDay;
    return state.anomaly || (date && date !== engine.localDay());
  };
  const uniqueControl = controls => controls.length === 1 ? controls[0] : null;
  const selectedControl = node => node && (node.matches('[aria-selected=true],[aria-checked=true],[aria-pressed=true],[data-active=true],.active') ||
    [...node.classList].some(name=>/(?:-active|-checked)$/.test(name)) ||
    Boolean(node.querySelector('input[type=radio]:checked')));
  const businessControl = /开启计划|关闭计划|计划开关|暂停|删除|新建|出价|预算|自定义列|列模板/;
  const safeViewControl = node => enabled(node) && typeof node.click === "function" &&
    !node.closest('[role=switch],input[type=checkbox],a[href]') &&
    !businessControl.test(clean([read(node),node.getAttribute("aria-label"),node.title].join(" ")));

  function planViewTab() {
    const tabs = [...document.querySelectorAll('[role=tablist] [role=tab]')].filter(safeViewControl);
    return uniqueControl(tabs.filter(tab=> /^(计划视图|计划列表|推广计划)$/.test(clean(read(tab))) &&
      tabs.some(other=>other.closest('[role=tablist]') === tab.closest('[role=tablist]') &&
        /^(商品视图|商品列表|商品表现|素材视图)$/.test(clean(read(other))))));
  }
  const statusControls = 'select,[role=combobox],button[aria-haspopup=listbox]';
  const statusWidget = node => node.closest('.arco-select,.ant-select,.semi-select,[data-testid=plan-status-filter],[data-testid=delivery-status-filter]');
  function statusFilter() {
    const labelPattern = /^(?:(?:计划|投放|推广)?状态(?:筛选)?|筛选状态|全部状态)\s*[:：]?$/;
    return uniqueControl([...document.querySelectorAll(statusControls)].filter(node => {
      if (!enabled(node) || node.closest(rules.table.viewSelector+', [role=dialog], [role=switch],a[href]')) return false;
      const labelledBy = (node.getAttribute("aria-labelledby") || "").split(/\s+/).map(id=>read(document.getElementById(id)));
      const labels = [...(node.labels || [])].map(read);
      const group = node.closest('.arco-form-item,.ant-form-item,.semi-form-field,[role=group]');
      const groupLabels = group?.querySelectorAll(statusControls).length === 1
        ? [...group.querySelectorAll('label,.arco-form-item-label,.ant-form-item-label,.semi-form-field-label')].map(read) : [];
      return [node.getAttribute("aria-label"),...labelledBy,...labels,...groupLabels].some(label=>labelPattern.test(clean(label))) ||
        Boolean(statusWidget(node)?.matches('[data-testid=plan-status-filter],[data-testid=delivery-status-filter]'));
    }));
  }
  const isRunningFilter = label => clean(label) === "投放中";
  function statusSelected(node) {
    if (!node) return false;
    if (node.matches("select")) return isRunningFilter(read(node.selectedOptions[0]));
    const displayed = statusWidget(node)?.querySelector('.arco-select-view-value,.ant-select-selection-item,.semi-select-selection-text');
    return [node.value,node.getAttribute("aria-valuetext"),node.getAttribute("data-value"),read(displayed),read(node)].some(isRunningFilter);
  }
  function linkedRunningOption(control) {
    const ids = [control.getAttribute("aria-controls"),control.getAttribute("aria-owns")].filter(Boolean).join(" ").split(/\s+/);
    const menus = new Set(ids.map(id=>document.getElementById(id)).filter(node=>isVisible(node) && node.matches('[role=listbox]')));
    for (const menu of statusWidget(control)?.querySelectorAll('[role=listbox]') || []) if (isVisible(menu)) menus.add(menu);
    return uniqueControl([...menus].flatMap(menu=>[...menu.querySelectorAll('[role=option]')])
      .filter(option=>safeViewControl(option) && isRunningFilter(read(option))));
  }

  const sortLabel = value => engine.columnLabel(value).replace(/(?:[↑↓▲▼]|排序)+$/g,"");
  function visibleCostHeaders() {
    const headers = [...document.querySelectorAll(rules.table.viewSelector)].filter(isVisible).flatMap(headerCells);
    return [...new Set(headers)].filter(header=>isVisible(header) && header.matches('th,[role=columnheader]') &&
      columns.cost(sortLabel(read(header))));
  }
  function sortableCost(headers) {
    return engine.selectColumn(headers.filter(header=>
      header.hasAttribute("aria-sort") || header.matches('[class*="sortable" i],[data-sortable=true]') ||
      header.querySelector('[data-sort-direction],[class*="sorter" i],[aria-label*="排序"],[title*="排序"]')),
      columns.costRank,header=>sortLabel(read(header)));
  }
  function descendingCostInHash() {
    const fragment = location.hash.slice(1);
    const params = new URLSearchParams(fragment.slice(fragment.indexOf("?")+1));
    const field = params.get("sortField") || "";
    const identifier = field.toLowerCase().replaceAll("_","");
    return /^desc$/i.test(params.get("sortType") || "") && (columns.cost(sortLabel(field)) ||
      /^(?:(?:stat|total|overall|ad|advertising|comprehensive|comprehensivemarketing|marketing)?cost)(?:forroi\d*)?$/.test(identifier));
  }
  function descendingCost(header) {
    const direction = value => /^(desc|descending|降序)$/i.test(value || "");
    const descendingClass = node => [...node.classList].some(name=>/(?:^|-)sort-desc(?:end|ending)?$/.test(name));
    return direction(header.getAttribute("aria-sort")) || direction(header.getAttribute("data-sort-direction")) ||
      descendingClass(header) || [...header.querySelectorAll('[data-sort-direction],[class*="sort" i],[class*="desc" i]')]
        .filter(isVisible).some(node=>{
          const down = direction(node.getAttribute("data-sort-direction")) ||
            [...node.classList].some(name=>/(?:^|[-_])(?:down|desc(?:end|ending)?)(?:[-_]|$)/i.test(name)) ||
            Boolean(node.querySelector('[class*="arrow-down" i],[class*="caret-down" i]'));
          const active = selectedControl(node) ||
            node.matches("[data-state=active],[data-state=on],[data-state=selected],[data-state=checked],[data-selected=true],[data-checked=true],[data-on=true]") ||
            [...node.classList].some(name=>/(?:^|[-_])(?:active|on|selected|checked)$/i.test(name));
          return direction(node.getAttribute("aria-sort")) || down && active;
        });
  }
  function costSortButton(header) {
    if (!header) return null;
    const buttonLabel = node => clean(node.getAttribute("data-sort-direction") || node.getAttribute("aria-label") || node.title || read(node));
    const buttons = [...header.querySelectorAll('button,[role=button],[data-sort-direction]')].filter(node=>{
      if (!safeViewControl(node)) return false;
      const label = buttonLabel(node);
      return /^(?:desc|descending|降序|降序排列|排序)$/i.test(label) ||
        engine.columnLabel(label).endsWith("排序") && columns.cost(sortLabel(label));
    });
    const descending = buttons.filter(node=>/^(?:desc|descending|降序|降序排列)$/i.test(buttonLabel(node)));
    if (descending.length) return uniqueControl(descending);
    const knownSorter = uniqueControl([...header.querySelectorAll('.arco-table-sorter,.ant-table-column-sorters,.semi-table-sorter,.aurora-qc-table-column-sorters')].filter(safeViewControl));
    return uniqueControl(buttons) || knownSorter ||
      (!header.querySelector('button,[role=button],a,input,select') && safeViewControl(header) ? header : null);
  }

  async function settleTable(confirmed,blocked,timeout = 7500) {
    let last, since = 0;
    return waitFor(() => {
      if (blocked() || !confirmed() || !inspectColumns()) { last = undefined; return false; }
      const stamp = [...document.querySelectorAll(rules.table.viewSelector)].filter(isVisible).map(table=>
        [...table.querySelectorAll(rules.table.bodyRowSelector)].slice(0,4).map(row=>read(row)).join("\n")).join("\n");
      if (stamp !== last) { last = stamp; since = Date.now(); }
      return Date.now()-since >= 750;
    },timeout,250);
  }
  async function prepareOverallFilters(blocked) {
    const filter = statusFilter();
    if (filter && !statusSelected(filter)) {
      if (blocked()) return false;
      if (filter.matches("select")) {
        const option = uniqueControl([...filter.options].filter(item=>!item.disabled && isRunningFilter(read(item))));
        if (!option) return false;
        filter.selectedIndex = option.index;
        filter.dispatchEvent(new Event("change",{bubbles:true}));
      } else {
        if (filter.getAttribute("aria-expanded") !== "true") filter.click();
        const option = await waitFor(()=>!blocked() && linkedRunningOption(statusFilter() || filter),5000,250);
        if (!option || blocked() || !safeViewControl(option)) return false;
        option.click();
      }
      if (!await settleTable(()=>statusSelected(statusFilter()),blocked)) return false;
    }
    for (let step=0;step<3;step++) {
      const headers = visibleCostHeaders();
      if (descendingCostInHash() || headers.some(descendingCost) || !headers.length) return true;
      const header = sortableCost(headers);
      if (!header) return false;
      const button = costSortButton(header);
      if (!button || blocked() || !safeViewControl(button)) return false;
      const sortState = node => node && JSON.stringify([node.getAttribute("aria-sort"),node.getAttribute("data-sort-direction"),node.className,
        [...node.querySelectorAll('[class*="sort" i],[data-sort-direction]')].map(icon=>[icon.className,icon.getAttribute("aria-pressed"),icon.getAttribute("data-active")])]);
      const before = sortState(header);
      button.click();
      if (!await settleTable(()=>{
        const headers = visibleCostHeaders();
        const current = sortableCost(headers);
        return descendingCostInHash() || headers.some(descendingCost) || current && sortState(current) !== before;
      },blocked)) return false;
    }
    return descendingCostInHash() || visibleCostHeaders().some(descendingCost);
  }
  async function setPageSize() {
    if (!authorized()) return false;
    const {rootSelector:pager,pageSize:desired} = rules.pagination;
    const pageSize = text => Number(clean(text).match(/^(\d+)(?:\s*条\s*\/\s*页)?$/)?.[1]);
    const select = [...document.querySelectorAll("select")].find(node => enabled(node) && node.closest(pager) &&
      [...node.options].some(option => pageSize(option.text) === desired));
    if (select) {
      if (!(pageSize(select.selectedOptions[0]?.text) > desired)) return false;
      const option = [...select.options].find(item => pageSize(item.text) === desired);
      select.value = option.value; select.dispatchEvent(new Event("change",{bubbles:true}));
      await delay(800); return !stopped;
    }
    const trigger = [...document.querySelectorAll('[role=combobox],button')].find(node => enabled(node) && node.closest(pager) && /^\d+\s*条\s*\/\s*页$/.test(clean(read(node))));
    if (!trigger || !(pageSize(read(trigger)) > desired)) return false;
    trigger.click();
    const option = await waitFor(() => [...document.querySelectorAll('[role=option],.arco-select-option,.ovui-select-option,.semi-select-option')].find(node => enabled(node) && pageSize(read(node)) === desired));
    if (!option || stopped || !authorized()) return false;
    option.click();
    await delay(800);
    return !stopped;
  }
  async function prepareOverallForScan(blocked,trace) {
    if (await prepareOverallFilters(blocked)) return "ready";
    if (blocked()) return "blocked";
    if (tableLoading()) return "loading";
    trace("prepare_degraded");
    return "degraded";
  }

  async function scanMaterials(rows,config,tourToken) {
    const deadline=Date.now()+24000,scans=[], diag={scope:"visible-material-drawers",unverified:0};
    const alive=()=>!stopped&&authorized()&&Date.now()<deadline&&!readPageState().risk;
    const delayLocal=ms=>new Promise(r=>setTimeout(r,Math.min(ms,Math.max(0,deadline-Date.now()))));
    const candidates=rows.filter(p=>/^\d+$/.test(String(p.planId))&&p.name&&p.cost>=Math.min(config.materialScanMinPlanCost||Infinity,config.materialAutoBurnThreshold||Infinity,config.materialGeneralBurnThreshold||Infinity)).sort((a,b)=>b.cost-a.cost).slice(0,config.materialMaxPlansPerRound||1);
    let drawer=null;
    try{
      for(const p of candidates){
        if(!alive())break;
        if(!/\/uni-prom/.test(location.pathname))break;
        if([...document.querySelectorAll('[role=dialog],[class*=drawer-content]')].some(isVisible))break;
        const row=[...document.querySelectorAll('tr,[role=row]')].filter(isVisible).find(n=>new RegExp('(^|\\D)'+p.planId+'(?!\\d)').test(read(n)));
        const opener=row&&[...row.querySelectorAll('[class*=adinfo-name],[class*=ad-name],a')].filter(isVisible).find(n=>clean(read(n))===p.name);
        if(!opener){diag.unverified++;continue;}
        opener.click();
        for(let i=0;i<10&&alive();i++){drawer=[...document.querySelectorAll('[role=dialog],[class*=drawer-content]')].filter(isVisible)[0];if(drawer)break;await delayLocal(150);}
        if(!drawer||!read(drawer).includes(String(p.planId))){diag.unverified++;if(drawer)closeMaterialDrawer(drawer);drawer=null;continue;}
        for(const title of ['素材','图片']){
          const tab=[...drawer.querySelectorAll('[role=tab],[class*=tabs-tab]')].filter(isVisible).find(n=>clean(read(n))===title);
          if(tab){tab.click();await delayLocal(250);}
        }
        let table;
        for(let i=0;i<10&&alive();i++){table=[...drawer.querySelectorAll('table')].find(t=>/素材来源/.test(read(t))&&/整体消耗/.test(read(t)));if(table)break;await delayLocal(200);}
        if(table){
          const headers=[...table.querySelectorAll('thead th')].map(n=>clean(read(n)));
          const materials=[...table.querySelectorAll('tbody tr')].filter(isVisible).map(tr=>{
            const cells=[...tr.querySelectorAll('td')],val=re=>read(cells[headers.findIndex(h=>re.test(h))]);
            const imgCell=clean(val(/图片/));if(!imgCell||/^共\s*\d+/.test(imgCell))return null;
            const isMain=[...tr.querySelectorAll('[class*=tag],[class*=badge]')].some(n=>/主图标签|\[主图\]|^主图$/.test(clean(read(n))));
            const materialId=imgCell.match(/(?:素材ID|ID)[:：]?\s*(\d+)/i)?.[1]||'';
            const materialName=imgCell.replace(/^(?:主图|主图标签)\s*/,'').replace(/\s*(?:素材ID|ID)[:：]?\s*\d+.*$/i,'').trim()||imgCell;
            const removeControl=[...tr.querySelectorAll('button,a,[role=button]')].find(n=>clean(read(n))==='移除');
            return {materialId,materialName,materialSource:clean(val(/素材来源/)),cost:engine.parseMetric(clean(val(/整体消耗/))),orders:engine.parseMetric(clean(val(/整体成交订单数/))),roi:engine.parseMetric(clean(val(/ROI/i))),isMain,removable:!isMain&&Boolean(removeControl&&!removeControl.disabled&&removeControl.getAttribute('aria-disabled')!=='true'&&!/disabled/.test(removeControl.className))};
          }).filter(Boolean);
          if(materials.length)scans.push({planKey:p.key,planId:p.planId,planName:p.name,sourceChannel:p.sourceChannel,sourceLabel:p.sourceLabel,materials});
          else diag.unverified++;
        }else diag.unverified++;
        closeMaterialDrawer(drawer);drawer=null;
      }
      diag.timedOut=Date.now()>=deadline;
    }catch(e){diag.error=String(e.message).slice(0,100);}
    finally{if(drawer)closeMaterialDrawer(drawer);await chrome.runtime.sendMessage({type:'GUARD_MATERIAL_SCAN',tourToken,materialScans:scans,materialDiag:diag}).catch(()=>{});}
  }
  function closeMaterialDrawer(drawer) {
    const close=[...drawer.querySelectorAll('button,[role=button]')].find(n=>isVisible(n) && /^(关闭|Close)$/i.test(n.getAttribute('aria-label') || n.getAttribute('title') || clean(read(n))));
    if(close) close.click(); else drawer.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',code:'Escape',bubbles:true}));
  }
  async function runRound(config, lockedSubTab, tourToken, tourChannel) {
    const max = tourToken ? tourRules.tourPageLimit(config) : config.autoPagingEnabled ? Math.floor(config.maxPages) : 1;
    const blocked = () => { if (!authorized()) return true; const view = readPageState(); return view.risk || pageBlocked(view); };
    let scanStage = "header";
    const sentTrace = new Set();
    const trace = (code,observed = "",count) => {
      if (!tourToken || stopped) return;
      const key = [scanStage,code,observed,count].join(":");
      if (sentTrace.has(key)) return;
      sentTrace.add(key);
      chrome.runtime.sendMessage({type:"GUARD_SCAN_TRACE",tourToken,event:{code,stage:scanStage,observed,count}}).catch(()=>{});
    };
    let headerStamp = "", stableSince = 0, checkedColumns = false, headersAt = 0;
    let wokeVirtualTable = false, healRequested = Boolean(config.healUsed), healRequest;
    const checkColumns = () => {
      if (blocked()) { headerStamp=""; return false; }
      const loading = tableLoading();
      const report = inspectColumns(tourChannel === "chengfang");
      if (!report) {
        if (tourToken) {
          if (loading) trace("loading");
          else trace([...document.querySelectorAll(rules.table.viewSelector)].some(isVisible) ? "no_header" : "no_table");
        }
        headerStamp=""; return false;
      }
      if (!report.missing.length) { headersAt ||= Date.now(); trace("header_ready"); headerStamp=""; if (loading) { trace("loading"); return false; } checkedColumns = true; return true; }
      if (loading) { trace("loading"); return false; }
      const stamp = JSON.stringify(report.headers);
      if (stamp !== headerStamp) { headerStamp=stamp; stableSince=Date.now(); }
      else if (Date.now()-stableSince>=600) {
        trace("missing_columns");
        throw Object.assign(new Error("表头缺列"),{code:"MISSING_COLUMNS",missing:report.missing});
      }
      return false;
    };
    const scanChecked = observation => checkColumns() ? scanPlans(observation) : null;
    let deferredFilters = false;
    let paging = false, pagesScanned = tourToken ? 0 : 1, pagingNote = "等待数据中", retry = false, anomaly = "", timedOut = false, scanEngine = "dom_fallback";
    const progress = async (stage = scanStage,activeScanned = 0) => {
      scanStage = stage;
      return (await chrome.runtime.sendMessage({type:"GUARD_PAGING_STATE",paging:true,tourToken,scanStage,pagesScanned,activeScanned}))?.locked;
    };
    try {
      if (max > 1 && !tourToken) {
        if (!await progress() || stopped) return;
        paging = true;
      }
      const prepareOverall = Boolean(tourToken && tourChannel === "chengfang" && /^\/overall-prom(?:\/|$)/.test(location.pathname));
      if (tourToken && !await progress("header")) return;
      if (prepareOverall && !blocked()) {
        timedOut = !await waitFor(()=>blocked() || planViewTab() || statusFilter() || inspectColumns(true),tourRules.tourFirstScreenWait,250);
        if (!timedOut && !blocked() && !await progress("prepare")) return;
        const planTab = planViewTab();
        if (!timedOut && !blocked() && planTab && !selectedControl(planTab)) {
          planTab.click();
          timedOut = !await settleTable(()=>selectedControl(planViewTab()),blocked);
        }
      }
      const checkOverall = (prepareOverall || lockedSubTab === rules.pages.overallSelfServeTab) &&
        location.pathname.split("/").some(segment=>rules.pages.overallPathSegments.includes(segment));
      const driftAtStart = !timedOut && checkOverall && !blocked() && overallDrifted();
      if (driftAtStart) {
        if (!await restoreOverallView()) anomaly = engine.driftAnomaly;
        if (stopped) return;
      }
      if (prepareOverall && !timedOut && !anomaly && !blocked()) {
        if (!await progress("header")) return;
        timedOut = !await waitFor(()=>blocked() || inspectColumns(true),tourRules.tourFirstScreenWait,250);
        if (!timedOut && !blocked()) {
          if (!await progress("prepare")) return;
          if (tableLoading()) deferredFilters = true;
          else {
            const result = await prepareOverallForScan(blocked,trace);
            deferredFilters = result === "loading";
            timedOut = result === "blocked";
          }
        }
      }
      if (timedOut) pagingNote = scanStage === "prepare" ? "乘方视图尚未就绪" : "表头加载超时";
      if (tourToken && !timedOut && !await progress("header")) return;
      let changedView = false, emptyPage = false, zeroEvidence = "", zeroSince = 0;
      const clearZero = () => { zeroEvidence = ""; };

      const inspectNoRows = (observation,explicitEmpty) => {
        const loading = tableLoading();
        if (explicitEmpty) trace("empty_data");
        else if (loading) trace("loading");
        else if (observation?.total && !observation.unparsedRunning && observation.total !== observation.inactive) {
          trace("unknown_running","",observation.total);
        }
        if (!tourToken || tourChannel !== "chengfang" || !headersAt || explicitEmpty) return;
        const elapsed = Date.now()-headersAt;
        if (!wokeVirtualTable && elapsed >= 9000) {
          wokeVirtualTable = true;
          const view = [...document.querySelectorAll(rules.table.viewSelector)].find(node=>
            isVisible(node) && headerCells(node).some(cell=>columns.plan(engine.columnLabel(read(cell)))));
          if (view) {
            const scrollPort = [...view.querySelectorAll("*")].find(node=>isVisible(node) &&
              node.scrollHeight > node.clientHeight && /auto|scroll/.test(getComputedStyle(node).overflowY)) ||
              (() => {
                for (let node=view.parentElement; node; node=node.parentElement) {
                  if (node.scrollHeight > node.clientHeight && /auto|scroll/.test(getComputedStyle(node).overflowY)) return node;
                }
              })() || view;
            const oldTop = scrollPort.scrollTop;
            scrollPort.scrollTop += oldTop > 0 ? -2 : 2;
            scrollPort.scrollTop = oldTop;
            scrollPort.dispatchEvent(new Event("scroll"));
          }
          const oldY = window.scrollY;
          window.scrollBy(0,oldY > 0 ? -2 : 2);
          window.scrollTo(window.scrollX,oldY);
          window.dispatchEvent(new Event("scroll"));
          window.dispatchEvent(new Event("resize"));
          trace("virtual_wake");
        }
        if (!healRequested && elapsed >= 22500 && !blocked()) {
          healRequested = true;
          return chrome.runtime.sendMessage({type:"GUARD_SCAN_HEAL",tourToken});
        }
      };
      const readReadyRows = () => {
        if (blocked()) { clearZero(); trace("blocked"); return []; }
        if (!changedView && ["quanyu_cost","quanyu_volume"].includes(tourChannel) &&
            sourceOf(activeText()).channel !== tourChannel) {
          const observed = sourceOf(activeText()).channel;
          const label = tourChannel === "quanyu_cost" ? /^控成本(?:投放)?$/ : /^放量(?:投放)?$/;
          const control = [...document.querySelectorAll('[role=tab],[role=tablist] button,[role=radiogroup] [role=radio],.ovui-radio-group .ovui-radio-item')]
            .find(node=>enabled(node) && !node.closest(rules.table.viewSelector) && label.test(clean(read(node))));
          if (control) { trace("view_switch",observed); changedView = true; control.click(); return null; }
          trace("view_missing",observed);
        }
        if (deferredFilters && !tableLoading()) return [];
        const observation = tourChannel === "chengfang" ? {total:0,inactive:0,unparsedRunning:0} : undefined;
        const rows = scanChecked(observation);
        if (!rows) {
          clearZero();
          healRequest = inspectNoRows(observation,false);
          return healRequest ? [] : null;
        }
        if (tourToken && rows.length && tourChannel && rows[0].sourceChannel !== tourChannel) {
          trace("row_channel_mismatch",rows[0].sourceChannel);
          return null;
        }
        if (rows.length) {
          clearZero();
          trace("rows_ready",rows[0].sourceChannel);
          return rows;
        }
        trace(observation?.unparsedRunning ? "unparsed_running" : "no_rows");
        if (tourChannel !== "chengfang") return null;
        const explicitEmpty = !observation.unparsedRunning && planTableShowsEmpty();
        const allInactive = observation.total > 0 && observation.total === observation.inactive;
        healRequest = inspectNoRows(observation,explicitEmpty);
        if (healRequest) return [];
        const page = Number(activePage()) || 1;
        if ((!explicitEmpty && !allInactive) || page !== 1 || nextButton(page)) {
          if (allInactive && nextButton(page)) trace("inactive_more_pages");
          clearZero();
          return null;
        }
        const evidence = explicitEmpty ? "empty" : "inactive:"+observation.total;
        if (evidence !== zeroEvidence) { zeroEvidence = evidence; zeroSince = Date.now(); }
        if (Date.now()-zeroSince < 3000) return null;
        emptyPage = true;
        trace("zero_confirmed");
        return rows;
      };
      let rows=anomaly||timedOut?[]:await waitFor(readReadyRows,tourToken?tourRules.tourFirstScreenWait:25000);
      if (healRequest) {
        const result = await healRequest;
        healRequest = null;
        if (!result?.locked) { stop(); return; }
        rows = await waitFor(readReadyRows,10000);
      }
      if (deferredFilters && rows && !tableLoading() && !blocked()) {
        deferredFilters = false;
        if (!await progress("prepare")) return;
        const result = await prepareOverallForScan(blocked,trace);
        timedOut = result === "blocked" || result === "loading";
        if (!timedOut && !await progress("header")) return;
        if (!timedOut) rows = await waitFor(readReadyRows,tourRules.tourFirstScreenWait);
        if (healRequest) {
          if (!(await healRequest)?.locked) { stop(); return; }
          healRequest = null;
          rows = await waitFor(readReadyRows,10000);
        }
      }
      timedOut ||= Boolean(tourToken && !rows);
      rows ||= [];
      if (!timedOut && !driftAtStart && checkOverall && !blocked() && overallDrifted() && isRunning()) {
        if (await restoreOverallView()) rows = await waitFor(readReadyRows,8000) || [];
        else { anomaly = engine.driftAnomaly; rows = []; }
      }
      if (max > 1 && !anomaly && !blocked() && rows.length) {
        if (tourToken && !await progress("paging")) return;
        const resized = await setPageSize();
        if (resized) rows = await waitFor(() => { const values = scanChecked(); return values?.length ? values : null; },8000) || rows;
        const selected = activePage();
        if (/^\d+$/.test(selected) && selected !== "1" && (domActivePage() || nextButton(1))) {
          const firstRows = await returnToFirst(rows,false,scanChecked);
          if (!firstRows) {
            if (!tourToken) {
              if (isRunning()) timer = setTimeout(startRound,15000);
              return;
            }
            timedOut = true;
            rows = [];
          } else rows = firstRows;
        }
      }
      if (tourToken && (rows.length || emptyPage)) pagesScanned = 1;
      const round = new Map();
      while (!stopped) {
        for (const row of rows) round.set(row.key,row);
        const descending = rows.every((row,index) => !index || rows[index-1].cost >= row.cost);
        if (anomaly || blocked()) { pagingNote = "页面异常或非今日"; break; }
        if (!rows.length) break;
        if (max === 1 && (!tourToken || !config.autoPagingEnabled)) { pagingNote = "仅单页"; break; }
        if (!rows.some(row => row.cost > 0) || (descending && rows.at(-1).cost <= 0)) { pagingNote = "遇¥0止步"; break; }
        if (pagesScanned >= max) { pagingNote = tourToken ? "达上限止步" : "达上限"; break; }
        if (!nextButton(pagesScanned)) { pagingNote = pagers().length ? "已到末页" : "未找到分页器"; break; }
        if (tourToken && !await progress("paging",round.size)) return;
        status.textContent = "🟢 空烧哨兵挂机中 · 第 " + pagesScanned + "/" + max + " 页扫描中…";
        const before = keysOf(rows);
        await delay(tourToken ? tourRules.tourPageDelay() : config.pageTurnDelaySec * 1000);
        if (stopped || blocked()) { pagingNote = "页面异常或非今日"; break; }
        const keepScanned = tourToken && tourChannel === "chengfang" && pagesScanned >= 1 && round.size > 0;
        const slowPageNote = "第" + (pagesScanned + 1) + "页加载慢，已保留前" + pagesScanned + "页";
        if (!checkColumns()) {
          const ready = await waitFor(()=>blocked() || checkColumns(),keepScanned ? 15000 : tourToken ? 42000 : 12000);
          if (blocked() || stopped) break;
          if (!ready) {
            timedOut = Boolean(tourToken && !keepScanned);
            pagingNote = keepScanned ? slowPageNote : "表头加载超时";
            break;
          }
        }
        const next = nextButton(pagesScanned);
        if (!next) { pagingNote = "已到末页"; break; }
        if (tourToken && !await progress("paging",round.size)) return;
        clickPage(next);
        const clickedAt = Date.now();
        await delay(600);
        let emptySince = 0, emptyEvidence = "";
        const noRunning = Symbol();
        const changed = await waitFor(() => {
          if (tourToken && blocked()) return [];
          const observation = keepScanned ? {total:0,inactive:0,unparsedRunning:0} : undefined;
          const fresh = scanChecked(observation);
          let evidence = "";
          if (keepScanned && fresh?.length === 0 && Number(activePage()) > pagesScanned) {
            const explicitEmpty = !observation.unparsedRunning && planTableShowsEmpty();
            if (explicitEmpty) evidence = "empty";
            else if (observation.total > 0 && observation.total === observation.inactive) evidence = "inactive:"+observation.total;
          }
          if (evidence !== emptyEvidence) { emptyEvidence = evidence; emptySince = Date.now(); }
          if (evidence && Date.now()-emptySince >= 1500) return noRunning;
          if (!fresh?.length || !differentKeys(fresh,before)) return null;
          const newCount = fresh.filter(row => !before.has(row.key)).length;
          const threshold = Math.min(3,Math.ceil(fresh.length * 0.3));
          if (newCount >= threshold || (fresh.length !== before.size && newCount > 0) || Date.now()-clickedAt > 3000) return fresh;
          return null;
        },keepScanned ? 22000 : tourToken ? 42000 : 12000,keepScanned ? 250 : 2000);
        if (changed === noRunning) {
          pagingNote = "后续页无在投止步";
          break;
        }
        if (!changed?.length) {
          timedOut = Boolean(tourToken && !changed && !keepScanned);
          pagingNote = changed ? "页面异常或非今日" : keepScanned ? slowPageNote : "翻页超时";
          break;
        }
        rows = changed; pagesScanned++;
      }
      if (emptyPage && !round.size) pagingNote = "已确认首屏无在投计划";
      if (!tourToken && pagesScanned > 1 && !stopped && !pageBlocked(readPageState())) {
        await delay(3000);
        if (!stopped && !blocked()) await returnToFirst(rows,true,scanChecked);
      }
      if (stopped || !authorized()) { stop(); return; }
      retry = !anomaly && !round.size && !pageBlocked(readPageState());
      if (round.size) retries = 0;
      const labels = [...new Set([...round.values()].map(row => row.sourceLabel))];
      const sourceLabel = labels.length === 1 ? labels[0] : sourceOf(activeText()).label;
      const result = await chrome.runtime.sendMessage({type:"GUARD_SCAN",rows:[...round.values()],materialPending:config.materialAlertEnabled && !anomaly && !timedOut,pagesScanned,pagingNote,sourceLabel,tourToken,timedOut,scanStage,checkedColumns,scanEngine,
        sourceChannel:sourceOf(activeText()).channel,...readPageState(),...(anomaly ? {anomaly} : {})});
      if (result?.materialPending) await scanMaterials([...round.values()],config,tourToken);
      if (result?.locked === false) { stop(); return; }
      const info = result?.summary;
      if (info) status.textContent = "🟢 空烧哨兵挂机中 · " + info.active + "在投 · 空烧" + info.long + " · 急烧" + info.short +
        " · " + pagesScanned + "页" + (info.outOfDate ? " · 非今日" : "");
    } catch (error) {
      if (isContextInvalidated(error)) stop();
      else if (error.code === "MISSING_COLUMNS" && isRunning()) {
        status.textContent = engine.columnNotice(error.missing);
        await chrome.runtime.sendMessage({type:"GUARD_SCAN",code:error.code,missing:error.missing,tourToken,pagesScanned,
          sourceChannel:sourceOf(activeText()).channel});
      } else { trace("script_error"); throw error; }
    } finally {
      if (paging && !tourToken && isRunning()) {
        try { await chrome.runtime.sendMessage({type:"GUARD_PAGING_STATE",paging:false}); }
        catch (error) { if (isContextInvalidated(error)) stop(); }
      }
    }
    if (retry && retries < 3 && !stopped) { retries++; timer = setTimeout(startRound,12000); }
    else if (!retry && max === 1 && !stopped) timer = setTimeout(startRound,15000);
  }
  async function startRound() {
    if (!isRunning()) return;
    try {
      const result = await chrome.runtime.sendMessage({type:"GUARD_WATCH_STATUS"});
      const nextRules = monitorRules.defaultRules;
      if (!result?.locked || stopped || !monitorRules.validRules(nextRules,document)) { stop(); return; }
      rules = nextRules;
      columns = engine.cloudColumns(rules.columns);
      if (!authorized()) { stop(); return; }
      if (!badge.isConnected) {
        status.textContent = "🟢 空烧哨兵挂机中";
        perfStyle ||= document.createElement("style");
        perfStyle.id = "qc-guard-perf-style";
        perfStyle.textContent = "*,*::before,*::after{animation-duration:.001ms!important;transition-duration:.001ms!important;scroll-behavior:auto!important}";
        document.documentElement.append(badge,perfStyle);
      }
      await runRound({...result.config,healUsed:result.healUsed},result.lockedSubTab,result.tourToken,result.tourChannel);
    } catch (error) {
      if (isContextInvalidated(error)) stop();
      else if (!stopped) timer = setTimeout(startRound,15000);
    }
  }
  startRound();
})();
