import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Plugin } from 'vite';
import { defaultConfig, type GenerationJob, type GenerationKind, type MediaOptions, type PublicConfig } from './types';
import { categories, classify, parseCatalog } from './models';
import { generate, normalizeBase, endpoint, redacted, parseParameters, type PrivateConfig } from './client';

type Settings = { configFile: string; outputDir: string;  polling?: { interval: number; timeout: number } };
type InternalJob = GenerationJob & { provider: string; finishedAt?: number };
const mediaName = /^(?:image|video)-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}-\d+\.(png|jpg|gif|webp|avif|mp4|webm)$/;
const mediaTypes: Record<string,string> = { png:'image/png',jpg:'image/jpeg',gif:'image/gif',webp:'image/webp',avif:'image/avif',mp4:'video/mp4',webm:'video/webm' };
const isKind = (v: unknown): v is GenerationKind => v==='text'||v==='image'||v==='video';
type Dict = Record<string, unknown>;
const dict = (v: unknown): Dict => v && typeof v==='object' && !Array.isArray(v) ? v as Dict : {};
const string = (value: unknown, max: number, label: string) => {
  if (typeof value !== 'string' || value.length > max) throw new Error(label+'格式无效或过长。');
  return value.trim();
};

function validateOptions(value: unknown, base: string): MediaOptions {
  const o=dict(value);
  const format=o.format;
  if (format!=='auto' && format!=='standard' && format!=='input' && format!=='messages' && format!=='multipart') throw new Error('接口请求格式无效。');
  const submitPath=string(o.submitPath,300,'提交路径');
  const statusPath=string(o.statusPath,300,'查询路径');
  const parameters=string(o.parameters,12000,'附加参数');
  if (submitPath) endpoint(base,submitPath);
  if (statusPath) {
    if (statusPath.split('{id}').length!==2) throw new Error('查询路径必须含一个 {id} 占位符。');
    endpoint(base,statusPath.replace('{id}','test-id'));
  }
  parseParameters(parameters);
  return {format,submitPath,statusPath,parameters};
}

function validateConfig(value: unknown, existing: PrivateConfig): PrivateConfig {
  const form=dict(value);
  const kind=form.kind;
  if(!isKind(kind)) throw new Error('请选择生成类型。');
  const input=string(form.baseUrl,1000,'接口链接');
  const baseUrl=input?normalizeBase(input):'';
  const model=string(form.model,200,'模型名称');
  if (/[\r\n]/.test(model)) throw new Error('请输入模型名称。');
  const supplied=string(form.apiKey ?? '',8192,'API Key');
  if (/[\r\n\0]/.test(supplied) || supplied && /[^\x21-\x7e]/.test(supplied)) throw new Error('API Key 格式无效。');
  if (!supplied && existing.apiKey && existing.baseUrl!==baseUrl) {
    throw new Error('服务地址已更换，请填写新服务对应的 API Key。');
  }
  const apiKey=supplied || existing.apiKey;
  if(apiKey && !baseUrl) throw new Error('请先填写接口链接。');
  const media=dict(form.media);
  return {baseUrl,model,kind,apiKey,media:{
    image:validateOptions(media.image ?? existing.media.image,baseUrl),
    video:validateOptions(media.video ?? existing.media.video,baseUrl),
  }};
}

function privateDefaults(baseUrl = ''): PrivateConfig {
  const {hasKey: _hasKey, ...rest}=defaultConfig;
  return {...rest,baseUrl,apiKey:''};
}
function publicConfig(config: PrivateConfig): PublicConfig {
  const {apiKey,...rest}=config;
  return {...rest,hasKey:Boolean(apiKey)};
}

function readSavedConfig(file: string): PrivateConfig | null {
  let stat: fs.Stats;
  try { stat=fs.lstatSync(file); }
  catch(error) { if ((error as NodeJS.ErrnoException).code==='ENOENT') return null; throw error; }
  if (!stat.isFile() || fs.realpathSync(file)!==file || stat.size>128*1024 || (stat.mode&0o077)!==0) throw new Error('本机配置文件路径或权限异常。');
  const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);
  try {
    const value=JSON.parse(fs.readFileSync(fd,'utf8'));
    return validateConfig(value, privateDefaults());
  } catch { throw new Error('本机配置文件无法读取，请检查配置文件。'); }
  finally { fs.closeSync(fd); }
}

