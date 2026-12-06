import { publicInferencePaths } from '@gateway/contracts/public-inference'

export type SdkTab = {
  id: string
  label: string
  code: string
}

export function generateSdkTabs(
  gatewayBaseUrl: string,
  model: string,
  operations: string[]
): SdkTab[] {
  const base = (gatewayBaseUrl || 'http://127.0.0.1:8080').replace(/\/+$/, '')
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
  messages: [{ role: "user", content: "Hello from Claude SDK!" }],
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
  contents: "Hello from Gemini SDK!",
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
      code: `curl ${base}${publicInferencePaths.chat} \\
  -H "Authorization: Bearer $STG_API_KEY" \\
  -H "Content-Type: application/json" \\
  -d '{
    "model": "${model}:nitro",
    "models": ["${model}"],
    "provider": {"sort": "throughput", "allow_fallbacks": true},
    "usage": {"include": true},
    "messages": [{"role": "user", "content": "Hello!"}]
  }'`,
    },
  ]

  if (operations.includes('images')) {
    tabs.push({
      id: 'images',
      operation: 'images',
      label: 'Images',
      code: `curl ${base}${publicInferencePaths.images} \\
  -H "Authorization: Bearer $STG_API_KEY" \\
  -H "Content-Type: application/json" \\
  -d '{"model": "${model}", "prompt": "A serene sunrise over alpine mountains"}'`,
    })
  }
  if (operations.includes('videos')) {
    tabs.push({
      id: 'videos',
      operation: 'videos',
      label: 'Videos',
      code: `curl ${base}${publicInferencePaths.videos} \\
  -H "Authorization: Bearer $STG_API_KEY" \\
  -H "Content-Type: application/json" \\
  -d '{"model": "${model}", "prompt": "Calm waves at golden hour", "ratio": "16:9"}'`,
    })
  }
  if (operations.includes('speech')) {
    tabs.push({
      id: 'speech',
      operation: 'speech',
      label: 'Speech TTS',
      code: `curl ${base}${publicInferencePaths.speech} \\
  -H "Authorization: Bearer $STG_API_KEY" \\
  -H "Content-Type: application/json" \\
  -d '{"model": "${model}", "input": "Hello from Super Token Gateway"}' --output speech.mp3`,
    })
  }
  if (operations.includes('music')) {
    tabs.push({
      id: 'music',
      operation: 'music',
      label: 'Music',
      code: `curl ${base}${publicInferencePaths.music} \\
  -H "Authorization: Bearer $STG_API_KEY" \\
  -H "Content-Type: application/json" \\
  -d '{"model": "${model}", "prompt": "Upbeat ambient synthwave"}'`,
    })
  }
  if (operations.includes('embeddings')) {
    tabs.push({
      id: 'embeddings',
      operation: 'embeddings',
      label: 'Embeddings',
      code: `curl ${base}${publicInferencePaths.embeddings} \\
  -H "Authorization: Bearer $STG_API_KEY" \\
  -H "Content-Type: application/json" \\
  -d '{"model": "${model}", "input": "Super Token Gateway"}'`,
    })
  }
  if (operations.includes('rerank')) {
    tabs.push({
      id: 'rerank',
      operation: 'rerank',
      label: 'Rerank',
      code: `curl ${base}${publicInferencePaths.rerank} \\
  -H "Authorization: Bearer $STG_API_KEY" \\
  -H "Content-Type: application/json" \\
  -d '{"model": "${model}", "query": "gateway routing", "documents": ["Multi-provider routing", "Static files"]}'`,
    })
  }
  return tabs.filter((tab) => operations.includes(tab.operation))
}
