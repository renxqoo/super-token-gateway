import { type Operation } from '@gateway/ai/values'

export const localizedOperationLabels: Record<Operation, string> = {
  chat: '文本对话 (chat)',
  responses: 'Responses 接口 (responses)',
  messages: 'Messages 接口 (messages)',
  gemini: 'Gemini 接口 (gemini)',
  completions: '文本补全 (completions)',
  embeddings: '向量嵌入 (embeddings)',
  images: '图像生成 (images)',
  image_edits: '图像编辑 (image_edits)',
  speech: '语音合成 (speech)',
  transcription: '语音转文字 (transcription)',
  translation: '语音翻译 (translation)',
  files: '文件管理 (files)',
  batches: '批处理 (batches)',
  videos: '视频生成 (videos)',
  music: '音乐生成 (music)',
  rerank: '重排序 (rerank)',
  moderations: '内容审核 (moderations)',
}

export function formatOperationLabel(operation: string): string {
  if (operation === '*') return '通用 (*)'
  return Object.hasOwn(localizedOperationLabels, operation)
    ? localizedOperationLabels[operation as Operation]
    : operation
}
