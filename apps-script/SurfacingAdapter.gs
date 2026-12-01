/** Bind to a new, unshared spreadsheet. No trigger or external call on open. */
function onOpen() {
  SpreadsheetApp.getUi().createMenu('関連資料')
    .addItem('架空のサンプルを用意', 'fisSeedDemo')
    .addItem('Notionから索引を更新', 'fisSyncNotionIndex')
    .addItem('予定への表示をプレビュー', 'fisPreview')
    .addItem('検証用の予定1件に反映', 'fisApplyToTestEvent')
    .addToUi();
}
function fisSetting_(key) {
  return (PropertiesService.getScriptProperties().getProperty('FIS_' + key) || '').trim();
}
function fisSheet_(name) {
  var sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(name);
  if (!sheet) throw new Error('Create the dedicated sheet: ' + name);
  return sheet;
}
function fisWithLock_(fn) {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(1000)) throw new Error('Another operation is running.');
  try { return fn(); } finally { lock.releaseLock(); }
}
/** Explicit, non-network demo initialization for a new spreadsheet only. */
function fisSeedDemo() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  function validate() {
    var special = ['Task', 'ReferenceIndex'];
    var sheets = ss.getSheets();
    if (sheets.length < 1 || sheets.length > 3 ||
        sheets.some(function(sh) { return sh.getLastRow() !== 0; }) ||
        sheets.filter(function(sh) { return special.indexOf(sh.getName()) < 0; }).length > 1) {
      throw new Error('Use a blank, unshared test spreadsheet. No existing data is overwritten.');
    }
  }
  validate();
  var ui = SpreadsheetApp.getUi();
  if (ui.alert('空の検証シートに架空のデータを入れますか？',
      'Notionやカレンダーには接続しません。',ui.ButtonSet.YES_NO)!==ui.Button.YES) return false;
  return fisWithLock_(function() {
    validate();
    var task = ss.getSheetByName('Task') || ss.insertSheet('Task');
    var index = ss.getSheetByName('ReferenceIndex') || ss.insertSheet('ReferenceIndex');
    var sample = FIS.index([
      {id:'demo-runbook',title:'会場の設営手順',projects:['展示会'],keywords:['設営','会場'],purpose:'手順',kind:'文書',url:'https://example.org/runbook',eligible:true,source:'example'},
      {id:'demo-layout',title:'展示スペースの配置図',projects:['展示会'],keywords:['設営'],purpose:'確認',kind:'図面',url:'https://example.org/layout',eligible:true,source:'example'},
      {id:'demo-invoice',title:'請求書テンプレート',projects:['経理'],keywords:['請求書'],purpose:'入力',kind:'表',url:'https://example.org/invoice',eligible:true,source:'example'},
      {id:'demo-draft',title:'設営の未確認メモ',projects:['展示会'],keywords:['設営'],eligible:false,source:'example'}
    ]);
    task.getRange(1,1,4,2).setValues([
      ['作業名','展示会の設営'],['プロジェクト','展示会'],
      ['キーワード','設営,会場'],['元の説明','搬入口に9:00集合。']
    ]);
    var rows = [['FIS_INDEX_V1']].concat(sample.map(function(ref) { return [JSON.stringify(ref)]; }));
    index.getRange(1,1,rows.length,1).setValues(rows);
    return true;
  });
}
function fisNotionRows_(config, request) {
  if (!/^(?:[a-f0-9]{32}|[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})$/i.test(config.id) ||
      !/^\d{4}-\d{2}-\d{2}$/.test(config.version) || !config.token ||
      !config.fields || !config.fields.title || !config.fields.status) throw new Error('Missing Notion configuration.');
  var names = ['title','projects','keywords','purpose','kind','summary','status','url'].map(function(key) {
    var name = config.fields[key];
    if (name == null || name === '') return '';
    if (typeof name !== 'string' || !name.trim()) throw new Error('Invalid Notion column mapping: ' + key);
    return name;
  }).filter(Boolean);
  var endpoint = 'https://api.notion.com/v1/data_sources/' + config.id + '/query';
  // Keep the original request for the legacy contract. Newer versions project
  // just the mapped properties; 2026-12-01 otherwise returns only the title.
  if (config.version >= '2026-03-11') {
    endpoint += '?' + Array.from(new Set(names)).map(function(name) {
      return 'filter_properties=' + encodeURIComponent(name);
    }).join('&');
  }
  var token = null, used = new Set(), pages = [];
  for (var step=0;step<5;step++) {
    var query = {page_size:100};
    if (token) query.start_cursor = token;
    var res = request(endpoint, {
      method:'post', contentType:'application/json', muteHttpExceptions:true, followRedirects:false,
      headers:{Authorization:'Bearer ' + config.token, 'Notion-Version':config.version},
      payload:JSON.stringify(query)
    });
    var status = res.getResponseCode();
    if (status !== 200) {
      var code = '';
      try { code = JSON.parse(res.getContentText()).code; } catch (_) {}
      var known = ['unauthorized','restricted_resource','object_not_found','validation_error','invalid_request_url','invalid_request','rate_limited','internal_server_error','service_unavailable','bad_gateway','gateway_timeout'];
      throw new Error('Notion HTTP ' + status + (known.indexOf(code)>=0 ? ' ' + code : '') + '. Previous index kept.');
    }
    var data = JSON.parse(res.getContentText());
    if (!data || !Array.isArray(data.results) || typeof data.has_more !== 'boolean') throw new Error('Invalid Notion response.');
    if (data.request_status && data.request_status.type === 'incomplete') {
      throw new Error('Notion returned an incomplete result. Previous index kept.');
    }
    pages = pages.concat(data.results);
    if (pages.length>500) throw new Error('Notion index exceeds 500 items.');
    if (!data.has_more) return FIS.notions(pages,config.fields,config.statuses);
    token = data.next_cursor;
    if (typeof token !== 'string' || !token || used.has(token)) throw new Error('Invalid Notion pagination.');
    used.add(token);
  }
  throw new Error('Notion index exceeds five pages. Previous index kept.');
}
function fisSyncNotionIndex() {
  return fisWithLock_(function() {
    var sheet = fisSheet_('ReferenceIndex');
    var oldLength = sheet.getLastRow();
    if (oldLength && (sheet.getRange('A1').getDisplayValue() !== 'FIS_INDEX_V1' || sheet.getLastColumn() !== 1)) {
      throw new Error('ReferenceIndex is not a dedicated FIS index.');
    }
    if (oldLength > 501) throw new Error('Unexpected size of existing index.');
    var fields = JSON.parse(fisSetting_('NOTION_FIELDS') || '{}');
    var statuses = fisSetting_('READY_STATUSES').split(',').map(function(s){return s.trim();}).filter(Boolean);
    if (!statuses.length) throw new Error('Set at least one eligible status.');
    var items = fisNotionRows_({id:fisSetting_('NOTION_DATA_SOURCE_ID'),version:fisSetting_('NOTION_VERSION'),
      token:fisSetting_('NOTION_TOKEN'),fields:fields,statuses:statuses}, function(url,opts){return UrlFetchApp.fetch(url,opts);});
    var rows = [['FIS_INDEX_V1']].concat(items.map(function(x){return [JSON.stringify(x)];}));
    while(rows.length<oldLength) rows.push(['']);
    sheet.getRange(1,1,rows.length,1).setValues(rows);
    return items.length;
  });
}
function fisPlan_() {
  var form = fisSheet_('Task').getRange('B1:B4').getDisplayValues().map(function(r){return r[0];});
  var sheet = fisSheet_('ReferenceIndex');
  var count = sheet.getLastRow();
  if (count<1 || count>501 || sheet.getRange('A1').getDisplayValue() !== 'FIS_INDEX_V1') throw new Error('Initialize the dedicated reference index.');
  var items = count===1 ? [] : sheet.getRange(2,1,count-1,1).getDisplayValues()
    .filter(function(r){return r[0];}).map(function(r){return JSON.parse(r[0]);});
  var task = {title:form[0],project:form[1],keywords:form[2].split(/[,、]/),description:form[3]};
  var limit = fisSetting_('MAX_RESULTS');
  return {task:task, refs:FIS.rank(task,items,{maxResults:limit?Number(limit):6})};
}
function fisPreview() {
  var plan = fisPlan_();
  var description = FIS.description(plan.task.description,plan.refs);
  SpreadsheetApp.getUi().alert('予定説明欄のプレビュー',description,SpreadsheetApp.getUi().ButtonSet.OK);
  return plan.refs.length;
}
function fisApplyToTestEvent() {
  if (fisSetting_('ENABLE_CALENDAR_WRITE') !== 'true') throw new Error('Calendar writes are disabled.');
  var calendarId = fisSetting_('TEST_CALENDAR_ID'), eventId = fisSetting_('TEST_EVENT_ID');
  if (!calendarId || !eventId || calendarId === CalendarApp.getDefaultCalendar().getId() || calendarId === 'primary') {
    throw new Error('Choose a non-primary test calendar and a test event.');
  }
  var calendar = CalendarApp.getCalendarById(calendarId);
  var event = calendar && calendar.getEventById(eventId);
  function validate(target) {
    if (!target || !target.isOwnedByMe() || target.isRecurringEvent() ||
        target.getGuestList().length || target.getTitle().indexOf('[FIS TEST] ') !== 0) {
      throw new Error('Not an owned, guest-free, non-recurring FIS test event.');
    }
  }
  validate(event);
  var plan = fisPlan_();
  var before = event.getDescription();
  var next = FIS.description(before,plan.refs);
  if (next === before) return false;
  var ui = SpreadsheetApp.getUi();
  if (ui.alert('検証予定1件を更新しますか？',next,ui.ButtonSet.YES_NO)!==ui.Button.YES) return false;
  return fisWithLock_(function() {
    if (fisSetting_('ENABLE_CALENDAR_WRITE') !== 'true' ||
        fisSetting_('TEST_CALENDAR_ID') !== calendarId || fisSetting_('TEST_EVENT_ID') !== eventId) throw new Error('Calendar settings changed.');
    var fresh = calendar.getEventById(eventId);
    validate(fresh);
    if (fresh.getDescription() !== before || FIS.description(before,fisPlan_().refs) !== next) {
      throw new Error('The event or references changed. Preview again.');
    }
    fresh.setDescription(next);
    return true;
  });
}
