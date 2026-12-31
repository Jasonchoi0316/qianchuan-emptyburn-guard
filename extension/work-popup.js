function renderWorkPopup(cards, expectedUrl, replace = false, uiState = null) {
  if (expectedUrl && location.href !== expectedUrl) return false;
  const id = "qc-guard-work-popup";
  const existing = document.getElementById(id);
  if (existing?._qcPopup?.silentClear) {
    if (!cards.length) existing._qcPopup.silentClear();
    else if (replace) existing._qcPopup.sync(cards,uiState);
    else existing._qcPopup.enqueue(cards);
    return Boolean(cards.length);
  }
  if (existing) {
    existing.remove();
  }
  if (!cards.length) return false;
  const element = (tag, text) => {
    const node = document.createElement(tag);
    node.textContent = text || "";
    return node;
  };
  const button = (text, action) => {
    const node = element("button", text);
    node.type = "button";
    node.onclick = action;
    return node;
  };
  const host = element("div");
  host.id = id;
  const root = host.attachShadow({mode:"open"});
  const style = element("style", [
    ":host{all:initial;position:fixed;top:68px;right:18px;left:auto;bottom:auto;z-index:2147483000;width:360px;max-width:calc(100vw - 36px);font:14px system-ui;color:#0f172a}",
    "header,article{background:#ffffff;border:1px solid #e5e8ef;border-radius:12px;padding:10px;margin-top:6px;box-shadow:0 4px 18px #233c661a;overflow-wrap:anywhere}",
    "header{border-top:3px solid #165dff;display:flex;align-items:center;justify-content:space-between;gap:6px;cursor:move;user-select:none;touch-action:none}header>div{display:flex;flex-shrink:0}article{border-left:4px solid #fe2c55}p{margin:6px 0;color:#475569;white-space:pre-wrap}",
    ":host([data-collapsed]){width:max-content}:host([data-collapsed]) header{padding:4px 8px}section{max-height:max(60px,calc(100vh - 135px));overflow-y:auto}section[hidden]{display:none}",
    "button{border:0;border-radius:6px;padding:5px 7px;margin:2px;background:#e8f3ff;color:#165dff;cursor:pointer}button:hover{background:#165dff;color:#fff}header button:last-child:not(:hover){background:#f4f6fa;color:#475569}",
    ".pause-feedback{padding:5px 7px;border-radius:5px;background:#fff2e5;color:#a64d00;font-weight:600}",
  ].join(""));
  const header = element("header"), count = element("span"), stack = element("section");
  const lifecycle = new AbortController();
  let ui = {x:null,y:null,collapsed:false,...uiState};
  let drag;
  const toggle = button("收起", () => {
    ui.collapsed = !ui.collapsed;
    render();
    send("GUARD_WORK_UI",{collapsed:ui.collapsed}).catch(() => {});
  });
  const headerActions = element("div");
  headerActions.append(toggle, button("全部关闭", () => {
    silentClear();
    send("GUARD_WORK_DISMISS", {all:true}).catch(() => {});
  }));
  header.append(count,headerActions);
  root.append(style,header,stack);
  const visible = new Map();
  let queue = [];
  const copy = async planId => {
    if (!planId) return false;
    try { await navigator.clipboard.writeText(planId); return true; }
    catch { return false; }
  };
  const send = async (type, fields) => {
    const result = await chrome.runtime.sendMessage({type,...fields});
    if (!result?.ok) throw new Error(result?.error || "操作未完成");
    return result;
  };
  function position() {
    if (Number.isFinite(ui.x) && Number.isFinite(ui.y)) {
      const clamp = (value,limit) => Math.max(8,Math.min(value,limit));
      const x = clamp(ui.x,innerWidth-host.offsetWidth-8);
      const y = clamp(ui.y,innerHeight-host.offsetHeight-8);
      host.style.left = x + "px";
      host.style.top = y + "px";
      host.style.right = "auto";
      return {x,y};
    }
    host.style.removeProperty("left");
    host.style.removeProperty("top");
    host.style.removeProperty("right");
  }
  function startDrag(event) {
    if (event.button !== 0 || event.target.closest("button") || drag) return;
    event.preventDefault();
    const {left,top} = host.getBoundingClientRect();
    const {clientX,clientY,pointerId} = event;
    drag = new AbortController();
    const options = {signal:drag.signal};
    let moved = false;
    window.addEventListener("pointermove", move => {
      if (move.pointerId !== pointerId) return;
      moved = true;
      ui.x = left + move.clientX - clientX;
      ui.y = top + move.clientY - clientY;
      Object.assign(ui,position());
    },options);
    function finish(up) {
      if (up.pointerId !== pointerId) return;
      drag.abort();
      drag = null;
      if (moved) send("GUARD_WORK_UI",{x:ui.x,y:ui.y}).catch(() => {});
    }
    window.addEventListener("pointerup",finish,options);
    window.addEventListener("pointercancel",finish,options);
  }
  header.addEventListener("pointerdown",startDrag,{signal:lifecycle.signal});
  window.addEventListener("resize",position,{signal:lifecycle.signal});
  function makeCard(entry) {
    const card = element("article");
    card.dataset.cardId = entry.cardId;
    const feedback = element("p");
    feedback.hidden = true;
    const report = value => { feedback.textContent = value; feedback.hidden = false; };
    const actions = element("div");
    let copyTimer;
    const close = () => remove(entry);
    const alert = entry.alert;
    if(String(alert.type).startsWith('material_')) actions.append(button('🧹 打开素材抽屉',async()=>{
      await copy(alert.materialId || alert.planId);
      try {await send('GUARD_WORK_OPEN_MATERIAL',{alert});report('已打开素材抽屉，仅供人工核对（不更改素材）');} catch(e){report(e.message);}
    }));
    if (alert.sourceChannel || alert.key) {
      actions.append(button("📍 定位该行", async () => {
        const {sourceChannel, sourceLabel, planId, name} = entry.alert;
        try {
          const result = await send("GUARD_WORK_LOCATE", {sourceChannel, sourceLabel, planId, name});
          if (result.foundRow) { report("已定位到该行 ✓"); return; }
          const copied = await copy(planId);
          report((result.foundWindow ? "已切到对应操作窗，该计划不在当前页" : "未找到对应渠道操作窗（未动挂机窗）") +
            (copied ? "，已复制计划ID，直接 Ctrl+V 搜索" : ""));
        } catch (error) { report(error.message); }
      }));
      if (alert.planId) actions.append(button("复制ID", async event => {
        const control = event.currentTarget;
        const {planId} = entry.alert;
        if (!await copy(planId)) { report("复制失败，计划 ID " + planId); return; }
        if (!card.isConnected) return;
        control.textContent = "已复制 ✓";
        clearTimeout(copyTimer);
        copyTimer = setTimeout(() => { control.textContent = "复制ID"; }, 1500);
      }));

      if (alert.key && Number.isInteger(alert.sourceTabId) && !alert.isTest) actions.append(button("静音2h", async () => {
        try { await send("GUARD_WORK_MUTE", {key:entry.alert.key,mode:"hours",targetTabId:entry.alert.sourceTabId}); close(); }
        catch (error) { report(error.message); }
      }));
    }
    actions.append(button("知道了", () => {
      close();
      send("GUARD_WORK_DISMISS", {cardId:entry.cardId}).catch(() => {});
    }));
    const title = element("strong"), summary = element("p");
    card.append(title, summary, feedback, actions);
    return {card,title,summary,dispose:() => { clearTimeout(copyTimer); card.remove(); }};
  }
  function silentClear() {
    drag?.abort();
    drag = null;
    lifecycle.abort();
    for (const view of visible.values()) view.dispose();
    visible.clear();
    queue.length = 0;
    delete host._qcPopup;
    host.remove();
  }
  function remove(entry) {
    const index = queue.indexOf(entry);
    if (index < 0) return;
    queue.splice(index,1);
    render();
  }
  function render() {
    if (!queue.length) { silentClear(); return; }
    const top = queue.slice(0,3);
    const ids = new Set(top.map(entry => entry.cardId));
    for (const [cardId,view] of visible) {
      if (!ids.has(cardId)) { view.dispose(); visible.delete(cardId); }
    }
    host.toggleAttribute("data-collapsed",ui.collapsed);
    stack.hidden = ui.collapsed;
    toggle.textContent = ui.collapsed ? "展开" : "收起";
    toggle.setAttribute("aria-expanded",String(!ui.collapsed));
    count.textContent = (ui.collapsed ? "🔥 " : "千川空烧哨兵 · ") + "待处理 " + queue.length + " 条" +
      (!ui.collapsed && queue.length > 3 ? "（显示前 3 条）" : "");
    top.forEach((entry,index) => {
      const {cardId,alert} = entry;
      let view = visible.get(cardId);
      if (!view) { view = makeCard(entry); visible.set(cardId,view); }
      view.title.textContent = alert.title + (alert.sourceLabel ? " " + alert.sourceLabel : "");
      view.summary.textContent = alert.summary + (alert.planId ? "\n计划 ID " + alert.planId : "");
      if (stack.children[index] !== view.card) stack.insertBefore(view.card,stack.children[index] || null);
    });
    position();
  }
  function enqueue(batch) {
    const byId = new Map(queue.map(entry => [entry.cardId,entry]));
    for (const alert of batch) {
      const cardId = (alert.key || alert.title) + "::" + alert.title;
      const existing = byId.get(cardId);
      if (existing) existing.alert = alert;
      else byId.set(cardId,{cardId,alert});
    }
    queue = [...byId.values()].sort(({alert:a},{alert:b}) =>
      (b.priority || 0) - (a.priority || 0) || (b.amount || 0) - (a.amount || 0)).slice(0,50);
    render();
  }
  function sync(batch, nextUi) {
    if (nextUi) ui = drag ? {...nextUi,x:ui.x,y:ui.y} : {...nextUi};
    const previous = new Map(queue.map(entry => [entry.cardId,entry]));
    queue = batch.map(alert => {
      const cardId = alert.cardId || (alert.key || alert.title) + "::" + alert.title;
      const entry = previous.get(cardId) || {cardId};
      entry.alert = alert;
      return entry;
    });
    render();
  }
  host._qcPopup = {enqueue,sync,silentClear};
  document.documentElement.append(host);
  if (replace) sync(cards,uiState);
  else enqueue(cards);
  return true;
}
