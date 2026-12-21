import { createHash } from 'node:crypto';
import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import { request as httpsRequest } from 'node:https';
import { Readable } from 'node:stream';
import type { GenerationKind, MediaOptions, PublicConfig } from './types';

export type PrivateConfig = Omit<PublicConfig, 'hasKey'> & { apiKey: string };
type Json = Record<string, unknown>;
type Media = { url?: string; base64?: string };
type Reply = { value: Json; raw: string };
type Message = { role: 'user' | 'assistant'; content: string };
type Notify = (update: { stage: string; taskId?: string; progress?: number }) => void;
export type MediaResult = { buffer: Buffer; mime: string; extension: string };
const maxJson = 48 * 1024 * 1024;
const maxMedia = 256 * 1024 * 1024;
const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

const object = (value: unknown): Json => value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Json : {};
const str = (value: unknown) => typeof value === 'string' ? value : '';
const loops = new Set(['localhost', '127.0.0.1', '[::1]']);

export function normalizeBase(value: string) {
  let url: URL;
  try { url = new URL(value.trim()); } catch { throw new Error('请输入完整的 Base URL。'); }
  if (url.username || url.password || url.search || url.hash ||
      (url.protocol !== 'https:' && !(url.protocol === 'http:' && loops.has(url.hostname)))) {
    throw new Error('Base URL 必须使用 HTTPS，或使用本机 HTTP 测试地址。请勿在 URL 内填写 Key。');
  }
  return url.origin + (url.pathname.replace(/\/+$/, '').replace(/\/(?:chat\/completions|models|images\/generations|videos\/generations)$/, '') || '/v1');
}

export function endpoint(base: string, relative: string) {
  if (!relative.startsWith('/') || relative.startsWith('//') || relative.includes('\\') ||
      /[?#\r\n]/.test(relative) || relative.split('/').some(p => p === '..' || p === '.') ||
      /%2e|%2f|%5c/i.test(relative)) throw new Error('接口路径应为 Base URL 下的相对路径。');
  const result = new URL(base + relative);
  if (result.origin !== new URL(base).origin) throw new Error('接口路径超出已配置的服务地址。');
  return result.href;
}

export function redacted(text: string, key: string) {
  let result = text;
  if (key) {
    result = result.split(key).join('[API Key 已隐藏]');
    result = result.split(encodeURIComponent(key)).join('[API Key 已隐藏]');
  }
  return result;
}
function safeError(raw: string, key: string) {
  const value = redacted(raw, key).replace(/data:image\/[a-z0-9.+-]+;base64,[A-Za-z0-9+/=]+/gi,'[图片数据已隐藏]');
  return value.length > 48000 ? value.slice(0, 48000) + '\n[接口响应过长，以下省略]' : value;
}
async function readBytes(response: Response, limit: number) {
  if (Number(response.headers.get('content-length')) > limit) {
    await response.body?.cancel();
    throw new Error('接口返回文件超过本地单次读取上限。');
  }
  if (!response.body) return Buffer.alloc(0);
  const reader = response.body.getReader();
  const chunks: Buffer[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > limit) throw new Error('接口返回文件超过本地单次读取上限。');
      chunks.push(Buffer.from(value));
    }
    return Buffer.concat(chunks, size);
  } finally { await reader.cancel().catch(() => {}); reader.releaseLock(); }
}

