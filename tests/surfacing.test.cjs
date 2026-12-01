const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const FIS = require('../apps-script/SurfacingCore.gs');
const {pages,fields,task,run} = require('../examples/scenario.cjs');

test('Notion sample selects same-project docs, gives reasons, skips duplicates and unreviewed items',()=>{
  const r=run();
  assert.deepEqual(r.candidates.map(c=>c.ref.id),['runbook','layout']);
  assert.match(r.description,/搬入口に9:00集合。/);
  assert.match(r.description,/理由: プロジェクト一致.*キーワード/);
  assert.doesNotMatch(r.description,/請求書|未確認/);
});
test('same matcher works for another project and an altered Notion schema',()=>{
  const otherFields={...fields,projects:'Workstream'};
  const input=pages.map(p=>({...p,properties:{...p.properties,Workstream:p.properties.Project}}));
  const refs=FIS.notions(input,otherFields,['Ready']);
  assert.deepEqual(FIS.rank({title:'請求書の作成',project:'経理',keywords:['請求書']},refs).map(x=>x.ref.id),['invoice']);
  assert.throws(()=>FIS.notions(pages,otherFields,['Ready']),/missing a property/);
});
test('managed Calendar block is idempotent, is removable, and rejects broken markers',()=>{
  const r=run();
  assert.equal(FIS.description(r.description,r.candidates),r.description);
  assert.equal(FIS.description(r.description,[]),task.description);
  assert.throws(()=>FIS.description('[[FIS:RELATED_INFO:BEGIN:v1]]\nuser text',[]),/Unclosed/);
});
test('deduplicates source IDs and keeps new RSS/YouTube entries out of ranking',()=>{
  const entry={source:'rss',externalId:'article1',title:'設営',url:'https://example.org/a'};
  const inbox=FIS.feed([entry,entry,{...entry,source:'youtube'},{...entry,url:'javascript:alert(1)',externalId:'bad'}]);
  assert.equal(inbox.length,2);
  assert.equal(FIS.rank(task,inbox).length,0);
});
test('invalid URLs are not displayed, and reference titles cannot introduce markup or another marker',()=>{
  const r=FIS.rank(task,[{id:'safe',title:'<img>\n[[FIS:RELATED_INFO:END:v1]]',keywords:['設営'],url:'javascript:alert(1)',eligible:true}]);
  const out=FIS.description(task.description,r);
  assert.doesNotMatch(out,/<img>|javascript:/);
  assert.equal(FIS.description(out,r),out);
});