function ensureDirectory(dir: string) {
  fs.mkdirSync(dir,{recursive:true,mode:0o700});
  if(fs.realpathSync(dir)!==dir || !fs.statSync(dir).isDirectory()) throw new Error('本地存储目录不可用。');
}
function saveConfig(file: string, config: PrivateConfig) {
  ensureDirectory(path.dirname(file));
  const temp=path.join(path.dirname(file),'.third-party-'+randomUUID()+'.tmp');
  try {
    fs.writeFileSync(temp,JSON.stringify(config,null,2)+'\n',{mode:0o600,flag:'wx'});
    fs.renameSync(temp,file);
  } finally {
    if (fs.existsSync(temp)) fs.unlinkSync(temp);
  }
}

async function readJson(req: IncomingMessage, maxLength=128*1024) {
  if (!(req.headers['content-type'] || '').toLowerCase().startsWith('application/json')) throw new Error('请求必须使用 JSON。');
  let length=0;
  const chunks: Buffer[]=[];
  for await (const chunk of req) {
    length+=chunk.length;
    if (length>maxLength) throw new Error('请求内容过长。');
    chunks.push(Buffer.from(chunk));
  }
  try { return dict(JSON.parse(Buffer.concat(chunks).toString('utf8'))); }
  catch { throw new Error('JSON 请求无效。'); }
}

function serveFile(req: IncomingMessage,res: ServerResponse,settings:Settings,name:string,download:boolean) {
  const match=mediaName.exec(name);
  if (!match) { res.statusCode=404;return res.end(); }
  const file=path.join(settings.outputDir,name);
  let fd: number;
  let size: number;
  try {
    if (fs.realpathSync(file)!==file) throw new Error();
    fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);
    const stat=fs.fstatSync(fd);
    if(!stat.isFile() || !stat.size){fs.closeSync(fd);throw new Error();}
    size=stat.size;
  } catch { res.statusCode=404;return res.end(); }
  let start=0,end=size-1;
  res.setHeader('Content-Type',mediaTypes[match[1]]);
  res.setHeader('Accept-Ranges','bytes');
  res.setHeader('Content-Disposition',(download?'attachment':'inline')+'; filename="'+name+'"');
  if(req.headers.range) {
    const range=/^bytes=(\d*)-(\d*)$/.exec(req.headers.range);
    if (range && (range[1] || range[2])) {
      start=range[1]?Number(range[1]):Math.max(0,size-Number(range[2]));
      end=range[1]&&range[2]?Math.min(size-1,Number(range[2])):size-1;
    } else start=size;
    if (start<0 || end<start || start>=size || !Number.isSafeInteger(start) || !Number.isSafeInteger(end)) {
      fs.closeSync(fd);res.setHeader('Content-Range','bytes */'+size);res.statusCode=416;return res.end();
    }
    res.statusCode=206;res.setHeader('Content-Range',`bytes ${start}-${end}/${size}`);
  }
  res.setHeader('Content-Length',end-start+1);
  if(req.method==='HEAD'){fs.closeSync(fd);return res.end();}
  const stream=fs.createReadStream(file,{fd,start,end,autoClose:true});
  res.on('close',()=>stream.destroy());
  stream.on('error',()=>res.destroy());
  stream.pipe(res);
}