async function request(config: PrivateConfig, route: string, body: Json | FormData | undefined,
    notify: Notify, retryInterval: number): Promise<Reply> {
  const url = endpoint(config.baseUrl, route);
  const headers: Record<string, string> = { Authorization: 'Bearer ' + config.apiKey, Accept: 'application/json' };
  if (body && !(body instanceof FormData)) headers['Content-Type'] = 'application/json';
  for (let attempt = 0; ; attempt++) {
    const response = await fetch(url, { method: body ? 'POST' : 'GET', headers,
      body: body ? (body instanceof FormData ? body : JSON.stringify(body)) : undefined,
      redirect: 'manual', signal: AbortSignal.timeout(body ? 180000 : 60000) });
    const raw = (await readBytes(response, maxJson)).toString('utf8');
    let value: Json;
    try { value = object(JSON.parse(raw)); }
    catch {
      if (!response.ok) throw new Error('HTTP ' + response.status + '\n' + safeError(raw, config.apiKey));
      throw new Error('接口预期返回 JSON，实际响应为\n' + safeError(raw, config.apiKey));
    }
    const error = object(value.error);
    const busy = response.status === 509 &&
      (error.code === 'resource_busy' || error.type === 'resource_busy') && !taskInfo(value).id;
    if (busy && attempt < 2) {
      const delay = retryInterval * (attempt + 1);
      notify({stage: '供应商暂时繁忙，' + Math.ceil(delay / 1000) + ' 秒后第 ' + (attempt + 1) + ' 次重试…'});
      await wait(delay);
      continue;
    }
    if (!response.ok) {
      const summary = busy ? '供应商暂时繁忙（已重试 2 次），请稍后再试。\n' : '';
      throw new Error('HTTP ' + response.status + '\n' + summary + safeError(raw, config.apiKey));
    }
    if (value.error || value.success === false ||
        (typeof value.code === 'number' && value.code !== 0 && value.code !== 200)) {
      throw new Error(safeError(raw, config.apiKey));
    }
    return { value, raw };
  }
}

function resultObjects(value: Json): Json[] {
  // Common task gateways wrap status and result in one of these objects.
  return [value, object(value.output), object(value.data), object(value.result), object(object(value.data).output), object(value.task), object(object(value.data).task)];
}
function taskInfo(reply: Json) {
  const objects = resultObjects(reply);
  const pick = (names: string[]) => {
    for (const o of objects) for (const name of names) if (o[name] !== undefined && o[name] !== null) return o[name];
  };
  const status = str(pick(['task_status','taskStatus','status','state'])).toUpperCase().replace(/[- ]/g, '_');
  const direct = pick(['task_id','taskId','job_id','jobId']);
  const generic = status ? pick(['id']) : object(reply.task).id ?? object(object(reply.data).task).id;
  const id = typeof (direct ?? generic) === 'number' ? String(direct ?? generic) : str(direct ?? generic);
  const rawProgress = pick(['progress','percent','percentage']);
  const p = typeof rawProgress === 'number' || typeof rawProgress === 'string' && /^\d+(\.\d+)?%?$/.test(rawProgress) ?
    Number(String(rawProgress).replace('%','')) : NaN;
  return { id, taskIdField: Boolean(direct), status, progress: Number.isFinite(p) ? Math.min(100, Math.max(0, p)) : undefined };
}