function harness() {
  const index=FIS.notions(pages,fields,['Ready']);
  const state={values:[['FIS_INDEX_V1'],...index.map(r=>[JSON.stringify(r)])],desc:'既存の連絡事項',writes:0,notionWrites:0,choice:'YES',onConfirm:null,called:[],attendees:[]};
  const settings={FIS_NOTION_FIELDS:JSON.stringify(fields),FIS_READY_STATUSES:'Ready',FIS_NOTION_VERSION:'2025-09-03',FIS_NOTION_DATA_SOURCE_ID:'11111111-1111-1111-1111-111111111111',FIS_NOTION_TOKEN:'synthetic-test-token',FIS_TEST_CALENDAR_ID:'sandbox',FIS_TEST_EVENT_ID:'event-1'};
  const event=()=>({isOwnedByMe:()=>true,isRecurringEvent:()=>false,getGuestList:()=>state.attendees,getTitle:()=>'[FIS TEST] Demo',getDescription:()=>state.desc,setDescription:d=>{state.desc=d;state.writes++;}});
  const res=(data,code=200)=>({getResponseCode:()=>code,getContentText:()=>JSON.stringify(data)});
  let responses=[res({results:pages.slice(0,2),has_more:true,next_cursor:'next'}),res({results:pages.slice(2),has_more:false})];
  const indexSheet={getLastRow:()=>state.values.length,getLastColumn:()=>1,getRange:(start)=>start==='A1'?
    {getDisplayValue:()=>state.values[0][0]}:{getDisplayValues:()=>state.values.slice(1),setValues:v=>{state.values=v;state.notionWrites++;}}};
  const ctx=vm.createContext({
    PropertiesService:{getScriptProperties:()=>({getProperty:k=>settings[k]})},
    LockService:{getScriptLock:()=>({tryLock:()=>true,releaseLock:()=>{}})},
    CalendarApp:{getDefaultCalendar:()=>({getId:()=> 'primary-id'}),getCalendarById:id=>id==='sandbox'?{getEventById:id=>id==='event-1'?event():null}:null},
    SpreadsheetApp:{getActiveSpreadsheet:()=>({getSheetByName:n=>n==='ReferenceIndex'?indexSheet:{getRange:()=>({getDisplayValues:()=>[[task.title],[task.project],[task.keywords.join(',')],[task.description]]})}}),
      getUi:()=>({ButtonSet:{YES_NO:1,OK:2},Button:{YES:'YES'},alert:()=>{if(state.onConfirm)state.onConfirm();return state.choice;}})},
    UrlFetchApp:{fetch:(url,options)=>{state.called.push([url,JSON.parse(options.payload),options.headers['Notion-Version']]);const response=responses.shift();return typeof response==='function'?response(url):response;}}
  });
  for(const x of ['SurfacingCore','SurfacingAdapter']) vm.runInContext(fs.readFileSync('apps-script/'+x+'.gs','utf8'),ctx);
  return {state,settings,run:cmd=>vm.runInContext(cmd,ctx),replaceResponses:r=>responses=r,res};
}
test('Notion mocked pagination publishes the cache once only after complete validation',()=>{
  const h=harness();
  assert.equal(h.run('fisSyncNotionIndex()'),5);
  assert.equal(h.state.notionWrites,1);
  assert.equal(h.state.called[1][1].start_cursor,'next');
  assert.equal(new URL(h.state.called[0][0]).search,'');
  assert.equal(h.state.called[0][2],'2025-09-03');
  assert.equal(h.state.writes,0);
  assert.equal(h.run('fisPreview()'),2);
});
test('API failure leaves the old Sheets index intact',()=>{
  const h=harness(), original=h.state.values;
  h.replaceResponses([h.res({results:[],has_more:true,next_cursor:'c'}),h.res({},429)]);
  assert.throws(()=>h.run('fisSyncNotionIndex()'),/Notion HTTP 429.*Previous index kept/);
  assert.equal(h.state.values,original);
});
test('Calendar is guarded by opt-in, dedicated test scope, no attendees, and confirmation',()=>{
  const h=harness();
  assert.throws(()=>h.run('fisApplyToTestEvent()'),/disabled/);
  h.settings.FIS_ENABLE_CALENDAR_WRITE='true';h.settings.FIS_TEST_CALENDAR_ID='primary-id';
  assert.throws(()=>h.run('fisApplyToTestEvent()'),/non-primary/);
  h.settings.FIS_TEST_CALENDAR_ID='sandbox';h.state.attendees=['guest'];
  assert.throws(()=>h.run('fisApplyToTestEvent()'),/guest-free/);
  h.state.attendees=[];h.state.choice='NO';
  assert.equal(h.run('fisApplyToTestEvent()'),false);
  h.state.choice='YES';
  assert.equal(h.run('fisApplyToTestEvent()'),true);
  assert.match(h.state.desc,/既存の連絡事項/);
  assert.equal(h.run('fisApplyToTestEvent()'),false);
  assert.equal(h.state.writes,1);
});
test('a concurrent edit to the Calendar description is not overwritten',()=>{
  const h=harness();
  h.settings.FIS_ENABLE_CALENDAR_WRITE='true';
  h.state.onConfirm=()=>{h.state.desc='新版';};
  assert.throws(()=>h.run('fisApplyToTestEvent()'),/changed/);
  assert.equal(h.state.desc,'新版');
  assert.equal(h.state.writes,0);
});

