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
      label: 'OpenAI TS',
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
      id: 'openai-py',
      label: 'OpenAI Python',
      language: 'python',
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
      label: 'OpenAI Responses',
      language: 'bash',
      code: `curl ${base}/v1/responses \\
  -H "Authorization: Bearer $STG_API_KEY" \\
  -H "Content-Type: application/json" \\
  -d '{
    "model": "${model}",
    "input": "Explain how multi-protocol routing works."
  }'`,
    },
    {
      id: 'anthropic',
      label: 'Anthropic SDK',
      language: 'python',
      code: `import os
import anthropic

client = anthropic.Anthropic(
    base_url="${base}",
    api_key=os.environ["STG_API_KEY"],
)

msg = client.messages.create(
    model="${model}",
    max_tokens=1024,
    messages=[{"role": "user", "content": "Hello from Anthropic SDK!"}],
)
print(msg.content[0].text)`,
    },
    {
      id: 'gemini',
      label: 'Google Gemini',
      language: 'bash',
      code: `curl "${base}/v1beta/models/${encodeURIComponent(model)}:generateContent" \\
  -H "x-goog-api-key: $STG_API_KEY" \\
  -H "Content-Type: application/json" \\
  -d '{
    "contents": [{"role": "user", "parts": [{"text": "Hello Gemini protocol!"}]}]
  }'`,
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
    "messages": [{"role": "user", "content": "Hello!"}]
  }'`,
    },
  ]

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
  return tabs
}
