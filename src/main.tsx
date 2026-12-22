import React,{useEffect,useRef,useState} from 'react';
import {createRoot} from 'react-dom/client';
import {defaultConfig,modes,type PublicConfig,type GenerationKind,type GenerationJob,type MediaOptions} from './types';
import {categories,labels,type Category,type Model} from './models';
import './style.css';

const api='/api/third-party-api';
async function call<T>(route:string,body?:unknown):Promise<T>{
  const response=await fetch(api+route,body===undefined?{cache:'no-store'}:{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body),cache:'no-store'});
  const result=await response.json();
  if(!response.ok)throw Error(result.error||'请求失败');
  return result;
}
const message=(e:unknown)=>e instanceof Error?e.message:String(e);
type ConfigReply={config:PublicConfig};
function App(){
  const [config,setConfig]=useState(defaultConfig);
  const [key,setKey]=useState('');
  const [models,setModels]=useState<Model[]>([]);
  const [category,setCategory]=useState<Category|'all'>('all');
  const [query,setQuery]=useState('');
  const [catalog,setCatalog]=useState(false);
  const [notice,setNotice]=useState('');
  const [error,setError]=useState('');
  const [busy,setBusy]=useState(false);
  const [ready,setReady]=useState(false);
  const [prompt,setPrompt]=useState('');
  const [jobs,setJobs]=useState<GenerationJob[]>([]);
  const [viewedJobId,setViewedJobId]=useState('');
  const feed=useRef<HTMLDivElement>(null);
  const previousCount=useRef(0);
  async function loadModels(){const r=await call<{models:Model[]}>('/models');setModels(r.models);}
  useEffect(()=>{
    let active=true;let timer:ReturnType<typeof setTimeout>;
    call<ConfigReply>('/config').then(r=>{if(active){setConfig(r.config);setReady(true);}}).catch(e=>setError(message(e)));
    void loadModels().catch(e=>setError(message(e)));
    async function poll(){try{const r=await call<{jobs:GenerationJob[]}>('/jobs');if(active)setJobs(r.jobs);}finally{if(active)timer=setTimeout(poll,1200);}}
    void poll().catch(()=>{});
    return()=>{active=false;clearTimeout(timer);};
  },[]);
  useEffect(()=>{
    if(jobs.length>previousCount.current){
      setViewedJobId(jobs[jobs.length-1].id);
      feed.current?.scrollTo({top:feed.current.scrollHeight});
    }
    previousCount.current=jobs.length;
  },[jobs]);
  const viewedJob=jobs.find(job=>job.id===viewedJobId) ?? jobs[jobs.length-1];
  function followViewedResult(){
    const list=feed.current;
    if(!list)return;
    const viewport=list.getBoundingClientRect();
    let visibleId='';
    let visibleHeight=0;
    for(const article of list.querySelectorAll<HTMLElement>('[data-job-id]')){
      const bounds=article.getBoundingClientRect();
      const height=Math.max(0,Math.min(bounds.bottom,viewport.bottom)-Math.max(bounds.top,viewport.top));
      if(height>visibleHeight){
        visibleHeight=height;
        visibleId=article.dataset.jobId ?? '';
      }
    }
    if(visibleId)setViewedJobId(visibleId);
  }
  const update=(patch:Partial<PublicConfig>)=>{setConfig(c=>{
    const next={...c,...patch};
    if ((next.model!==c.model || next.kind!==c.kind) && next.kind!=='text') {
      next.media={...next.media,[next.kind]:{...defaultConfig.media[next.kind]}};
    }
    return next;
  });setNotice('');};
  function choose(model:Model){
    const kind=model.category==='vision'?'text':model.category==='text'||model.category==='image'||model.category==='video'?model.category:config.kind;
    update({model:model.id,kind});setCatalog(false);
    if(model.category==='audio'||model.category==='asr')setNotice('此示例能力尚未接入生成，请按接口文档选择适配功能。');
  }
  async function persist(){const r=await call<ConfigReply>('/config',{...config,apiKey:key});setConfig(r.config);setKey('');return r.config;}
  async function run(action:()=>Promise<void>){if(busy)return;setBusy(true);setError('');setNotice('');try{await action();}catch(e){setError(message(e));}finally{setBusy(false);}}
  async function save(){await run(async()=>{await persist();setNotice('已保存到本机');await loadModels();});}
  async function discover(){await run(async()=>{const r=await call<ConfigReply&{models:Model[]}>('/discover',{...config,apiKey:key}).catch(e=>{throw Error('拉取模型列表失败：'+message(e)+'。可手动填写模型名或编辑 data/models.json。');});setConfig(r.config);setKey('');await loadModels();setCatalog(true);setNotice('已拉取 '+r.models.length+' 个模型 · 类型待确认');});}
  async function send(){await run(async()=>{if(!prompt.trim())return;const saved=await persist();const r=await call<{job:GenerationJob}>('/generate',{prompt:prompt.trim(),model:saved.model,kind:saved.kind,baseUrl:saved.baseUrl});setJobs(j=>[...j,r.job]);setPrompt('');});}
  const visible=models.filter(m=>(category==='all'||category===m.category)&&(m.id+' '+m.description).toLowerCase().includes(query.toLowerCase()));
  const selected=models.find(m=>m.id===config.model);
  const unsupported=selected && !selected.uncertain && ['audio','asr'].includes(selected.category);
  const media=config.kind==='text'?null:config.media[config.kind];
  function updateMedia(field:keyof MediaOptions,value:string){if(config.kind==='text')return;update({media:{...config.media,[config.kind]:{...media!,[field]:value}}});}
  const running=jobs.filter(j=>j.status==='running').length;
  return <main className="third-api">
    <header className="app-heading"><div><h1>我的AI模型中台</h1><p>独立本机模型控制台</p></div><span>{modes[config.kind]} · {config.model||'未选择模型'}</span></header>
    <section className="third-api-config">
      <div className="third-api-config-heading"><h2>接口配置</h2><div className="third-api-modes">{(Object.keys(modes) as GenerationKind[]).map(kind=><button key={kind} type="button" aria-pressed={config.kind===kind} onClick={()=>update({kind})}>{modes[kind]}</button>)}</div></div>
      <div className="third-api-fields">
        <label className="third-api-field">接口链接<input aria-label="接口链接" placeholder="https://你的接口地址/v1" value={config.baseUrl} onChange={e=>update({baseUrl:e.target.value})}/></label>
        <label className="third-api-field">API Key<input type="password" aria-label="API Key" placeholder={config.hasKey?'•••••••• 已保存':'输入自己的 API Key'} value={key} autoComplete="off" onChange={e=>setKey(e.target.value)}/></label>
        <label className="third-api-field">模型名称<div className="third-api-model"><input aria-label="模型名称" placeholder="可手动填写模型 ID" value={config.model} onChange={e=>update({model:e.target.value})}/><button type="button" onClick={()=>setCatalog(!catalog)}>模型清单 {models.length}</button></div></label>
        <div className="third-api-save"><button className="primary" disabled={busy||!ready} onClick={()=>void save()}>保存</button></div>
      </div>
      <div className="config-footer"><button className="secondary" disabled={busy||!ready} onClick={()=>void discover()}>拉取模型列表</button><span role="status">{notice||(!config.baseUrl||!config.hasKey||!config.model?'尚未配置完整，请填写接口链接、API Key 和模型名称。':'配置可用，生成前将自动保存。')}</span><div className="balance"><strong>余额 —</strong><small>模拟占位 · 以实际账户为准</small></div></div>
      {selected&&<div className="third-api-selected-model"><span className="third-api-model-badge">{labels[selected.category]}</span>{selected.description}{selected.uncertain&&' · 类型待确认'}</div>}
      {catalog&&<div className="third-api-model-catalog">
        <div className="third-api-catalog-toolbar"><input aria-label="搜索模型" placeholder="搜索模型 ID、简介" value={query} onChange={e=>setQuery(e.target.value)}/><span>{visible.length} / {models.length}</span><button className="secondary" onClick={()=>void run(loadModels)}>刷新清单</button></div>
        <div className="third-api-category-filters">{(['all',...categories] as const).map(c=><button key={c} aria-pressed={category===c} onClick={()=>setCategory(c)}>{c==='all'?'全部':labels[c]} {c==='all'?models.length:models.filter(m=>m.category===c).length}</button>)}</div>
        <div className="third-api-catalog-list">{visible.map(m=><div key={m.id} className="model-row"><button className="third-api-catalog-row" onClick={()=>choose(m)}><span className="third-api-model-id">{m.id}</span><span className="third-api-model-badge">{labels[m.category]}</span><span>{m.description}{m.uncertain?' · 类型待确认':''}</span></button>{m.uncertain&&<select aria-label={'修改分类 '+m.id} value={m.category} onChange={e=>void run(async()=>{await call('/model-category',{id:m.id,category:e.target.value});await loadModels();})}>{categories.map(c=><option key={c} value={c}>{labels[c]}</option>)}</select>}</div>)}</div>
        {!visible.length&&<p>暂无匹配模型。可手动输入或编辑 data/models.json。</p>}
      </div>}
      {media&&<details className="third-api-advanced"><summary>媒体接口适配</summary><div className="third-api-advanced-grid"><label>请求格式<select value={media.format} onChange={e=>updateMedia('format',e.target.value)}><option value="auto">自动（兼容 JSON）</option><option value="standard">通用 JSON</option><option value="input">input.prompt</option><option value="messages">input.messages</option><option value="multipart">multipart</option></select></label><label>提交路径<input value={media.submitPath} onChange={e=>updateMedia('submitPath',e.target.value)} placeholder="/videos/generations"/></label><label>任务查询路径<input value={media.statusPath} onChange={e=>updateMedia('statusPath',e.target.value)} placeholder="/tasks/{id}"/></label><label className="third-api-parameters">附加参数 JSON<textarea value={media.parameters} onChange={e=>updateMedia('parameters',e.target.value)} placeholder='{"duration": 5}'/></label></div></details>}
      {error&&<pre className="third-api-config-error" role="alert">{error} {error.includes('模型列表')?'可手动填写模型名称或编辑 data/models.json。':''}</pre>}
    </section>
    <section className="third-api-chat"><header><h2>对话与生成</h2><span>{running?running+' 个任务生成中':modes[config.kind]+'模式'}</span></header>
      <div className="third-api-workspace">
      <div className="third-api-left">
      <form className="third-api-compose" onSubmit={e=>{e.preventDefault();void send();}}><textarea aria-label="请输入生成内容" value={prompt} onChange={e=>setPrompt(e.target.value)} placeholder="输入提示词…" rows={4}/><div className="third-api-compose-bottom"><small>{unsupported?'该类型暂未接入生成。':'生成请求可能产生费用，文件保存在本机 output/。'}</small><button className="primary" disabled={busy||!ready||!prompt.trim()||!config.baseUrl||(!config.hasKey&&!key)||!config.model||Boolean(unsupported)}>开始生成</button></div></form>
      {viewedJob&&<section className="third-api-viewed-prompt" aria-label="当前结果对应的提示词">
        <div className="third-api-speaker">我 · {modes[viewedJob.kind]} <span>当前结果的提示词</span></div>
        <div className="third-api-prompt" key={viewedJob.id}>{viewedJob.prompt}</div>
      </section>}
      </div>
      <div className="third-api-feed" ref={feed} onScroll={followViewedResult} aria-label="生成记录">{!jobs.length?<div className="third-api-empty"><strong>输入提示词，开始生成</strong><span>文本、图片与视频结果将在这里显示。</span></div>:jobs.map(job=><article key={job.id} className="third-api-exchange" data-job-id={job.id}><div className="third-api-user"><span className="third-api-speaker">我 · {modes[job.kind]}</span><div className="third-api-prompt">{job.prompt}</div></div><div className="third-api-answer"><strong>{job.model}</strong><p>{job.status==='running'?job.stage:job.status==='success'?'生成完成':'生成失败'}</p>{job.text&&<pre className="third-api-result-text">{job.text}</pre>}{job.error&&<pre className="third-api-error-body">{job.error}</pre>}{job.files.map(f=><figure className="third-api-file" key={f.name}>{f.mime.startsWith('video/')?<video controls src={api+'/media/'+f.name}/>:<img alt="生成结果" src={api+'/media/'+f.name}/>}<figcaption><a href={api+'/media/'+f.name+'?download=1'} download>下载文件</a></figcaption></figure>)}</div></article>)}</div>
      </div>
    </section>
  </main>;
}
createRoot(document.getElementById('root')!).render(<App/>);
