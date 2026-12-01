const FIS = require('../apps-script/SurfacingCore.gs');
const fields = {title:'Name',projects:'Project',keywords:'Keywords',purpose:'Purpose',kind:'Type',summary:'Summary',status:'Status'};
const tags = (type, names) => ({type,[type]:names.map(name=>({name}))});
const rich = (type, plain_text) => ({type,[type]:[{plain_text}]});
const select = (name) => ({type:'select',select:{name}});
function page(id,title,project,keywords,purpose,kind,status) {
  return {id,url:'https://example.org/'+id,properties:{
    Name:rich('title',title), Project:tags('multi_select',[project]),Keywords:tags('multi_select',keywords),
    Purpose:select(purpose),Type:select(kind),Summary:rich('rich_text',''),Status:select(status)
  }};
}
const pages = [
  page('runbook','会場の設営手順','展示会',['設営','会場'],'手順','文書','Ready'),
  page('duplicate','会場の設営手順','展示会',['設営'],'手順','文書','Ready'),
  page('layout','展示スペースの配置図','展示会',['設営'],'確認','図面','Ready'),
  page('invoice','請求書テンプレート','経理',['請求書'],'入力','表','Ready'),
  page('draft','設営の未確認メモ','展示会',['設営'],'参考','メモ','Draft')
];
const task = {title:'展示会の設営',project:'展示会',keywords:['設営','会場'],description:'搬入口に9:00集合。'};
function run() {
  const index = FIS.notions(pages,fields,['Ready']);
  const candidates = FIS.rank(task,index,{maxResults:3});
  return {candidates,description:FIS.description(task.description,candidates)};
}
if (require.main === module) console.log(run().description);
module.exports={fields,pages,task,run};
