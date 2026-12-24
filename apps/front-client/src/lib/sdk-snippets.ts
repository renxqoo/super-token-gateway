import { buildPlaygroundCurl } from '@gateway/ai/playground'
import {
  publicApiKeyHeaders,
  publicInferencePath,
} from '@gateway/contracts/public-inference'

export type SdkTab = {
  id: string
  label: string
  code: string
}

export function generateSdkTabs(
  gatewayBaseUrl: string,
  model: string,
  operations: string[],
  options?: { embeddingModel?: string }
): SdkTab[] {
  const base = (gatewayBaseUrl || 'http://127.0.0.1:8080').replace(/\/+$/, '')
  const curlFor = (
    operation:
      | 'chat'
      | 'images'
      | 'videos'
      | 'speech'
      | 'music'
      | 'embeddings'
      | 'rerank',
    body: Record<string, unknown>,
    outputFile?: string,
    targetModel = model
  ) =>
    buildPlaygroundCurl({
      url: `${base}${publicInferencePath(operation, targetModel, false)}`,
      authHeaders: publicApiKeyHeaders(operation, '$STG_API_KEY'),
      operation,
      model: targetModel,
      body,
      ...(outputFile ? { outputFile } : {}),
    })
  const tabs: (SdkTab & { operation: string })[] = [
    {
      id: 'openai-ts',
      operation: 'chat',
      label: 'OpenAI SDK (TS)',
      code: `import OpenAI from "openai";

const client = new OpenAI({
  baseURL: "${base}/v1",
  apiKey: process.env.STG_API_KEY,
});

const completion = await client.chat.completions.create({
  model: "${model}",
  messages: [{ role: "user", content: "Hello!" }],
  stream: true,
});

for await (const chunk of completion) {
  process.stdout.write(chunk.choices[0]?.delta?.content ?? "");
}`,
    },
    {
      id: 'openai-py',
      operation: 'chat',
      label: 'OpenAI Python',
      code: `import os
from openai import OpenAI

client = OpenAI(
    base_url="${base}/v1",
    api_key=os.environ["STG_API_KEY"],
)

response = client.chat.completions.create(
    model="${model}",
    messages=[{"role": "user", "content": "Hello!"}],
)
print(response.choices[0].message.content)`,
    },
    {
      id: 'responses',
      operation: 'responses',
      label: 'OpenAI Responses',
      code: `import OpenAI from "openai";

const client = new OpenAI({
  baseURL: "${base}/v1",
  apiKey: process.env.STG_API_KEY,
});

const res = await client.responses.create({
  model: "${model}",
  input: "Explain how multi-protocol routing works.",
});
console.log(res.output_text);`,
    },
    {
      id: 'anthropic-ts',
      operation: 'messages',
      label: 'Anthropic Claude SDK',
      code: `import Anthropic from "@anthropic-ai/sdk";

const client = new Anthropic({
  baseURL: "${base}",
  apiKey: process.env.STG_API_KEY,
});

const msg = await client.messages.create({
  model: "${model}",
  max_tokens: 1024,
  messages: [{ role: "user", content: "Hello!" }],
});
console.log(msg.content);`,
    },
    {
      id: 'gemini-ts',
      operation: 'gemini',
      label: 'Google Gemini SDK',
      code: `import { GoogleGenAI } from "@google/genai";

const ai = new GoogleGenAI({
  apiKey: process.env.STG_API_KEY,
  httpOptions: { baseUrl: "${base}" },
});

const res = await ai.models.generateContent({
  model: "${model}",
  contents: "Hello!",
});
console.log(res.text);`,
    },
    {
      id: 'pi-agent',
      operation: 'chat',
      label: 'Pi Coding Agent',
      code: JSON.stringify(
        {
          providers: {
            'super-token-gateway': {
              baseUrl: `${base}/v1`,
              api: 'openai-completions',
              apiKey: 'STG_API_KEY',
              models: [{ id: model, reasoning: true }],
            },
          },
        },
        null,
        2
      ),
    },
    {
      id: 'curl',
      operation: 'chat',
      label: 'cURL (Routing)',
      code: curlFor('chat', {
        model: `${model}:nitro`,
        models: [model],
        provider: { sort: 'throughput', allow_fallbacks: true },
        usage: { include: true },
        messages: [{ role: 'user', content: 'Hello!' }],
      }),
    },
  ]

  if (operations.includes('images')) {
    tabs.push({
      id: 'images',
      operation: 'images',
      label: 'Images',
      code: curlFor('images', {
        model,
        prompt: 'A serene sunrise over alpine mountains',
      }),
    })
  }
  if (operations.includes('videos')) {
    tabs.push({
      id: 'videos',
      operation: 'videos',
      label: 'Videos',
      code: curlFor('videos', {
        model,
        prompt: 'Calm waves at golden hour',
        ratio: '16:9',
      }),
    })
  }
  if (operations.includes('speech')) {
    tabs.push({
      id: 'speech',
      operation: 'speech',
      label: 'Speech TTS',
      code: curlFor(
        'speech',
        {
          model,
          input: 'Hello from Super Token Gateway',
        },
        'speech.mp3'
      ),
    })
  }
  if (operations.includes('music')) {
    tabs.push({
      id: 'music',
      operation: 'music',
      label: 'Music',
      code: curlFor('music', {
        model,
        prompt: 'Upbeat ambient synthwave',
      }),
    })
  }
  if (operations.includes('embeddings')) {
    const embeddingModel = options?.embeddingModel ?? model
    tabs.push({
      id: 'embeddings',
      operation: 'embeddings',
      label: 'Embeddings',
      code: curlFor(
        'embeddings',
        {
          model: embeddingModel,
          input: 'Super Token Gateway',
        },
        undefined,
        embeddingModel
      ),
    })
  }
  if (operations.includes('rerank')) {
    tabs.push({
      id: 'rerank',
      operation: 'rerank',
      label: 'Rerank',
      code: curlFor('rerank', {
        model,
        query: 'gateway routing',
        documents: ['Multi-provider routing', 'Static files'],
      }),
    })
  }
  return tabs.filter((tab) => operations.includes(tab.operation))
}