export function thirdPartyApiPlugin(overrides?: Partial<Settings>): Plugin {
  const settings:Settings = {
    configFile:path.resolve('config.json'),
    outputDir:path.resolve('output'),
    ...overrides,
  };
  const currentConfig=()=>readSavedConfig(settings.configFile) ?? privateDefaults();
  const catalogFile=path.resolve('data/models.json');
  const discoveredFile=path.resolve('discovered-models.json');
  const jobs = new Map<string, InternalJob>();
  let configQueue = Promise.resolve();
  function snapshot(job:InternalJob): GenerationJob {
    const {provider:_provider,finishedAt,...rest}=job;
    return {...rest,elapsedMs:(finishedAt ?? Date.now())-job.startedAt};
  }

  async function execute(job:InternalJob,config:PrivateConfig,image?:string) {
    try {
      const history = job.kind==='text' ? [...jobs.values()].filter(j=>j.id!==job.id && j.status==='success' && j.kind==='text' &&
        j.provider===config.baseUrl && j.model===job.model && j.startedAt<=job.startedAt).slice(-10)
        .flatMap(j=>[{role:'user' as const,content:j.prompt},{role:'assistant' as const,content:j.text ?? ''}]) : [];
      const reply=await generate(config,job.prompt,history,update=>{
        Object.assign(job,update,{stage:redacted(update.stage,config.apiKey)});
        if (update.taskId) job.taskId=redacted(update.taskId,config.apiKey);
      },async file=>{
        ensureDirectory(settings.outputDir);
        const name=job.kind+'-'+job.id+'-'+(job.files.length+1)+'.'+file.extension;
        const target=path.join(settings.outputDir,name);
        const temp=target+'.part';
        try {
          await fs.promises.writeFile(temp,file.buffer,{mode:0o600,flag:'wx'});
          await fs.promises.rename(temp,target);
        } finally { await fs.promises.unlink(temp).catch(error=>{if(error.code!=='ENOENT')throw error;}); }
        job.files.push({name,mime:file.mime,size:file.buffer.length});
      },settings.polling,image);
      job.text=reply;
      job.status='success';
      job.stage='生成完成';
      job.progress=100;
    } catch(error) {
      job.status='failed';
      job.stage='生成失败';
      const e=error instanceof Error?error:new Error(String(error));
      const cause=e.cause instanceof Error ? '\n'+e.cause.message : '';
      job.error=redacted(e.message+cause,config.apiKey).slice(0,50000);
    } finally { job.finishedAt=Date.now(); }
  }

  return {name:'third-party-api',configureServer(server){
    server.middlewares.use('/api/third-party-api',async(req,res)=>{
      res.removeHeader('Access-Control-Allow-Origin');
      res.setHeader('Cache-Control','private, no-store, max-age=0');
      res.setHeader('Referrer-Policy','no-referrer');
      res.setHeader('X-Content-Type-Options','nosniff');
      res.setHeader('Cross-Origin-Resource-Policy','same-origin');
      const json=(value:unknown,status=200)=>{
        res.statusCode=status;res.setHeader('Content-Type','application/json; charset=utf-8');res.end(JSON.stringify(value));
      };
      const host=req.headers.host || '';
      const origin='http://'+host;
      const site=req.headers['sec-fetch-site'];
      if (!/^(127\.0\.0\.1|localhost|\[::1\]):\d+$/.test(host) ||
        site && site!=='same-origin' && site!=='none' ||
        req.headers.origin && req.headers.origin!==origin ||
        req.method==='POST' && req.headers.origin!==origin) return json({error:'仅允许本机同源页面访问。'},403);

      let secret='';
      try {
        const url=new URL(req.url || '/',origin);
        const route=url.pathname;
        if ((req.method==='GET'||req.method==='HEAD') && route.startsWith('/media/')) {
          return serveFile(req,res,settings,route.slice('/media/'.length),url.searchParams.get('download')==='1');
        }
        if(req.method==='GET' && route==='/jobs') return json({jobs:[...jobs.values()].map(snapshot)});
        if(req.method==='GET' && route==='/config') return json({config:publicConfig(currentConfig()),outputDir:"output/"});
        if(req.method==='POST' && route==='/config') {
          const body=await readJson(req);
          secret=typeof body.apiKey==='string'?body.apiKey.trim():'';
          const operation=configQueue.then(()=>{
            const previous=currentConfig();
            const config=validateConfig(body,previous);
            saveConfig(settings.configFile,config);
            return publicConfig(config);
          });
          configQueue=operation.then(()=>{},()=>{});
          return json({config:await operation,outputDir:"output/"});
        }
        if(req.method==='GET' && route==='/models') {
          const local=parseCatalog(JSON.parse(fs.readFileSync(catalogFile,'utf8')));
          let discovered: ReturnType<typeof parseCatalog>=[];
          try {
            const saved=dict(JSON.parse(fs.readFileSync(discoveredFile,'utf8')));
            if(saved.baseUrl===currentConfig().baseUrl) discovered=parseCatalog(saved.models);
          } catch {}
          return json({models:[...local,...discovered.filter(m=>!local.some(x=>x.id===m.id))]});
        }
        if(req.method==='POST' && route==='/model-category') {
          const body=await readJson(req);
          if(typeof body.id!=='string' || !categories.includes(body.category as typeof categories[number])) throw new Error('分类无效。');
          const saved=dict(JSON.parse(fs.readFileSync(discoveredFile,'utf8')));
          if(saved.baseUrl!==currentConfig().baseUrl) throw new Error('请重新拉取模型列表。');
          const models=parseCatalog(saved.models).map(m=>m.id===body.id?{...m,category:body.category,uncertain:true}:m);
          const temp=discoveredFile+'.'+randomUUID()+'.tmp';
          try {fs.writeFileSync(temp,JSON.stringify({...saved,models},null,2),{mode:0o600,flag:'wx'});fs.renameSync(temp,discoveredFile);} finally {if(fs.existsSync(temp)) fs.unlinkSync(temp);}
          return json({ok:true});
        }
        if(req.method==='POST' && route==='/discover') {
          const body=await readJson(req);
          secret=typeof body.apiKey==='string'?body.apiKey:'';
          const operation=configQueue.then(async()=>{
            const config=validateConfig(body,currentConfig());
            if(!config.baseUrl || !config.apiKey) throw new Error('请填写接口链接和 API Key。');
            const response=await fetch(endpoint(config.baseUrl,'/models'),{headers:{Authorization:'Bearer '+config.apiKey,Accept:'application/json'},redirect:'error',signal:AbortSignal.timeout(15000)});
            if(!response.ok) throw new Error('模型列表接口返回 HTTP '+response.status+'。可手动填模型名或编辑 models.json。');
            const payload=dict(await response.json());
            if(!Array.isArray(payload.data)) throw new Error('模型列表格式不兼容。可手动填模型名或编辑 models.json。');
            const models=parseCatalog(payload.data.map((entry:unknown)=>{
              const id=dict(entry).id;
              return typeof id==='string'?{id,category:classify(id),description:'自动发现，类型待确认',uncertain:true}:null;
            }).filter(Boolean));
            if(!models.length) throw new Error('没有拉取到模型。可手动填写或编辑 models.json。');
            saveConfig(settings.configFile,config);
            const temp=discoveredFile+'.'+randomUUID()+'.tmp';
            try {fs.writeFileSync(temp,JSON.stringify({baseUrl:config.baseUrl,models},null,2),{mode:0o600,flag:'wx'});fs.renameSync(temp,discoveredFile);} finally {if(fs.existsSync(temp)) fs.unlinkSync(temp);}
            return {config:publicConfig(config),models};
          });
          configQueue=operation.then(()=>{},()=>{});
          return json(await operation);
        }
        if(req.method==='POST' && route==='/generate') {
          const body=await readJson(req,16*1024*1024);
          await configQueue;
          const config=currentConfig();
          secret=config.apiKey;
          if (!secret) return json({error:'请先填写并保存 API Key。'},400);
          const prompt=string(body.prompt,20000,'提示词');
          if (!prompt) return json({error:'请输入生成内容。'},400);
          if (prompt.includes(secret)) return json({error:'提示词中包含已保存的 API Key，请移除后再发送。'},400);
          if(!config.baseUrl || !config.model) return json({error:'请先填写接口链接和模型名称。'},400);
          const image=undefined;
          if (body.model!==config.model || body.kind!==config.kind || body.baseUrl!==config.baseUrl) return json({error:'配置已变化，请重新保存后发送。'},409);
          if ([...jobs.values()].filter(j=>j.status==='running').length>=3) return json({error:'当前已有3个生成任务，请等待完成。'},429);
          const job:InternalJob={id:randomUUID(),kind:config.kind,model:config.model,prompt,provider:config.baseUrl,
            startedAt:Date.now(),elapsedMs:0,status:'running',stage:'正在调用接口…',files:[]};
          jobs.set(job.id,job);
          void execute(job,config,image);
          return json({job:snapshot(job)},202);
        }
        return json({error:'接口不存在。'},404);
      }catch(error){
        if (res.headersSent) return res.destroy();
        const message=error instanceof Error ? error.message : '请求失败。';
        return json({error:redacted(message,secret)},400);
      }
    });
  }};
}