function mediaResults(value: unknown, kind: 'image' | 'video'): Media[] {
  const found: Media[] = [];
  const seen = new Set<string>();
  const add = (media: Media) => {
    const key = media.url ?? createHash('sha256').update(media.base64 ?? '').digest('hex');
    if (!seen.has(key)) { seen.add(key); found.push(media); }
  };
  const visit = (v: unknown, depth: number) => {
    if (depth > 8 || found.length >= 16) return;
    if (Array.isArray(v)) { v.forEach(x => visit(x, depth + 1)); return; }
    if (typeof v === 'string') {
      if (/^data:(image|video)\/[a-z0-9.+-]+;base64,/i.test(v)) add({ base64: v.slice(v.indexOf(',') + 1) });
      else if (/^https?:\/\//i.test(v)) add({ url: v });
      return;
    }
    const o = object(v);
    for (const field of ['b64_json','base64','image_base64','video_base64']) {
      if (typeof o[field] === 'string' && o[field]) {
        let value = o[field] as string;
        if (value.startsWith('data:')) value = value.slice(value.indexOf(',') + 1);
        add({ base64: value });
        return;
      }
    }
    for (const field of [kind + '_url', kind + 'Url',kind, 'url', kind + '_urls']) {
      if (o[field]) visit(o[field], depth + 1);
    }
    for (const field of ['data','output','result','results','items',kind + 's','choices','message','content','artifacts','files','task']) {
      if (o[field]) visit(o[field], depth + 1);
    }
  };
  visit(value, 0);
  return found.slice(0, 16);
}

function publicAddress(address: string) {
  const ip = address.toLowerCase();
  if (isIP(ip) === 4) {
    const [a,b,c] = ip.split('.').map(Number);
    return !(a === 0 || a === 10 || a === 127 || a >= 224 || a === 169 && b === 254 ||
      a === 172 && b >= 16 && b <= 31 || a === 192 && (b === 168 || b === 0 && (c === 0 || c === 2)) ||
      a === 100 && b >= 64 && b <= 127 || a === 198 && (b === 18 || b === 19 || b === 51 && c === 100) ||
      a === 203 && b === 0 && c === 113);
  }
  return isIP(ip) === 6 && /^[23][0-9a-f]{3}:/.test(ip) &&
    !/^(2001:(0{0,3}[0-9a-f]|0?db8):|2002:|3fff:)/.test(ip);
}
type MediaAddress = { address: string; family: number };
export async function resolveMediaAddresses(hostname: string) {
  const addresses = await lookup(hostname, {all:true});
  if(!addresses.length || addresses.some(entry=>!publicAddress(entry.address))) throw new Error('拒绝访问内部网络媒体地址。');
  return addresses;
}

async function validateMediaUrl(value: string, base: string) {
  const url = new URL(value);
  if (url.username || url.password || url.hash || !['http:', 'https:'].includes(url.protocol)) throw new Error('接口返回了无效媒体地址。');
  if (url.origin === new URL(base).origin) return {url};
  if (url.protocol !== 'https:' || loops.has(url.hostname)) throw new Error('返回的媒体地址不是可下载的 HTTPS 资源。');
  const addresses = await resolveMediaAddresses(url.hostname.replace(/^\[|\]$/g,''));
  return {url, addresses};
}

// Connect to the verified public address while retaining the original hostname
// for TLS certificate validation, SNI and the HTTP Host header.
export function fetchPublicMedia(url: URL, addresses: MediaAddress[]): Promise<Response> {
  return new Promise((resolve, reject) => {
    const req = httpsRequest(url, {
      agent: false, headers: {'Accept-Encoding': 'identity'},
      signal: AbortSignal.timeout(180000),
      lookup: (_hostname, options, callback) => {
        if (options.all) callback(null, addresses);
        else callback(null, addresses[0].address, addresses[0].family);
      },
    }, response => {
      const headers = new Headers();
      for (let i = 0; i < response.rawHeaders.length; i += 2) headers.append(response.rawHeaders[i], response.rawHeaders[i + 1]);
      const status = response.statusCode ?? 502;
      const body = [204,205,304].includes(status) ? null : Readable.toWeb(response) as ReadableStream<Uint8Array>;
      if (!body) response.resume();
      resolve(new Response(body, {status, headers}));
    });
    req.on('error', () => reject(new Error('媒体文件下载连接失败，请检查网络后重试。')));
    req.end();
  });
}

function mimeFromBytes(buffer: Buffer, kind: 'image' | 'video'): { mime: string; extension: string } {
  if (kind === 'image') {
    if (buffer.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]))) return { mime:'image/png',extension:'png' };
    if (buffer[0]===255 && buffer[1]===216 && buffer[2]===255) return { mime:'image/jpeg',extension:'jpg' };
    if (/^GIF8[79]a$/.test(buffer.subarray(0,6).toString('ascii'))) return { mime:'image/gif',extension:'gif' };
    if (buffer.toString('ascii',0,4)==='RIFF' && buffer.toString('ascii',8,12)==='WEBP') return { mime:'image/webp',extension:'webp' };
    if (buffer.toString('ascii',4,8)==='ftyp' && /^(avif|avis)$/.test(buffer.toString('ascii',8,12))) return { mime:'image/avif',extension:'avif' };
  } else {
    if (buffer.toString('ascii',4,8)==='ftyp') return { mime:'video/mp4',extension:'mp4' };
    if (buffer.subarray(0,4).equals(Buffer.from([26,69,223,163]))) return { mime:'video/webm',extension:'webm' };
  }
  throw new Error('返回内容与所选媒体类型不匹配，无法保存播放。');
}
async function download(config: PrivateConfig, candidate: Media, kind: 'image' | 'video', authorizedContent = false): Promise<MediaResult> {
  let buffer: Buffer | undefined;
  if (candidate.base64) {
    if (candidate.base64.length > maxMedia * 4 / 3 + 16 || !/^[A-Za-z0-9+/=\s]+$/.test(candidate.base64)) throw new Error('接口返回的 Base64 媒体无效或过大。');
    buffer = Buffer.from(candidate.base64, 'base64');
  } else if (candidate.url) {
    let target = await validateMediaUrl(candidate.url, config.baseUrl);
    for (let i = 0; i < 5; i++) {
      const {url, addresses} = target;
      const headers = authorizedContent && i===0 && url.origin===new URL(config.baseUrl).origin ? { Authorization: 'Bearer '+config.apiKey } : undefined;
      const r = addresses ? await fetchPublicMedia(url, addresses) :
        await fetch(url, { headers, redirect: 'manual', signal: AbortSignal.timeout(180000) });
      if (r.status>=300 && r.status<400 && r.headers.has('location')) {
        const next = new URL(r.headers.get('location')!, url);
        await r.body?.cancel();
        target = await validateMediaUrl(next.href,config.baseUrl);
        continue;
      }
      if (!r.ok) throw new Error('媒体下载 HTTP '+r.status+'\n'+safeError((await readBytes(r, maxJson)).toString('utf8'),config.apiKey));
      buffer = await readBytes(r,maxMedia);
      break;
    }
  }
  if (!buffer?.length) throw new Error('无法获取接口返回的媒体文件。');
  return { buffer, ...mimeFromBytes(buffer,kind) };
}

