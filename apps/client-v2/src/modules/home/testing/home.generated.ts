export default {
  "hero": {
    "title": "One AI API for image, video and LLM models",
    "description": "Compare models, manage your API keys and track usage in one place.",
    "accent": "image, video and LLM models",
    "primaryLink": {
      "kind": "action",
      "label": "Get an API key",
      "action": "console"
    },
    "secondaryLink": {
      "kind": "internal",
      "label": "Explore models",
      "path": "/models"
    }
  },
  "discovery": {
    "title": "AI models to get started with",
    "description": "Explore text, image, video and audio models by task.",
    "groups": [
      {
        "kind": "text",
        "models": [
          "41c9d9e4-693f-4cf9-88de-201b2309bd2e",
          "35a79e8c-f56e-4641-99fd-6b80e9fe021f"
        ]
      },
      {
        "kind": "image",
        "models": [
          "1be6b5b8-3002-4250-a049-393d33380d52",
          "e8d36217-2812-43ca-8263-d8ec90a71cd2"
        ]
      },
      {
        "kind": "video",
        "models": [
          "d2a392eb-f0c8-4c2f-8605-84067c9ed761",
          "9eea8863-f3d9-4dbe-8b70-3d8bc1227290"
        ]
      },
      {
        "kind": "audio",
        "models": [
          "1eb2f502-ab43-49e2-9989-2ed0cdc4ab50",
          "9789ee40-0a6a-4ff2-8b65-79079a518afd"
        ]
      }
    ],
    "allModelsLink": {
      "kind": "internal",
      "label": "View all models",
      "path": "/models"
    }
  },
  "unifiedApi": {
    "title": "Why build with a unified AI API",
    "items": [
      {
        "id": "8ee1dd75-2f5c-51d8-bb5d-ca8028fc36c0",
        "title": "Choose the right model for each task",
        "description": "Compare the inputs and outputs each model supports before you build."
      },
      {
        "id": "b4b53048-f4c1-5a7f-8e7f-5f048b178558",
        "title": "Work across modalities",
        "description": "Connect a conversation, an image and a video in one workflow."
      },
      {
        "id": "afd175ff-c9d1-51e8-a479-3b178d93a55e",
        "title": "Manage keys and usage together",
        "description": "Create a key for each application and follow requests in the console."
      }
    ]
  },
  "benefits": {
    "title": "Why choose OneAster",
    "items": [
      {
        "id": "05e5274f-3516-5ee1-a522-d0639d8067a4",
        "title": "Explore the model catalog",
        "description": "Filter by provider, input and task to find the models that fit."
      },
      {
        "id": "593b40a8-de9d-5368-8aa2-cba725afc993",
        "title": "Understand your costs",
        "description": "Check the billing unit for each model and review usage by request."
      },
      {
        "id": "93972d6d-3397-5af2-8455-4292a571b0fe",
        "title": "Pay as you go",
        "description": "Review published rates in Credits before making an API call."
      }
    ]
  },
  "providers": {
    "title": "Browse providers",
    "groups": [
      {
        "developer": "334f532d-6589-48a9-a7c9-3fdbeac3ef73",
        "models": [
          "41c9d9e4-693f-4cf9-88de-201b2309bd2e",
          "35a79e8c-f56e-4641-99fd-6b80e9fe021f"
        ]
      },
      {
        "developer": "2e984536-650d-45a4-8a88-e257ad089178",
        "models": [
          "1be6b5b8-3002-4250-a049-393d33380d52",
          "e8d36217-2812-43ca-8263-d8ec90a71cd2"
        ]
      }
    ]
  },
  "walkthrough": {
    "title": "Make your first API call",
    "docsLabel": "Read API documentation",
    "steps": [
      {
        "id": "35e6c82b-108b-5cb6-8115-6493e4bdbd0a",
        "action": "createKey",
        "title": "Create an API key",
        "body": "Create a key in the console and keep it in an environment variable.",
        "screenshot": {
          "bindingId": "9b1b3eef-6f60-40b0-8426-be2f22def716",
          "mediaDocumentId": "fa75ea0a-d304-4029-8f79-60a80841025e",
          "decorative":false,"url":"https://cms.example.test/v1/public/media/9b1b3eef-6f60-40b0-8426-be2f22def716",
          "mimeType": "image/webp",
          "bytes": 25710,
          "digest": "5dc82baffc7113721377f9e025b731fea83c058135d1b8d9d5e6ea6e118d107c",
          "width": 960,
          "height": 600,
          "alt": "Create an API key"
        },
        "alt": "Create an API key"
      },
      {
        "id": "7d955793-13f9-59e5-a6a1-149d74b25d29",
        "action": "findModelId",
        "title": "Choose a model ID",
        "body": "Copy the exact model ID from its detail page.",
        "screenshot": {
          "bindingId": "4cd721f1-fdff-41da-a7c9-4ffbcd79bcad",
          "mediaDocumentId": "2bc1086c-53a7-406a-a68d-df3b1302d7c4",
          "decorative":false,"url":"https://cms.example.test/v1/public/media/4cd721f1-fdff-41da-a7c9-4ffbcd79bcad",
          "mimeType": "image/webp",
          "bytes": 51494,
          "digest": "d202eb9d0b8fba1315f6e4eae33b848663f7d2dc6675f37602e907eb1a6d9f82",
          "width": 960,
          "height": 600,
          "alt": "Choose a model ID"
        },
        "alt": "Choose a model ID"
      },
      {
        "id": "da12954f-aa1e-5629-9188-5210b8b57348",
        "action": "setBaseUrl",
        "title": "Set the base URL",
        "body": "Use the endpoint and protocol listed in the integration guide.",
        "screenshot": {
          "bindingId": "b8b7be7b-d286-46a7-a48c-daabf1356210",
          "mediaDocumentId": "2ab9e69c-565a-40c8-9225-13c8c7a52d44",
          "decorative":false,"url":"https://cms.example.test/v1/public/media/b8b7be7b-d286-46a7-a48c-daabf1356210",
          "mimeType": "image/webp",
          "bytes": 28518,
          "digest": "8a2cfb524f2de4dc62dd8150dd8f38e87e65ef34dd2b09a49dd205838b492023",
          "width": 960,
          "height": 600,
          "alt": "Set the base URL"
        },
        "alt": "Set the base URL"
      },
      {
        "id": "5cd85d2b-92b5-594c-b13c-1240307b3118",
        "action": "sendRequest",
        "title": "Send a request",
        "body": "Choose a language, copy the request and inspect the result.",
        "screenshot": {
          "bindingId": "8e8f2341-0f2a-4b89-bb9c-9ab4d04d99b4",
          "mediaDocumentId": "2bc1086c-53a7-406a-a68d-df3b1302d7c4",
          "decorative":false,"url":"https://cms.example.test/v1/public/media/8e8f2341-0f2a-4b89-bb9c-9ab4d04d99b4",
          "mimeType": "image/webp",
          "bytes": 51494,
          "digest": "d202eb9d0b8fba1315f6e4eae33b848663f7d2dc6675f37602e907eb1a6d9f82",
          "width": 960,
          "height": 600,
          "alt": "Send a request"
        },
        "alt": "Send a request"
      },
      {
        "id": "5aaa49a2-b40a-5eff-9879-2214744b73ea",
        "action": "reviewUsage",
        "title": "Review usage",
        "body": "Find the request in your console and check the units billed.",
        "screenshot": {
          "bindingId": "fc6c8b44-5f38-43b4-b867-8b1601f69c53",
          "mediaDocumentId": "2ab9e69c-565a-40c8-9225-13c8c7a52d44",
          "decorative":false,"url":"https://cms.example.test/v1/public/media/fc6c8b44-5f38-43b4-b867-8b1601f69c53",
          "mimeType": "image/webp",
          "bytes": 28518,
          "digest": "8a2cfb524f2de4dc62dd8150dd8f38e87e65ef34dd2b09a49dd205838b492023",
          "width": 960,
          "height": 600,
          "alt": "Review usage"
        },
        "alt": "Review usage"
      }
    ]
  },
  "apiExamples": {
    "title": "API request examples",
    "description": "Start with a working request for your task.",
    "languageIntro": "Choose a language and copy the complete example.",
    "items": [
      {
        "kind": "text",
        "model": "41c9d9e4-693f-4cf9-88de-201b2309bd2e"
      },
      {
        "kind": "image",
        "model": "1be6b5b8-3002-4250-a049-393d33380d52"
      },
      {
        "kind": "video",
        "model": "d2a392eb-f0c8-4c2f-8605-84067c9ed761"
      },
      {
        "kind": "audio",
        "model": "1eb2f502-ab43-49e2-9989-2ed0cdc4ab50"
      }
    ]
  },
  "pricing": {
    "title": "Pricing and discounts",
    "description": "Compare rates in Credits for the same billing unit.",
    "pricingLink": {
      "kind": "internal",
      "label": "View pricing",
      "path": "/pricing"
    }
  },
  "news": {
    "title": "Follow the latest news",
    "description": "New models, API changes and product notes from OneAster."
  },
  "faq": {
    "title": "Frequently asked questions",
    "items": [
      {
        "id": "4f4f7836-2b7f-5926-8e1a-3974ad600e67",
        "question": "Where can I find a model ID?",
        "answer": {
          "version": 1,
          "children": [
            {
              "type": "paragraph",
              "children": [
                {
                  "text": "Open a model in the catalog and copy its API identifier.",
                  "type": "text"
                }
              ]
            }
          ]
        }
      }
    ]
  },
  "closing": {
    "title": "Choose a model and start building",
    "description": "Find your model, get an API key and make your first call.",
    "primaryLink": {
      "kind": "action",
      "label": "Get an API key",
      "action": "console"
    },
    "secondaryLink": {
      "kind": "external",
      "label": "Read API documentation",
      "url": "https://docs.oneaster.ai/"
    }
  },
  "locale": "en",
  "revision": "f10e55a4db19ac41718c350079fc259858876fff0bb760233a5332ddac773d98",
  "contentUpdatedAt": "2026-12-13T06:34:58.993Z",
  "seo": {
    "title": "OneAster — Unified AI API for Image, Video and LLM Models",
    "description": "Compare models, manage your API keys and track usage in one place.",
    "canonicalPath": "/en",
    "allowIndex": true,
    "image": null
  },
  "translations": [
    {
      "locale": "en",
      "slug": "",
      "canonicalPath": "/en",
      "updatedAt": "2026-12-13T06:34:58.993Z",
      "allowIndex": true
    },
    {
      "locale": "zh",
      "slug": "",
      "canonicalPath": "/zh",
      "updatedAt": "2026-12-13T06:34:58.993Z",
      "allowIndex": true
    }
  ]
};