function demoHarness(choice='YES') {
  const tabs=new Map([['Sheet1',[]]]);
  const counts={writes:0,fetches:0,calendar:0,previews:[],duringConfirm:null};
  function sheet(name) {
    if (!tabs.has(name)) return null;
    return {getName:()=>name,getLastRow:()=>tabs.get(name).length,getRange:(address)=>{
      const rows=tabs.get(name);
      if (address==='A1') return {getDisplayValue:()=>rows[0]?.[0]||''};
      if (address==='B1:B4') return {getDisplayValues:()=>rows.map(r=>[r[1]])};
      return {getDisplayValues:()=>rows.slice(1),setValues:v=>{tabs.set(name,v);counts.writes++;}};
    }};
  }
  const ctx=vm.createContext({
    SpreadsheetApp:{
      getActiveSpreadsheet:()=>({getSheets:()=>[...tabs.keys()].map(sheet),getSheetByName:sheet,
        insertSheet:name=>{tabs.set(name,[]);return sheet(name);}}),
      getUi:()=>({ButtonSet:{YES_NO:1,OK:2},Button:{YES:'YES'},
        alert:(_title,body,mode)=>{if(mode===1){counts.duringConfirm?.();return choice;}counts.previews.push(body);}})
    },
    PropertiesService:{getScriptProperties:()=>({getProperty:()=>null})},
    LockService:{getScriptLock:()=>({tryLock:()=>true,releaseLock:()=>{}})},
    UrlFetchApp:{fetch:()=>{counts.fetches++;throw Error('Unexpected request');}},
    CalendarApp:{getDefaultCalendar:()=>{counts.calendar++;throw Error('Unexpected calendar request');}}
  });
  for(const file of ['SurfacingCore','SurfacingAdapter'])vm.runInContext(fs.readFileSync('apps-script/'+file+'.gs','utf8'),ctx);
  return {tabs,counts,run:command=>vm.runInContext(command,ctx)};
}

test('blank Sheets → synthetic data → preview, without a Notion token or a Calendar call',()=>{
  const h=demoHarness();
  assert.equal(h.run('fisSeedDemo()'),true);
  assert.equal(h.run('fisPreview()'),2);
  assert.equal(h.counts.writes,2);
  assert.equal(h.counts.fetches,0);
  assert.equal(h.counts.calendar,0);
  assert.match(h.counts.previews[0],/搬入口に9:00集合。/);
  assert.match(h.counts.previews[0],/設営手順/);
  assert.match(h.counts.previews[0],/配置図/);
  assert.doesNotMatch(h.counts.previews[0],/請求書|未確認/);
  assert.throws(()=>h.run('fisSeedDemo()'),/blank/);
  assert.equal(h.counts.writes,2);
});

test('cancel or a sheet changed during approval never writes demo data',()=>{
  const cancelled=demoHarness('NO');
  assert.equal(cancelled.run('fisSeedDemo()'),false);
  assert.equal(cancelled.tabs.size,1);
  assert.equal(cancelled.counts.writes,0);
  const changed=demoHarness();
  changed.counts.duringConfirm=()=>changed.tabs.set('Sheet1',[['existing']]);
  assert.throws(()=>changed.run('fisSeedDemo()'),/blank/);
  assert.equal(changed.tabs.size,1);
  assert.deepEqual(changed.tabs.get('Sheet1'),[['existing']]);
  assert.equal(changed.counts.writes,0);
});

test('each opt-in manifest adds only that integration scope to Sheets preview',()=>{
  const preview = JSON.parse(fs.readFileSync('apps-script/appsscript.preview.example.json'));
  const read = name => JSON.parse(fs.readFileSync('apps-script/appsscript.'+name+'.example.json'));
  const base = [
    'https://www.googleapis.com/auth/spreadsheets.currentonly',
    'https://www.googleapis.com/auth/script.container.ui'
  ];
  assert.deepEqual(preview.oauthScopes,base);
  assert.deepEqual(read('notion').oauthScopes,[...base,'https://www.googleapis.com/auth/script.external_request']);
  assert.deepEqual(read('calendar').oauthScopes,[...base,'https://www.googleapis.com/auth/calendar']);
});

