import { type ModelCapability } from '@gateway/ai/values'

export const modelCapabilityLabels: Record<ModelCapability, string> = {
  text: '文本',
  image: '图像',
  audio: '音频',
  video: '视频',
  music: '音乐',
  embedding: '向量嵌入',
  rerank: '重排',
  moderation: '内容审核',
  files: '文件',
  batches: '批任务',
}
