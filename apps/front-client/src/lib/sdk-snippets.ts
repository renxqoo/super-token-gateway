export type SdkTab = {
  id: string
  label: string
  language: string
  code: string
}

export function generateSdkTabs(
  gatewayBaseUrl: string,
  model: string,
  operations: string[]
): SdkTab[] {
  const base = (gatewayBaseUrl || 'http://127.0.0.1:8080').replace(/\/+$/, '')
  const tabs: SdkTab[] = [
    {
      id: 'openai-ts',
      label: 'OpenAI SDK (TS)',
      language: 'typescript',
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
      id: 'responses',
      label: 'OpenAI Responses',
      language: 'typescript',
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
      label: 'Anthropic Claude SDK',
      language: 'typescript',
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
      label: 'Google Gemini SDK',
      language: 'typescript',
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
      label: 'Pi Coding Agent',
      language: 'json',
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
      label: 'cURL (Routing)',
      language: 'bash',
      code: `curl ${base}/v1/chat/completions \\
  -H "Authorization: Bearer $STG_API_KEY" \\
  -H "Content-Type: application/json" \\
  -d '{
    "model": "${model}:nitro",
    "models": ["${model}"],
    "provider": {"sort": "latency", "allow_fallbacks": true},
    "usage": {"include": true},
    "messages": [{"role": "user", "content": "Hello!"}]
  }'`,
    },
  ]

  if (operations.includes('images')) {
    tabs.push({
      id: 'images',
      label: 'Images',
      language: 'bash',
      code: `curl ${base}/v1/images/generations \\
  -H "Authorization: Bearer $STG_API_KEY" \\
  -H "Content-Type: application/json" \\
  -d '{"model": "${model}", "prompt": "A serene sunrise over alpine mountains"}'`,
    })
  }
  if (operations.includes('videos')) {
    tabs.push({
      id: 'videos',
      label: 'Videos',
      language: 'bash',
      code: `curl ${base}/v1/videos \\
  -H "Authorization: Bearer $STG_API_KEY" \\
  -H "Content-Type: application/json" \\
  -d '{"model": "${model}", "prompt": "Calm waves at golden hour", "ratio": "16:9"}'`,
    })
  }
  if (operations.includes('speech')) {
    tabs.push({
      id: 'speech',
      label: 'Speech TTS',
      language: 'bash',
      code: `curl ${base}/v1/audio/speech \\
  -H "Authorization: Bearer $STG_API_KEY" \\
  -H "Content-Type: application/json" \\
  -d '{"model": "${model}", "input": "Hello from Super Token Gateway"}' --output speech.mp3`,
    })
  }
  if (operations.includes('music')) {
    tabs.push({
      id: 'music',
      label: 'Music',
      language: 'bash',
      code: `curl ${base}/v1/music/generations \\
  -H "Authorization: Bearer $STG_API_KEY" \\
  -H "Content-Type: application/json" \\
  -d '{"model": "${model}", "prompt": "Upbeat ambient synthwave"}'`,
    })
  }
  if (operations.includes('embeddings')) {
    tabs.push({
      id: 'embeddings',
      label: 'Embeddings',
      language: 'bash',
      code: `curl ${base}/v1/embeddings \\
  -H "Authorization: Bearer $STG_API_KEY" \\
  -H "Content-Type: application/json" \\
  -d '{"model": "${model}", "input": "Super Token Gateway"}'`,
    })
  }
  if (operations.includes('rerank')) {
    tabs.push({
      id: 'rerank',
      label: 'Rerank',
      language: 'bash',
      code: `curl ${base}/v1/rerank \\
  -H "Authorization: Bearer $STG_API_KEY" \\
  -H "Content-Type: application/json" \\
  -d '{"model": "${model}", "query": "gateway routing", "documents": ["Multi-provider routing", "Static files"]}'`,
    })
  }
  return tabs
}
