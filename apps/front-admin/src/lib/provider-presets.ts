export type ProviderCategory =
  | 'global_frontier'
  | 'cloud_enterprise'
  | 'china_frontier'
  | 'inference_cloud'
  | 'generic'

export type ProviderPresetSummary = {
  key: string
  display_name: string
  category: ProviderCategory
  version?: string
  description: string
  default_base_url: string
}

export const PROVIDER_CATEGORY_LABELS: Record<ProviderCategory, string> = {
  global_frontier: '国际前沿模型',
  cloud_enterprise: '企业云平台',
  china_frontier: '中国主流厂商',
  inference_cloud: '高速推理与聚合云',
  generic: '通用 / 本地部署',
}

export const BUILTIN_PROVIDER_PRESETS: readonly ProviderPresetSummary[] = [
  {
    key: 'openai',
    display_name: 'OpenAI',
    category: 'global_frontier',
    default_base_url: 'https://api.openai.com',
    description: 'OpenAI 官方接口（Chat / Responses / Images / Audio）',
  },
  {
    key: 'anthropic',
    display_name: 'Anthropic',
    category: 'global_frontier',
    default_base_url: 'https://api.anthropic.com',
    description: 'Anthropic Claude Messages 接口',
  },
  {
    key: 'gemini',
    display_name: 'Google Gemini',
    category: 'global_frontier',
    default_base_url: 'https://generativelanguage.googleapis.com',
    description: 'Google Gemini 原生接口',
  },
  {
    key: 'xai',
    display_name: 'xAI (Grok)',
    category: 'global_frontier',
    default_base_url: 'https://api.x.ai',
    description: 'xAI Grok OpenAI 兼容接口',
  },
  {
    key: 'mistral',
    display_name: 'Mistral AI',
    category: 'global_frontier',
    default_base_url: 'https://api.mistral.ai',
    description: 'Mistral AI 接口',
  },
  {
    key: 'azure',
    display_name: 'Azure OpenAI',
    category: 'cloud_enterprise',
    default_base_url: 'https://resource.openai.azure.com',
    description: 'Azure OpenAI 企业托管服务',
  },
  {
    key: 'bedrock',
    display_name: 'AWS Bedrock',
    category: 'cloud_enterprise',
    default_base_url: 'https://bedrock-runtime.us-east-1.amazonaws.com',
    description: 'AWS Bedrock 运行时接口',
  },
  {
    key: 'vertex',
    display_name: 'Google Vertex AI',
    category: 'cloud_enterprise',
    default_base_url: 'https://us-central1-aiplatform.googleapis.com',
    description: 'Google Cloud Vertex AI 企业接口',
  },
  {
    key: 'deepseek',
    display_name: 'DeepSeek',
    category: 'china_frontier',
    default_base_url: 'https://api.deepseek.com',
    description: 'DeepSeek 官方接口',
  },
  {
    key: 'qwen',
    display_name: 'Alibaba DashScope (Qwen)',
    category: 'china_frontier',
    default_base_url: 'https://dashscope.aliyuncs.com',
    description: '阿里云百炼通义千问接口',
  },
  {
    key: 'zhipu',
    display_name: 'Zhipu AI (GLM)',
    category: 'china_frontier',
    default_base_url: 'https://open.bigmodel.cn',
    description: '智谱 GLM 接口',
  },
  {
    key: 'moonshot',
    display_name: 'Moonshot AI (Kimi)',
    category: 'china_frontier',
    default_base_url: 'https://api.moonshot.cn',
    description: '月之暗面 Kimi 接口',
  },
  {
    key: 'minimax',
    display_name: 'MiniMax',
    category: 'china_frontier',
    default_base_url: 'https://api.minimax.chat',
    description: 'MiniMax 官方接口',
  },
  {
    key: 'volcengine',
    display_name: 'Volcengine Ark (Doubao)',
    category: 'china_frontier',
    default_base_url: 'https://ark.cn-beijing.volces.com',
    description: '火山方舟豆包接口',
  },
  {
    key: 'siliconflow',
    display_name: 'SiliconFlow',
    category: 'china_frontier',
    default_base_url: 'https://api.siliconflow.cn',
    description: '硅基流动推理接口',
  },
  {
    key: 'baichuan',
    display_name: 'Baichuan AI',
    category: 'china_frontier',
    default_base_url: 'https://api.baichuan-ai.com',
    description: '百川智能接口',
  },
  {
    key: 'stepfun',
    display_name: 'StepFun',
    category: 'china_frontier',
    default_base_url: 'https://api.stepfun.com',
    description: '阶跃星辰接口',
  },
  {
    key: 'openrouter',
    display_name: 'OpenRouter',
    category: 'inference_cloud',
    default_base_url: 'https://openrouter.ai',
    description: 'OpenRouter 多模型统一聚合接口',
  },
  {
    key: 'groq',
    display_name: 'Groq Cloud',
    category: 'inference_cloud',
    default_base_url: 'https://api.groq.com',
    description: 'Groq LPU 超低延迟推理接口',
  },
  {
    key: 'together',
    display_name: 'Together AI',
    category: 'inference_cloud',
    default_base_url: 'https://api.together.xyz',
    description: 'Together AI 开源模型云接口',
  },
  {
    key: 'fireworks',
    display_name: 'Fireworks AI',
    category: 'inference_cloud',
    default_base_url: 'https://api.fireworks.ai',
    description: 'Fireworks AI 推理云接口',
  },
  {
    key: 'cohere',
    display_name: 'Cohere',
    category: 'inference_cloud',
    default_base_url: 'https://api.cohere.com',
    description: 'Cohere 对话、向量与重排接口',
  },
  {
    key: 'perplexity',
    display_name: 'Perplexity',
    category: 'inference_cloud',
    default_base_url: 'https://api.perplexity.ai',
    description: 'Perplexity Sonar 联网检索模型接口',
  },
  {
    key: 'cerebras',
    display_name: 'Cerebras',
    category: 'inference_cloud',
    default_base_url: 'https://api.cerebras.ai',
    description: 'Cerebras 高速推理云接口',
  },
  {
    key: 'sambanova',
    display_name: 'SambaNova Cloud',
    category: 'inference_cloud',
    default_base_url: 'https://api.sambanova.ai',
    description: 'SambaNova RDU 推理接口',
  },
  {
    key: 'novita',
    display_name: 'Novita AI',
    category: 'inference_cloud',
    default_base_url: 'https://api.novita.ai',
    description: 'Novita AI 无服务器 GPU 推理接口',
  },
  {
    key: 'ollama',
    display_name: 'Ollama (Local)',
    category: 'generic',
    default_base_url: 'http://127.0.0.1:11434',
    description: 'Ollama 本地/私有化推理接口',
  },
  {
    key: 'openai_compatible',
    display_name: 'OpenAI Compatible',
    category: 'generic',
    default_base_url: 'https://api.openai.com',
    description: '通用 OpenAI 兼容 HTTP 模板',
  },
]
