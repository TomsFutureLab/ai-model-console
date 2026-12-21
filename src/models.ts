export const categories=['text','image','video','vision','audio','asr'] as const;
export type Category=typeof categories[number];
export const labels:Record<Category,string>={text:'文本',image:'图片',video:'视频',vision:'视觉理解',audio:'音频生成',asr:'语音识别'};
export type Model={id:string;category:Category;description:string;uncertain?:boolean};
export function classify(id:string):Category{
  if(/asr|speech.to.text|transcrib/i.test(id))return 'asr';
  if(/audio|tts|speech/i.test(id))return 'audio';
  if(/vision|visual|multimodal|vl/i.test(id))return 'vision';
  if(/video|t2v|i2v/i.test(id))return 'video';
  if(/image|t2i|i2i/i.test(id))return 'image';
  return 'text';
}
export function parseCatalog(value:unknown):Model[]{
  if(!Array.isArray(value))throw new Error('models.json 应为数组。');
  const seen=new Set<string>();
  return value.filter((x):x is Model=>Boolean(x && typeof x.id==='string' && x.id.length>0 && x.id.length<=200 &&
    categories.includes(x.category) && typeof x.description==='string' && !seen.has(x.id) && seen.add(x.id))).map(x=>({id:x.id,category:x.category,description:x.description,uncertain:Boolean(x.uncertain)}));
}
