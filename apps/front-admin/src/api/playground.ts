import { type PlaygroundRequest } from '@gateway/ai/playground'
import { http } from './client'

export const playgroundApi = {
  runPlayground: (body: PlaygroundRequest, signal: AbortSignal) => {
    const apiKey = body.api_key?.trim()
    if (!apiKey) {
      return Promise.reject(new Error('请填写用于测试的推理 API Key'))
    }
    return http.postPlayground(
      '/playground/completions',
      { ...body, api_key: apiKey },
      signal
    )
  },
}
