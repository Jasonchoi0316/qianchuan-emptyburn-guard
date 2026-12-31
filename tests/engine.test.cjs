const test=require("node:test"), assert=require("node:assert/strict"), E=require("../extension/engine.js");
const cfg={enabled:true,minutes:1,amount:10};
const row=(spend,orders=0)=>({spend,orders});
test("only zero-order, sustained spend triggers",()=>{let p=E.sample(null,row(100),0,cfg);p=E.sample(p.state,row(109),30000,cfg);assert.equal(p.alert,false);p=E.sample(p.state,row(110),60000,cfg);assert.equal(p.alert,true);assert.equal(p.delta,10);p=E.sample(p.state,row(140),75000,cfg);assert.equal(p.alert,false);});
test("unknown, gap, decreasing spend, orders, pause do not falsely alert",()=>{let p=E.sample(null,row(100),0,cfg);assert.equal(E.sample(p.state,null,60000,cfg).alert,false);assert.equal(E.sample(p.state,row(200),91000,cfg).alert,false);assert.equal(E.sample(p.state,row(1),60000,cfg).alert,false);assert.equal(E.sample(p.state,row(200,1),60000,cfg).alert,false);assert.equal(E.sample(p.state,row(200),60000,{...cfg,enabled:false}).alert,false);});
test("strict metric parsing rejects missing or ambiguous",()=>{for(const x of ["","--","—","2万","NaN","10%","1,2","-3","5/6"])assert.equal(E.metric(x),null);assert.equal(E.metric("¥1,234.56"),1234.56);assert.equal(E.metric("3.5",true),null);});
test("demo works with configured duration and spend",()=>{assert.equal(E.demo({minutes:2,amount:25}).alert,true);assert.equal(E.demo({minutes:1,amount:1.25}).delta,1.25);});