export function parseParameters(value: string): Json {
  if (!value.trim()) return {};
  let parsed: unknown;
  try { parsed = JSON.parse(value); } catch { throw new Error('附加参数必须为 JSON 对象。'); }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('附加参数必须为 JSON 对象。');
  const o = object(parsed);
  for (const key of ['model','prompt','messages','input','apiKey','api_key','key','authorization']) {
    if (Object.hasOwn(o,key)) throw new Error('附加参数不要重复填写模型、提示词、输入或凭证。');
  }
  return o;
}

export function validateVideoImage(value: unknown): string | undefined {
  if (value===undefined || value===null || value==='') return undefined;
  if (typeof value!=='string' || value.length>14*1024*1024) throw new Error('图片大小不能超过 10 MB。');
  const match=/^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/]+={0,2})$/.exec(value);
  if (!match) throw new Error('请选择 PNG、JPEG 或 WebP 图片。');
  const buffer=Buffer.from(match[2],'base64');
  if (buffer.length>10*1024*1024 || mimeFromBytes(buffer,'image').mime!==match[1]) throw new Error('图片格式或大小无效。');
  return value;
}

function mediaRequest(config: PrivateConfig, kind: 'image' | 'video', prompt: string, options: MediaOptions, image?: string) {
  const format = options.format === 'auto' ? 'standard' : options.format;
  const extra = parseParameters(options.parameters);
  if (image) throw new Error('图片输入需要按所用接口单独适配。');
  const route = options.submitPath || (kind === 'image' ? '/images/generations' : format === 'multipart' ? '/videos' : '/videos/generations');
  let body: Json | FormData;
  if (format === 'multipart') {
    const form = new FormData();
    form.set('model',config.model); form.set('prompt',prompt);
    for (const [key,value] of Object.entries(extra)) form.set(key,typeof value === 'string' ? value : JSON.stringify(value));
    body = form;
  } else if (format === 'input' || format === 'messages') {
    body = { model:config.model, input:format === 'input' ? {prompt} : {messages:[{role:'user',content:[{text:prompt}]}]}, parameters:extra };
  } else {
    body = { ...extra, model:config.model, prompt, ...(kind==='image' && extra.n===undefined ? {n:1} : {}) };
  }
  return { route, body, format };
}

