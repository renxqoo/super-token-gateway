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
      label: 'OpenAI TS',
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
      operation: 'messages',
      label: 'Anthropic SDK',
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
      operation: 'gemini',
      label: 'Google Gemini',
      code: `curl "${base}/v1beta/models/${encodeURIComponent(model)}:generateContent" \\
  -H "x-goog-api-key: $STG_API_KEY" \\
  -H "Content-Type: application/json" \\
  -d '{
    "contents": [{"role": "user", "parts": [{"text": "Hello Gemini protocol!"}]}]
  }'`,
    },
    {
      id: 'curl',
      operation: 'chat',
      label: 'cURL (Routing)',
      code: `curl ${base}/v1/chat/completions \\
  -H "Authorization: Bearer $STG_API_KEY" \\
  -H "Content-Type: application/json" \\
  -d '{
    "model": "${model}:nitro",
    "models": ["${model}"],
    "provider": {"sort": "throughput", "allow_fallbacks": true},
    "messages": [{"role": "user", "content": "Hello!"}]
  }'`,
    },
  ]

  if (operations.includes('embeddings')) {
    tabs.push({
      id: 'embeddings',
      operation: 'embeddings',
      label: 'Embeddings',
      code: `curl ${base}/v1/embeddings \\
  -H "Authorization: Bearer $STG_API_KEY" \\
  -H "Content-Type: application/json" \\
  -d '{"model": "${model}", "input": "Super Token Gateway"}'`,
    })
  }
  return tabs.filter((tab) => operations.includes(tab.operation))
}
