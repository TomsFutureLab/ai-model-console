export type GenerationKind = 'text' | 'image' | 'video';
export type MediaFormat = 'auto' | 'standard' | 'input' | 'messages' | 'multipart';
export type MediaOptions = {
  format: MediaFormat;
  submitPath: string;
  statusPath: string;
  parameters: string;
};
export type PublicConfig = {
  baseUrl: string;
  model: string;
  kind: GenerationKind;
  hasKey: boolean;
  media: Record<'image' | 'video', MediaOptions>;
};

export const defaultConfig: PublicConfig = {
  baseUrl: '',
  model: '',
  kind: 'text',
  hasKey: false,
  media: {
    image: { format: 'auto', submitPath: '', statusPath: '', parameters: '' },
    video: { format: 'auto', submitPath: '', statusPath: '', parameters: '' },
  },
};
export const modes: Record<GenerationKind, string> = { text: '文本', image: '图片', video: '视频' };
export type GenerationJob = {
  id: string;
  kind: GenerationKind;
  model: string;
  prompt: string;
  startedAt: number;
  elapsedMs: number;
  status: 'running' | 'success' | 'failed';
  stage: string;
  progress?: number;
  taskId?: string;
  text?: string;
  files: { name: string; mime: string; size: number }[];
  error?: string;
};