const completed = new Set(['SUCCESS','SUCCEEDED','COMPLETE','COMPLETED','FINISHED','DONE','SUCCESSFUL']);
const failed = new Set(['FAIL','FAILED','FAILURE','ERROR','CANCELLED','CANCELED','EXPIRED','REJECTED']);
const running = new Set(['PENDING','QUEUED','RUNNING','PROCESSING','IN_PROGRESS','SUBMITTED','CREATED','WAITING','INITIALIZING']);

export async function generate(config: PrivateConfig, prompt: string, history: Message[], notify: Notify,
    saveMedia: (file: MediaResult) => Promise<void>, polling = { interval: 3000, timeout: 20*60*1000 }, image?: string) {
  if (config.kind === 'text') {
    const reply = await request(config, '/chat/completions', { model: config.model, messages: [...history,{role:'user',content:prompt}], stream:false }, notify, polling.interval);
    const first = object(Array.isArray(reply.value.choices) ? reply.value.choices[0] : undefined);
    const content = object(first.message).content ?? first.text ?? object(reply.value.output).text;
    const text = typeof content === 'string' ? content : Array.isArray(content) ? content.map(x => str(object(x).text)).join('\n') : '';
    if (!text.trim()) throw new Error('接口未返回回复正文。\n'+safeError(reply.raw,config.apiKey));
    return redacted(text,config.apiKey);
  }

  const kind = config.kind;
  const options = config.media[kind];
  const submission = mediaRequest(config,kind,prompt,options,image);
  notify({stage:'正在提交生成任务…'});
  let reply = await request(config,submission.route,submission.body,notify,polling.interval);
  let task = taskInfo(reply.value);
  const taskId = task.id;
  const deadline = Date.now()+polling.timeout;
  let useContent = false;
  while (true) {
    if (failed.has(task.status)) throw new Error(safeError(reply.raw,config.apiKey));
    const output = mediaResults(reply.value,kind);
    if (output.length && !running.has(task.status)) {
      notify({stage:'正在下载并保存文件…',taskId:taskId || undefined,progress:100});
      for (const item of output) await saveMedia(await download(config,item,kind));
      return '';
    }
    if (completed.has(task.status)) {
      if (kind==='video' && taskId && (submission.format==='multipart' || submission.route==='/videos')) { useContent=true; break; }
      throw new Error('任务完成，但接口没有返回媒体地址。\n'+safeError(reply.raw,config.apiKey));
    }
    if (!taskId) throw new Error('接口未返回可读取的媒体或异步任务编号。\n'+safeError(reply.raw,config.apiKey));
    notify({stage:task.status ? '服务状态 '+task.status : '等待生成…', taskId, progress:task.progress});
    if (Date.now()>=deadline) throw new Error('等待任务完成超时，请使用任务编号查询提供方状态。');
    const pollPath = options.statusPath || (submission.route==='/videos' && !task.taskIdField ? '/videos/{id}' : '/tasks/{id}');
    await wait(polling.interval);
    reply = await request(config,pollPath.replace('{id}',encodeURIComponent(taskId)),undefined,notify,polling.interval);
    const next = taskInfo(reply.value);
    task = { ...next, taskIdField: task.taskIdField };
  }
  if (useContent) {
    notify({stage:'正在下载并保存视频…',taskId,progress:100});
    await saveMedia(await download(config, {url:endpoint(config.baseUrl,'/videos/'+encodeURIComponent(taskId)+'/content')}, 'video', true));
  }
}