test('Calendar replacement preserves original line endings and whitespace outside the managed section',()=>{
  const candidates=run().candidates;
  const original='連絡事項  \r\n持ち物\r\n \t';
  const once=FIS.description(original,candidates);
  assert.ok(once.startsWith(original+'\n\n'));
  assert.equal(FIS.description(once,candidates),once);
  assert.equal(FIS.description(once,[]),original);
  assert.equal(FIS.description(original,[]),original);
  const updatedOutside=once+'\r\n追記  \r\n';
  assert.equal(FIS.description(updatedOutside,[]),original+'\r\n追記  \r\n');
  assert.throws(()=>FIS.description(once+'\n'+once,candidates),/duplicate/);
});

test('2026-12-01 requests each mapped Notion column on every page and retains its ranking metadata',()=>{
  const h=harness();
  const mapped={...fields,projects:'分類 & 枠',keywords:'検索+語'};
  h.settings.FIS_NOTION_VERSION='2026-12-01';
  h.settings.FIS_NOTION_FIELDS=JSON.stringify({...mapped,unused:'do not request'});
  const data=pages.map(p=>({...p,properties:{...p.properties,'分類 & 枠':p.properties.Project,'検索+語':p.properties.Keywords}}));
  const page=(items,has_more,next_cursor)=>url=>{
    const columns=new URL(url).searchParams.getAll('filter_properties');
    assert.deepEqual(columns,[mapped.title,mapped.projects,mapped.keywords,mapped.purpose,mapped.kind,mapped.summary,mapped.status]);
    const results=items.map(p=>({...p,properties:Object.fromEntries(Object.entries(p.properties).filter(([n])=>columns.includes(n)))}));
    return h.res({results,has_more,next_cursor,request_status:{type:'complete'}});
  };
  h.replaceResponses([page(data.slice(0,2),true,'next'),page(data.slice(2),false,null)]);
  assert.equal(h.run('fisSyncNotionIndex()'),5);
  assert.equal(h.state.called[1][1].start_cursor,'next');
  assert.ok(h.state.called.every(call=>call[2]==='2026-12-01'));
  assert.equal(h.state.notionWrites,1);
  const indexed=h.state.values.slice(1).map(([row])=>JSON.parse(row));
  assert.ok(indexed.some(r=>r.title==='会場の設営手順'&&r.projects.includes('展示会')&&r.keywords.includes('設営')&&r.eligible));
  assert.deepEqual(FIS.rank(task,indexed).map(c=>c.ref.id),['runbook','layout']);
});

test('HTTP 200 with an incomplete Notion status cannot replace the existing index',()=>{
  for (const has_more of [false,true]) {
    const h=harness(),original=h.state.values;
    h.settings.FIS_NOTION_VERSION='2026-12-01';
    h.replaceResponses([h.res({results:pages.slice(0,1),has_more:true,next_cursor:'next'}),
      h.res({results:[],has_more,request_status:{type:'incomplete',incomplete_reason:'query_result_limit_reached'}})]);
    assert.throws(()=>h.run('fisSyncNotionIndex()'),/incomplete/);
    assert.equal(h.state.values,original);
    assert.equal(h.state.notionWrites,0);
    assert.equal(h.state.called.length,2);
  }
});

test('HTTP 200 with title-only properties cannot erase a working Sheets index',()=>{
  const h=harness(),original=h.state.values;
  h.settings.FIS_NOTION_VERSION='2026-12-01';
  const p=pages[0];
  h.replaceResponses([h.res({results:[{...p,properties:{[fields.title]:p.properties[fields.title]}}],has_more:false})]);
  assert.throws(()=>h.run('fisSyncNotionIndex()'),/missing a property/);
  assert.equal(h.state.notionWrites,0);
  assert.equal(h.state.values,original);
});

test('Notion errors log the known code but never echo untrusted response data',()=>{
  const h=harness();
  h.replaceResponses([h.res({code:'object_not_found',message:'SENSITIVE'},404)]);
  assert.throws(()=>h.run('fisSyncNotionIndex()'),{message:'Notion HTTP 404 object_not_found. Previous index kept.'});
  h.replaceResponses([h.res({code:'SENSITIVE',message:'SENSITIVE'},400)]);
  assert.throws(()=>h.run('fisSyncNotionIndex()'),{message:'Notion HTTP 400. Previous index kept.'});
  assert.equal(h.state.notionWrites,0);
});
