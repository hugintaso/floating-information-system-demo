/** Pure matching, source normalization and Calendar text. Runs in GAS V8 and Node. */
var FIS = (function() {
  var BEGIN = '[[FIS:RELATED_INFO:BEGIN:v1]]';
  var END = '[[FIS:RELATED_INFO:END:v1]]';
  function normalize(s) { return String(s == null ? '' : s).normalize('NFKC').toLowerCase().trim(); }
  function display(s, max) { return String(s == null ? '' : s).replace(/[\r\n\t]+/g,' ').replace(/[<>]/g,'').trim().slice(0,max); }
  function list(xs) { return Array.isArray(xs) ? xs.map(function(s){return display(s,120);}).filter(Boolean) : []; }
  function httpLink(s) {
    var value = String(s || '').trim();
    return /^https?:\/\/[^\s<>]+$/i.test(value) && value.length <= 1500 ? value : '';
  }
  function reference(item) {
    if (!item || !display(item.id,180) || !display(item.title,250)) throw new Error('Reference ID and title required.');
    return {
      id:display(item.id,180), title:display(item.title,250), url:httpLink(item.url),
      projects:list(item.projects), keywords:list(item.keywords), purpose:display(item.purpose,120),
      kind:display(item.kind,80), summary:display(item.summary,500),
      eligible:item.eligible === true, source:display(item.source,50)
    };
  }
  function index(records) {
    var seen = new Set();
    return records.map(function(r) {
      var item = reference(r);
      if (seen.has(item.id)) throw new Error('Duplicate reference ID.');
      seen.add(item.id);
      return item;
    });
  }
  function notions(pages, fields, activeStatuses) {
    if (!Array.isArray(pages) || !Array.isArray(activeStatuses) || !activeStatuses.length) {
      throw new Error('Notion mapping and eligible statuses are required.');
    }
    function value(property) {
      if (!property || !property.type) return null;
      var raw = property[property.type];
      if (property.type === 'title' || property.type === 'rich_text') {
        return (raw || []).map(function(x){return x.plain_text || '';}).join('');
      }
      if (property.type === 'select' || property.type === 'status') return raw && raw.name;
      if (property.type === 'multi_select') return (raw || []).map(function(x){return x.name;});
      if (property.type === 'url') return raw;
      throw new Error('Unsupported Notion property type.');
    }
    return index(pages.filter(function(p){return !p.archived && !p.in_trash;}).map(function(page) {
      var data = {};
      ['title','projects','keywords','purpose','kind','summary','status','url'].forEach(function(key) {
        var name = fields[key];
        if (name && !Object.prototype.hasOwnProperty.call(page.properties || {}, name)) throw new Error('Notion mapping is missing a property: ' + key);
        data[key] = name ? value(page.properties[name]) : null;
      });
      data.id = page.id;
      data.source = 'notion';
      data.url = data.url || page.url;
      data.eligible = activeStatuses.indexOf(data.status) >= 0;
      return data;
    }));
  }

  function rank(task, records, options) {
    options = options || {};
    if (!task || !display(task.title,250)) throw new Error('Task title required.');
    var top = options.maxResults === undefined ? 6 : options.maxResults;
    if (!Number.isInteger(top) || top < 1 || top > 6) throw new Error('maxResults must be 1–6.');
    var title = normalize(task.title), context = normalize(task.description);
    var tags = new Set(list(task.keywords).map(normalize));
    var project = normalize(task.project);
    var knownTerms = Array.from(new Set(list(task.keywords).concat(title.split(/[\s\p{P}]+/u)).map(normalize))).filter(function(x){return x.length >= 2;});
    var candidates = index(records).filter(function(ref){return ref.eligible;}).map(function(ref) {
      var sameProject = Boolean(project && ref.projects.map(normalize).indexOf(project) >= 0);
      var explicit = Array.from(new Set(ref.keywords.map(normalize))).filter(function(k) {
        return k.length >= 2 && (tags.has(k) || title.indexOf(k)>=0 || context.indexOf(k)>=0);
      });
      var searchable = normalize(ref.title + ' ' + ref.summary);
      var matched = knownTerms.filter(function(k){return explicit.indexOf(k)<0 && searchable.indexOf(k)>=0;});
      var reasons = [];
      if (sameProject) reasons.push('プロジェクト一致');
      if (explicit.length) reasons.push('キーワード: ' + explicit.join('・'));
      if (matched.length) reasons.push('本文: ' + matched.join('・'));
      return {ref:ref,score:(sameProject?50:0)+Math.min(36,explicit.length*12)+Math.min(24,matched.length*8),reasons:reasons};
    }).filter(function(c){return c.score>0;});
    var seen = new Set(), output = [], counts = new Map();
    function adjusted(c) {
      return c.score - 9*(counts.get('purpose:'+normalize(c.ref.purpose)) || 0) - 4*(counts.get('kind:'+normalize(c.ref.kind)) || 0);
    }
    function cmp(a,b) {return a<b?-1:a>b?1:0;}
    while (candidates.length && output.length < top) {
      candidates.sort(function(a,b){return adjusted(b)-adjusted(a) || b.score-a.score || cmp(a.ref.id,b.ref.id);});
      var item = candidates.shift();
      var key = normalize(item.ref.title);
      var urlKey = item.ref.url ? 'url:'+item.ref.url : '';
      if (seen.has(key) || (urlKey && seen.has(urlKey))) continue;
      seen.add(key); if (urlKey) seen.add(urlKey);
      output.push(item);
      ['purpose','kind'].forEach(function(k) {
        if (!item.ref[k]) return;
        var label = k+':'+normalize(item.ref[k]);
        counts.set(label,(counts.get(label) || 0)+1);
      });
    }
    return output;
  }

  function description(existing, candidates) {
    var base = String(existing == null ? '' : existing);
    var parts = base.split(/(\r\n|\r|\n)/);
    var start = -1, end = -1, offset = 0;
    for (var j=0; j<parts.length; j+=2) {
      var line = parts[j];
      if (line === BEGIN) {
        if (start >= 0) throw new Error('Nested or duplicate related-information marker.');
        start = offset;
      } else if (line === END) {
        if (start < 0 || end >= 0) throw new Error('Unmatched related-information marker.');
        end = offset + line.length;
      }
      offset += line.length + (parts[j+1] || '').length;
    }
    if (start >= 0) {
      if (end < 0) throw new Error('Unclosed related-information marker.');
      // Remove only the generated section and its own separator, not user text.
      if (start >= 2 && base.slice(start-2,start) === '\n\n') start -= 2;
      base = base.slice(0,start) + base.slice(end);
    }
    if (!candidates.length) return base;
    var block = [BEGIN,'関連資料'];
    candidates.slice(0,6).forEach(function(c,i) {
      block.push((i+1)+'. '+display(c.ref.title,250));
      if (c.reasons.length) block.push('   理由: '+display(c.reasons.join(' / '),250));
      if (c.ref.url) block.push('   '+c.ref.url);
    });
    block.push(END);
    return (base ? base+'\n\n' : '') + block.join('\n');
  }

  // Source inbox contracts only. Imported sources are not eligible until classified.
  function feed(items) {
    var seen = new Set(), out = [];
    items.forEach(function(item) {
      if (!item || !/^(rss|youtube)$/.test(item.source) ||
          !display(item.externalId,120) || !display(item.title,250) || !httpLink(item.url)) return;
      var id = item.source+':'+display(item.externalId,120);
      if (seen.has(id)) return;
      seen.add(id);
      out.push(reference({id:id,title:item.title,url:item.url,source:item.source,eligible:false}));
    });
    return out;
  }

  return {index:index,notions:notions,rank:rank,description:description,feed:feed};
}());
if (typeof module !== 'undefined') module.exports = FIS;
