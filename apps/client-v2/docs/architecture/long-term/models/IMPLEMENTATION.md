# Models 领域历史施工图

状态：历史领域迁移施工与逐文件裁决记录。下文保留当时的目录、演示资料和测试安排，不代表当前仍有旧 Playground 或本地模型源。当前边界见 [发布模型消费](../../../features/payload-content/MODELS.md) 与 [退役验证](../../legacy-demo-retirement/VALIDATION.md)。

## 审计与裁决

原 catalog 与 model-detail 共享模型事实，但详情试用状态和十二语言正文放在 app；模块测试也依赖 app 私有数据。列表、详情与首页通过 catalog 转发入口复用，纯计算混在 UI 目录。数据均为明确标记的演示来源，当前没有已定义的 Payload 模型 HTTP 契约。

按用户已确认的领域归属迁移，保留模型 ID、价格、元数据来源、URL 参数规则、流式时序、取消清理、文案与首页视觉。跨功能事实放 model-contract，纯计算放 domain；catalog、detail 和 playground 拥有各自交互。原 catalog-data.ts 为重复转发入口，删除并将使用者迁到显式入口。

| 旧文件                                                                      | 裁决      | 审计状态              | 目标                                                                           |
| --------------------------------------------------------------------------- | --------- | --------------------- | ------------------------------------------------------------------------------ |
| `src/app/models/[modelId]/__test__/model-detail-data.test.ts`               | 复制+微修 | 已审计；职责/导入修正 | `src/modules/models/service/demo/detail/__test__/model-detail-data.test.ts`    |
| `src/app/models/[modelId]/__test__/model-detail-locales.test.ts`            | 复制+微修 | 已审计；职责/导入修正 | `src/modules/models/service/demo/detail/__test__/model-detail-locales.test.ts` |
| `src/app/models/[modelId]/__test__/start-model-reply.test.ts`               | 复制+微修 | 已审计；职责/导入修正 | `src/modules/models/playground/__test__/start-model-reply.test.ts`             |
| `src/app/models/[modelId]/__test__/stream-model-reply.test.ts`              | 复制+微修 | 已审计；职责/导入修正 | `src/modules/models/playground/__test__/stream-model-reply.test.ts`            |
| `src/app/models/[modelId]/__test__/use-model-playground.test.tsx`           | 复制+微修 | 已审计；职责/导入修正 | `src/modules/models/playground/__test__/use-model-playground.test.tsx`         |
| `src/app/models/[modelId]/_data/ar.json`                                    | 复制+微修 | 已审计；职责/导入修正 | `src/modules/models/service/demo/detail/ar.json`                               |
| `src/app/models/[modelId]/_data/de.json`                                    | 复制+微修 | 已审计；职责/导入修正 | `src/modules/models/service/demo/detail/de.json`                               |
| `src/app/models/[modelId]/_data/en.json`                                    | 复制+微修 | 已审计；职责/导入修正 | `src/modules/models/service/demo/detail/en.json`                               |
| `src/app/models/[modelId]/_data/es.json`                                    | 复制+微修 | 已审计；职责/导入修正 | `src/modules/models/service/demo/detail/es.json`                               |
| `src/app/models/[modelId]/_data/fr.json`                                    | 复制+微修 | 已审计；职责/导入修正 | `src/modules/models/service/demo/detail/fr.json`                               |
| `src/app/models/[modelId]/_data/get-model-detail-fixture.ts`                | 复制+微修 | 已审计；职责/导入修正 | `src/modules/models/service/demo/detail/get-model-detail-fixture.server.ts`    |
| `src/app/models/[modelId]/_data/id.json`                                    | 复制+微修 | 已审计；职责/导入修正 | `src/modules/models/service/demo/detail/id.json`                               |
| `src/app/models/[modelId]/_data/ja.json`                                    | 复制+微修 | 已审计；职责/导入修正 | `src/modules/models/service/demo/detail/ja.json`                               |
| `src/app/models/[modelId]/_data/ko.json`                                    | 复制+微修 | 已审计；职责/导入修正 | `src/modules/models/service/demo/detail/ko.json`                               |
| `src/app/models/[modelId]/_data/pt.json`                                    | 复制+微修 | 已审计；职责/导入修正 | `src/modules/models/service/demo/detail/pt.json`                               |
| `src/app/models/[modelId]/_data/ru.json`                                    | 复制+微修 | 已审计；职责/导入修正 | `src/modules/models/service/demo/detail/ru.json`                               |
| `src/app/models/[modelId]/_data/zh-TW.json`                                 | 复制+微修 | 已审计；职责/导入修正 | `src/modules/models/service/demo/detail/zh-TW.json`                            |
| `src/app/models/[modelId]/_data/zh.json`                                    | 复制+微修 | 已审计；职责/导入修正 | `src/modules/models/service/demo/detail/zh.json`                               |
| `src/app/models/[modelId]/create-model-playground-actions.ts`               | 复制+微修 | 已审计；职责/导入修正 | `src/modules/models/playground/create-model-playground-actions.ts`             |
| `src/app/models/[modelId]/create-model-playground-store.ts`                 | 复制+微修 | 已审计；职责/导入修正 | `src/modules/models/playground/create-model-playground-store.ts`               |
| `src/app/models/[modelId]/model-detail-screen.tsx`                          | 复制+微修 | 已审计；职责/导入修正 | `src/modules/models/detail/model-detail-screen.tsx`                            |
| `src/app/models/[modelId]/model-playground-store-types.ts`                  | 复制+微修 | 已审计；职责/导入修正 | `src/modules/models/playground/model-playground-store-types.ts`                |
| `src/app/models/[modelId]/read-model-search.ts`                             | 复制+微修 | 已审计；职责/导入修正 | `src/modules/models/domain/read-model-search.ts`                               |
| `src/app/models/[modelId]/start-model-reply.ts`                             | 复制+微修 | 已审计；职责/导入修正 | `src/modules/models/playground/start-model-reply.ts`                           |
| `src/app/models/[modelId]/stream-model-reply.ts`                            | 复制+微修 | 已审计；职责/导入修正 | `src/modules/models/playground/stream-model-reply.ts`                          |
| `src/app/models/[modelId]/use-model-playground.ts`                          | 复制+微修 | 已审计；职责/导入修正 | `src/modules/models/playground/use-model-playground.ts`                        |
| `src/app/models/models-screen.tsx`                                          | 复制+微修 | 已审计；职责/导入修正 | `src/modules/models/catalog/models-screen.tsx`                                 |
| `src/app/models/read-catalog-state.ts`                                      | 复制+微修 | 已审计；职责/导入修正 | `src/modules/models/domain/read-catalog-state.ts`                              |
| `src/modules/catalog/__test__/catalog-card.test.tsx`                        | 复制+微修 | 已审计；职责/导入修正 | `src/modules/models/catalog/__test__/catalog-card.test.tsx`                    |
| `src/modules/catalog/__test__/catalog-integrity.test.ts`                    | 复制+微修 | 已审计；职责/导入修正 | `src/modules/models/catalog/__test__/catalog-integrity.test.ts`                |
| `src/modules/catalog/__test__/catalog-page.test.tsx`                        | 复制+微修 | 已审计；职责/导入修正 | `src/modules/models/catalog/__test__/catalog-page.test.tsx`                    |
| `src/modules/catalog/__test__/catalog-shortcut.test.tsx`                    | 复制+微修 | 已审计；职责/导入修正 | `src/modules/models/catalog/__test__/catalog-shortcut.test.tsx`                |
| `src/modules/catalog/__test__/catalog-ssr.test.tsx`                         | 复制+微修 | 已审计；职责/导入修正 | `src/modules/models/catalog/__test__/catalog-ssr.test.tsx`                     |
| `src/modules/catalog/__test__/catalog-storage.test.tsx`                     | 复制+微修 | 已审计；职责/导入修正 | `src/modules/models/catalog/__test__/catalog-storage.test.tsx`                 |
| `src/modules/catalog/__test__/catalog-test-provider.tsx`                    | 复制+微修 | 已审计；职责/导入修正 | `src/modules/models/catalog/__test__/catalog-test-provider.tsx`                |
| `src/modules/catalog/__test__/create-storage-facade.ts`                     | 复制+微修 | 已审计；职责/导入修正 | `src/modules/models/catalog/__test__/create-storage-facade.ts`                 |
| `src/modules/catalog/__test__/model-navigation.test.tsx`                    | 复制+微修 | 已审计；职责/导入修正 | `src/modules/models/catalog/__test__/model-navigation.test.tsx`                |
| `src/modules/catalog/__test__/models.test.ts`                               | 复制+微修 | 已审计；职责/导入修正 | `src/modules/models/catalog/__test__/models.test.ts`                           |
| `src/modules/catalog/catalog-card-action.tsx`                               | 复制+微修 | 已审计；职责/导入修正 | `src/modules/models/catalog/catalog-card-action.tsx`                           |
| `src/modules/catalog/catalog-card-description.tsx`                          | 复制+微修 | 已审计；职责/导入修正 | `src/modules/models/catalog/catalog-card-description.tsx`                      |
| `src/modules/catalog/catalog-card-frame.tsx`                                | 复制+微修 | 已审计；职责/导入修正 | `src/modules/models/catalog/catalog-card-frame.tsx`                            |
| `src/modules/catalog/catalog-card-header.tsx`                               | 复制+微修 | 已审计；职责/导入修正 | `src/modules/models/catalog/catalog-card-header.tsx`                           |
| `src/modules/catalog/catalog-card.tsx`                                      | 复制+微修 | 已审计；职责/导入修正 | `src/modules/models/catalog/catalog-card.tsx`                                  |
| `src/modules/catalog/catalog-empty.tsx`                                     | 复制+微修 | 已审计；职责/导入修正 | `src/modules/models/catalog/catalog-empty.tsx`                                 |
| `src/modules/catalog/catalog-filter-select.tsx`                             | 复制+微修 | 已审计；职责/导入修正 | `src/modules/models/catalog/catalog-filter-select.tsx`                         |
| `src/modules/catalog/catalog-filters.tsx`                                   | 复制+微修 | 已审计；职责/导入修正 | `src/modules/models/catalog/catalog-filters.tsx`                               |
| `src/modules/catalog/catalog-header.tsx`                                    | 复制+微修 | 已审计；职责/导入修正 | `src/modules/models/catalog/catalog-header.tsx`                                |
| `src/modules/catalog/catalog-message-keys.ts`                               | 复制+微修 | 已审计；职责/导入修正 | `src/modules/models/catalog/catalog-message-keys.ts`                           |
| `src/modules/catalog/catalog-model-metadata.ts`                             | 复制+微修 | 已审计；职责/导入修正 | `src/modules/models/service/demo/catalog-model-metadata.ts`                    |
| `src/modules/catalog/catalog-model-metrics.tsx`                             | 复制+微修 | 已审计；职责/导入修正 | `src/modules/models/catalog/catalog-model-metrics.tsx`                         |
| `src/modules/catalog/catalog-model-pricing.tsx`                             | 复制+微修 | 已审计；职责/导入修正 | `src/modules/models/catalog/catalog-model-pricing.tsx`                         |
| `src/modules/catalog/catalog-model-specs.tsx`                               | 复制+微修 | 已审计；职责/导入修正 | `src/modules/models/catalog/catalog-model-specs.tsx`                           |
| `src/modules/catalog/catalog-models.ts`                                     | 复制+微修 | 已审计；职责/导入修正 | `src/modules/models/service/demo/catalog-models.ts`                            |
| `src/modules/catalog/catalog-options.ts`                                    | 复制+微修 | 已审计；职责/导入修正 | `src/modules/models/model-options.ts`                                          |
| `src/modules/catalog/catalog-outro.tsx`                                     | 复制+微修 | 已审计；职责/导入修正 | `src/modules/models/catalog/catalog-outro.tsx`                                 |
| `src/modules/catalog/catalog-page.tsx`                                      | 复制+微修 | 已审计；职责/导入修正 | `src/modules/models/catalog/catalog-page.tsx`                                  |
| `src/modules/catalog/catalog-price-note.tsx`                                | 复制+微修 | 已审计；职责/导入修正 | `src/modules/models/catalog/catalog-price-note.tsx`                            |
| `src/modules/catalog/catalog-price.tsx`                                     | 复制+微修 | 已审计；职责/导入修正 | `src/modules/models/catalog/catalog-price.tsx`                                 |
| `src/modules/catalog/catalog-provider-icon.tsx`                             | 复制+微修 | 已审计；职责/导入修正 | `src/modules/models/catalog/catalog-provider-icon.tsx`                         |
| `src/modules/catalog/catalog-release-date.tsx`                              | 复制+微修 | 已审计；职责/导入修正 | `src/modules/models/catalog/catalog-release-date.tsx`                          |
| `src/modules/catalog/catalog-results.tsx`                                   | 复制+微修 | 已审计；职责/导入修正 | `src/modules/models/catalog/catalog-results.tsx`                               |

| `src/modules/catalog/catalog-search.tsx`                                    | 复制+微修 | 已审计；职责/导入修正 | `src/modules/models/catalog/catalog-search.tsx`                                |
| `src/modules/catalog/catalog-storage.ts`                                    | 复制+微修 | 已审计；职责/导入修正 | `src/modules/models/catalog/catalog-storage.ts`                                |
| `src/modules/catalog/catalog-store-types.ts`                                | 复制+微修 | 已审计；职责/导入修正 | `src/modules/models/catalog/catalog-store-types.ts`                            |
| `src/modules/catalog/catalog-toolbar.tsx`                                   | 复制+微修 | 已审计；职责/导入修正 | `src/modules/models/catalog/catalog-toolbar.tsx`                               |
| `src/modules/catalog/catalog-types.ts`                                      | 复制+微修 | 已审计；职责/导入修正 | `src/modules/models/model-contract.ts`                                         |
| `src/modules/catalog/create-catalog-actions.ts`                             | 复制+微修 | 已审计；职责/导入修正 | `src/modules/models/catalog/create-catalog-actions.ts`                         |
| `src/modules/catalog/create-catalog-store.ts`                               | 复制+微修 | 已审计；职责/导入修正 | `src/modules/models/catalog/create-catalog-store.ts`                           |
| `src/modules/catalog/domain/filter-catalog.ts`                              | 复制+微修 | 已审计；职责/导入修正 | `src/modules/models/domain/filter-catalog.ts`                                  |
| `src/modules/catalog/domain/get-catalog-model.ts`                           | 复制+微修 | 已审计；职责/导入修正 | `src/modules/models/service/demo/get-catalog-model.ts`                         |
| `src/modules/catalog/domain/get-context-size.ts`                            | 复制+微修 | 已审计；职责/导入修正 | `src/modules/models/domain/get-context-size.ts`                                |
| `src/modules/catalog/domain/get-model-href.ts`                              | 复制+微修 | 已审计；职责/导入修正 | `src/modules/models/domain/get-model-href.ts`                                  |
| `src/modules/catalog/domain/normalize-catalog-options.ts`                   | 复制+微修 | 已审计；职责/导入修正 | `src/modules/models/domain/normalize-catalog-options.ts`                       |
| `src/modules/catalog/domain/parse-catalog-params.ts`                        | 复制+微修 | 已审计；职责/导入修正 | `src/modules/models/domain/parse-catalog-params.ts`                            |
| `src/modules/catalog/domain/serialize-catalog-params.ts`                    | 复制+微修 | 已审计；职责/导入修正 | `src/modules/models/domain/serialize-catalog-params.ts`                        |
| `src/modules/catalog/index.ts`                                              | 复制+微修 | 已审计；职责/导入修正 | `src/modules/models/catalog/index.ts`                                          |
| `src/modules/catalog/messages/ar.json`                                      | 复制+微修 | 已审计；职责/导入修正 | `src/modules/models/catalog/messages/ar.json`                                  |
| `src/modules/catalog/messages/de.json`                                      | 复制+微修 | 已审计；职责/导入修正 | `src/modules/models/catalog/messages/de.json`                                  |
| `src/modules/catalog/messages/en.json`                                      | 复制+微修 | 已审计；职责/导入修正 | `src/modules/models/catalog/messages/en.json`                                  |
| `src/modules/catalog/messages/es.json`                                      | 复制+微修 | 已审计；职责/导入修正 | `src/modules/models/catalog/messages/es.json`                                  |
| `src/modules/catalog/messages/fr.json`                                      | 复制+微修 | 已审计；职责/导入修正 | `src/modules/models/catalog/messages/fr.json`                                  |
| `src/modules/catalog/messages/id.json`                                      | 复制+微修 | 已审计；职责/导入修正 | `src/modules/models/catalog/messages/id.json`                                  |
| `src/modules/catalog/messages/index.ts`                                     | 复制+微修 | 已审计；职责/导入修正 | `src/modules/models/catalog/messages/index.ts`                                 |
| `src/modules/catalog/messages/ja.json`                                      | 复制+微修 | 已审计；职责/导入修正 | `src/modules/models/catalog/messages/ja.json`                                  |
| `src/modules/catalog/messages/ko.json`                                      | 复制+微修 | 已审计；职责/导入修正 | `src/modules/models/catalog/messages/ko.json`                                  |
| `src/modules/catalog/messages/pt.json`                                      | 复制+微修 | 已审计；职责/导入修正 | `src/modules/models/catalog/messages/pt.json`                                  |
| `src/modules/catalog/messages/ru.json`                                      | 复制+微修 | 已审计；职责/导入修正 | `src/modules/models/catalog/messages/ru.json`                                  |
| `src/modules/catalog/messages/zh-TW.json`                                   | 复制+微修 | 已审计；职责/导入修正 | `src/modules/models/catalog/messages/zh-TW.json`                               |
| `src/modules/catalog/messages/zh.json`                                      | 复制+微修 | 已审计；职责/导入修正 | `src/modules/models/catalog/messages/zh.json`                                  |
| `src/modules/catalog/observe-catalog-browser.ts`                            | 复制+微修 | 已审计；职责/导入修正 | `src/modules/models/catalog/observe-catalog-browser.ts`                        |
| `src/modules/catalog/read-saved-models.ts`                                  | 复制+微修 | 已审计；职责/导入修正 | `src/modules/models/catalog/read-saved-models.ts`                              |
| `src/modules/catalog/use-catalog-explorer.ts`                               | 复制+微修 | 已审计；职责/导入修正 | `src/modules/models/catalog/use-catalog-explorer.ts`                           |
| `src/modules/catalog/use-catalog-model-copy.ts`                             | 复制+微修 | 已审计；职责/导入修正 | `src/modules/models/catalog/use-catalog-model-copy.ts`                         |
| `src/modules/catalog/use-catalog-shortcut.ts`                               | 复制+微修 | 已审计；职责/导入修正 | `src/modules/models/catalog/use-catalog-shortcut.ts`                           |
| `src/modules/catalog/use-model-saved.ts`                                    | 复制+微修 | 已审计；职责/导入修正 | `src/modules/models/catalog/use-model-saved.ts`                                |
| `src/modules/catalog/write-catalog-url.ts`                                  | 复制+微修 | 已审计；职责/导入修正 | `src/modules/models/catalog/write-catalog-url.ts`                              |
| `src/modules/catalog/write-saved-models.ts`                                 | 复制+微修 | 已审计；职责/导入修正 | `src/modules/models/catalog/write-saved-models.ts`                             |
| `src/modules/model-detail/__test__/calculate-model-cost.test.ts`            | 复制+微修 | 已审计；职责/导入修正 | `src/modules/models/domain/__test__/calculate-model-cost.test.ts`              |
| `src/modules/model-detail/__test__/create-playground-props.ts`              | 复制+微修 | 已审计；职责/导入修正 | `src/modules/models/playground/__test__/create-playground-props.ts`            |
| `src/modules/model-detail/__test__/model-detail-direction.test.tsx`         | 复制+微修 | 已审计；职责/导入修正 | `src/modules/models/detail/__test__/model-detail-direction.test.tsx`           |
| `src/modules/model-detail/__test__/model-detail-navigation.test.tsx`        | 复制+微修 | 已审计；职责/导入修正 | `src/modules/models/detail/__test__/model-detail-navigation.test.tsx`          |
| `src/modules/model-detail/__test__/model-integration.test.tsx`              | 复制+微修 | 已审计；职责/导入修正 | `src/modules/models/detail/__test__/model-integration.test.tsx`                |
| `src/modules/model-detail/__test__/model-overview.test.tsx`                 | 复制+微修 | 已审计；职责/导入修正 | `src/modules/models/detail/__test__/model-overview.test.tsx`                   |
| `src/modules/model-detail/__test__/model-parameters.test.tsx`               | 复制+微修 | 已审计；职责/导入修正 | `src/modules/models/playground/__test__/model-parameters.test.tsx`             |
| `src/modules/model-detail/__test__/model-playground.test.tsx`               | 复制+微修 | 已审计；职责/导入修正 | `src/modules/models/playground/__test__/model-playground.test.tsx`             |
| `src/modules/model-detail/__test__/normalize-playground-parameters.test.ts` | 复制+微修 | 已审计；职责/导入修正 | `src/modules/models/domain/__test__/normalize-playground-parameters.test.ts`   |
| `src/modules/model-detail/__test__/overview-test-provider.tsx`              | 复制+微修 | 已审计；职责/导入修正 | `src/modules/models/detail/__test__/overview-test-provider.tsx`                |
| `src/modules/model-detail/__test__/playground-test-provider.tsx`            | 复制+微修 | 已审计；职责/导入修正 | `src/modules/models/playground/__test__/playground-test-provider.tsx`          |
| `src/modules/model-detail/calculate-model-cost.ts`                          | 复制+微修 | 已审计；职责/导入修正 | `src/modules/models/domain/calculate-model-cost.ts`                            |
| `src/modules/model-detail/index.ts`                                         | 复制+微修 | 已审计；职责/导入修正 | `src/modules/models/detail/index.ts`                                           |
| `src/modules/model-detail/messages/ar.json`                                 | 复制+微修 | 已审计；职责/导入修正 | `src/modules/models/detail/messages/ar.json`                                   |
| `src/modules/model-detail/messages/de.json`                                 | 复制+微修 | 已审计；职责/导入修正 | `src/modules/models/detail/messages/de.json`                                   |
| `src/modules/model-detail/messages/en.json`                                 | 复制+微修 | 已审计；职责/导入修正 | `src/modules/models/detail/messages/en.json`                                   |
| `src/modules/model-detail/messages/es.json`                                 | 复制+微修 | 已审计；职责/导入修正 | `src/modules/models/detail/messages/es.json`                                   |
| `src/modules/model-detail/messages/fr.json`                                 | 复制+微修 | 已审计；职责/导入修正 | `src/modules/models/detail/messages/fr.json`                                   |
| `src/modules/model-detail/messages/id.json`                                 | 复制+微修 | 已审计；职责/导入修正 | `src/modules/models/detail/messages/id.json`                                   |
| `src/modules/model-detail/messages/index.ts`                                | 复制+微修 | 已审计；职责/导入修正 | `src/modules/models/detail/messages/index.ts`                                  |
| `src/modules/model-detail/messages/integration/ar.json`                     | 复制+微修 | 已审计；职责/导入修正 | `src/modules/models/detail/messages/integration/ar.json`                       |
| `src/modules/model-detail/messages/integration/de.json`                     | 复制+微修 | 已审计；职责/导入修正 | `src/modules/models/detail/messages/integration/de.json`                       |
| `src/modules/model-detail/messages/integration/en.json`                     | 复制+微修 | 已审计；职责/导入修正 | `src/modules/models/detail/messages/integration/en.json`                       |
| `src/modules/model-detail/messages/integration/es.json`                     | 复制+微修 | 已审计；职责/导入修正 | `src/modules/models/detail/messages/integration/es.json`                       |
| `src/modules/model-detail/messages/integration/fr.json`                     | 复制+微修 | 已审计；职责/导入修正 | `src/modules/models/detail/messages/integration/fr.json`                       |
| `src/modules/model-detail/messages/integration/id.json`                     | 复制+微修 | 已审计；职责/导入修正 | `src/modules/models/detail/messages/integration/id.json`                       |
| `src/modules/model-detail/messages/integration/ja.json`                     | 复制+微修 | 已审计；职责/导入修正 | `src/modules/models/detail/messages/integration/ja.json`                       |
| `src/modules/model-detail/messages/integration/ko.json`                     | 复制+微修 | 已审计；职责/导入修正 | `src/modules/models/detail/messages/integration/ko.json`                       |
| `src/modules/model-detail/messages/integration/pt.json`                     | 复制+微修 | 已审计；职责/导入修正 | `src/modules/models/detail/messages/integration/pt.json`                       |
| `src/modules/model-detail/messages/integration/ru.json`                     | 复制+微修 | 已审计；职责/导入修正 | `src/modules/models/detail/messages/integration/ru.json`                       |
| `src/modules/model-detail/messages/integration/zh-TW.json`                  | 复制+微修 | 已审计；职责/导入修正 | `src/modules/models/detail/messages/integration/zh-TW.json`                    |
| `src/modules/model-detail/messages/integration/zh.json`                     | 复制+微修 | 已审计；职责/导入修正 | `src/modules/models/detail/messages/integration/zh.json`                       |
| `src/modules/model-detail/messages/ja.json`                                 | 复制+微修 | 已审计；职责/导入修正 | `src/modules/models/detail/messages/ja.json`                                   |
| `src/modules/model-detail/messages/ko.json`                                 | 复制+微修 | 已审计；职责/导入修正 | `src/modules/models/detail/messages/ko.json`                                   |
| `src/modules/model-detail/messages/overview/ar.json`                        | 复制+微修 | 已审计；职责/导入修正 | `src/modules/models/detail/messages/overview/ar.json`                          |
| `src/modules/model-detail/messages/overview/de.json`                        | 复制+微修 | 已审计；职责/导入修正 | `src/modules/models/detail/messages/overview/de.json`                          |
| `src/modules/model-detail/messages/overview/en.json`                        | 复制+微修 | 已审计；职责/导入修正 | `src/modules/models/detail/messages/overview/en.json`                          |
| `src/modules/model-detail/messages/overview/es.json`                        | 复制+微修 | 已审计；职责/导入修正 | `src/modules/models/detail/messages/overview/es.json`                          |
| `src/modules/model-detail/messages/overview/fr.json`                        | 复制+微修 | 已审计；职责/导入修正 | `src/modules/models/detail/messages/overview/fr.json`                          |
| `src/modules/model-detail/messages/overview/id.json`                        | 复制+微修 | 已审计；职责/导入修正 | `src/modules/models/detail/messages/overview/id.json`                          |
| `src/modules/model-detail/messages/overview/ja.json`                        | 复制+微修 | 已审计；职责/导入修正 | `src/modules/models/detail/messages/overview/ja.json`                          |
| `src/modules/model-detail/messages/overview/ko.json`                        | 复制+微修 | 已审计；职责/导入修正 | `src/modules/models/detail/messages/overview/ko.json`                          |
| `src/modules/model-detail/messages/overview/pt.json`                        | 复制+微修 | 已审计；职责/导入修正 | `src/modules/models/detail/messages/overview/pt.json`                          |
| `src/modules/model-detail/messages/overview/ru.json`                        | 复制+微修 | 已审计；职责/导入修正 | `src/modules/models/detail/messages/overview/ru.json`                          |
| `src/modules/model-detail/messages/overview/zh-TW.json`                     | 复制+微修 | 已审计；职责/导入修正 | `src/modules/models/detail/messages/overview/zh-TW.json`                       |
| `src/modules/model-detail/messages/overview/zh.json`                        | 复制+微修 | 已审计；职责/导入修正 | `src/modules/models/detail/messages/overview/zh.json`                          |
| `src/modules/model-detail/messages/playground/ar.json`                      | 复制+微修 | 已审计；职责/导入修正 | `src/modules/models/detail/messages/playground/ar.json`                        |
| `src/modules/model-detail/messages/playground/de.json`                      | 复制+微修 | 已审计；职责/导入修正 | `src/modules/models/detail/messages/playground/de.json`                        |
| `src/modules/model-detail/messages/playground/en.json`                      | 复制+微修 | 已审计；职责/导入修正 | `src/modules/models/detail/messages/playground/en.json`                        |
| `src/modules/model-detail/messages/playground/es.json`                      | 复制+微修 | 已审计；职责/导入修正 | `src/modules/models/detail/messages/playground/es.json`                        |
| `src/modules/model-detail/messages/playground/fr.json`                      | 复制+微修 | 已审计；职责/导入修正 | `src/modules/models/detail/messages/playground/fr.json`                        |
| `src/modules/model-detail/messages/playground/id.json`                      | 复制+微修 | 已审计；职责/导入修正 | `src/modules/models/detail/messages/playground/id.json`                        |
| `src/modules/model-detail/messages/playground/ja.json`                      | 复制+微修 | 已审计；职责/导入修正 | `src/modules/models/detail/messages/playground/ja.json`                        |
| `src/modules/model-detail/messages/playground/ko.json`                      | 复制+微修 | 已审计；职责/导入修正 | `src/modules/models/detail/messages/playground/ko.json`                        |
| `src/modules/model-detail/messages/playground/pt.json`                      | 复制+微修 | 已审计；职责/导入修正 | `src/modules/models/detail/messages/playground/pt.json`                        |
| `src/modules/model-detail/messages/playground/ru.json`                      | 复制+微修 | 已审计；职责/导入修正 | `src/modules/models/detail/messages/playground/ru.json`                        |
| `src/modules/model-detail/messages/playground/zh-TW.json`                   | 复制+微修 | 已审计；职责/导入修正 | `src/modules/models/detail/messages/playground/zh-TW.json`                     |
| `src/modules/model-detail/messages/playground/zh.json`                      | 复制+微修 | 已审计；职责/导入修正 | `src/modules/models/detail/messages/playground/zh.json`                        |
| `src/modules/model-detail/messages/pt.json`                                 | 复制+微修 | 已审计；职责/导入修正 | `src/modules/models/detail/messages/pt.json`                                   |
| `src/modules/model-detail/messages/ru.json`                                 | 复制+微修 | 已审计；职责/导入修正 | `src/modules/models/detail/messages/ru.json`                                   |
| `src/modules/model-detail/messages/zh-TW.json`                              | 复制+微修 | 已审计；职责/导入修正 | `src/modules/models/detail/messages/zh-TW.json`                                |
| `src/modules/model-detail/messages/zh.json`                                 | 复制+微修 | 已审计；职责/导入修正 | `src/modules/models/detail/messages/zh.json`                                   |
| `src/modules/model-detail/model-chat-composer.tsx`                          | 复制+微修 | 已审计；职责/导入修正 | `src/modules/models/playground/model-chat-composer.tsx`                        |
| `src/modules/model-detail/model-chat-empty.tsx`                             | 复制+微修 | 已审计；职责/导入修正 | `src/modules/models/playground/model-chat-empty.tsx`                           |
| `src/modules/model-detail/model-chat-message.tsx`                           | 复制+微修 | 已审计；职责/导入修正 | `src/modules/models/playground/model-chat-message.tsx`                         |
| `src/modules/model-detail/model-chat.tsx`                                   | 复制+微修 | 已审计；职责/导入修正 | `src/modules/models/playground/model-chat.tsx`                                 |
| `src/modules/model-detail/model-code-example.tsx`                           | 复制+微修 | 已审计；职责/导入修正 | `src/modules/models/detail/model-code-example.tsx`                             |
| `src/modules/model-detail/model-cost-estimate.tsx`                          | 复制+微修 | 已审计；职责/导入修正 | `src/modules/models/detail/model-cost-estimate.tsx`                            |
| `src/modules/model-detail/model-detail-header.tsx`                          | 复制+微修 | 已审计；职责/导入修正 | `src/modules/models/detail/model-detail-header.tsx`                            |
| `src/modules/model-detail/model-detail-not-found.tsx`                       | 复制+微修 | 已审计；职责/导入修正 | `src/modules/models/detail/model-detail-not-found.tsx`                         |
| `src/modules/model-detail/model-detail-tabs.tsx`                            | 复制+微修 | 已审计；职责/导入修正 | `src/modules/models/detail/model-detail-tabs.tsx`                              |
| `src/modules/model-detail/model-detail-types.ts`                            | 复制+微修 | 已审计；职责/导入修正 | `src/modules/models/detail/model-detail-types.ts`                              |
| `src/modules/model-detail/model-integration.tsx`                            | 复制+微修 | 已审计；职责/导入修正 | `src/modules/models/detail/model-integration.tsx`                              |
| `src/modules/model-detail/model-output-tokens.tsx`                          | 复制+微修 | 已审计；职责/导入修正 | `src/modules/models/playground/model-output-tokens.tsx`                        |
| `src/modules/model-detail/model-overview.tsx`                               | 复制+微修 | 已审计；职责/导入修正 | `src/modules/models/detail/model-overview.tsx`                                 |
| `src/modules/model-detail/model-parameters.tsx`                             | 复制+微修 | 已审计；职责/导入修正 | `src/modules/models/playground/model-parameters.tsx`                           |
| `src/modules/model-detail/model-playground.tsx`                             | 复制+微修 | 已审计；职责/导入修正 | `src/modules/models/playground/model-playground.tsx`                           |
| `src/modules/model-detail/model-pricing.tsx`                                | 复制+微修 | 已审计；职责/导入修正 | `src/modules/models/detail/model-pricing.tsx`                                  |
| `src/modules/model-detail/model-related-card.tsx`                           | 复制+微修 | 已审计；职责/导入修正 | `src/modules/models/detail/model-related-card.tsx`                             |
| `src/modules/model-detail/model-related-models.tsx`                         | 复制+微修 | 已审计；职责/导入修正 | `src/modules/models/detail/model-related-models.tsx`                           |
| `src/modules/model-detail/model-specifications.tsx`                         | 复制+微修 | 已审计；职责/导入修正 | `src/modules/models/detail/model-specifications.tsx`                           |
| `src/modules/model-detail/model-system-prompt.tsx`                          | 复制+微修 | 已审计；职责/导入修正 | `src/modules/models/playground/model-system-prompt.tsx`                        |
| `src/modules/model-detail/model-temperature.tsx`                            | 复制+微修 | 已审计；职责/导入修正 | `src/modules/models/playground/model-temperature.tsx`                          |
| `src/modules/model-detail/model-use-cases.tsx`                              | 复制+微修 | 已审计；职责/导入修正 | `src/modules/models/detail/model-use-cases.tsx`                                |
| `src/modules/model-detail/normalize-estimate-tokens.ts`                     | 复制+微修 | 已审计；职责/导入修正 | `src/modules/models/domain/normalize-estimate-tokens.ts`                       |
| `src/modules/model-detail/normalize-playground-parameters.ts`               | 复制+微修 | 已审计；职责/导入修正 | `src/modules/models/domain/normalize-playground-parameters.ts`                 |
| `src/modules/model-detail/overview-types.ts`                                | 复制+微修 | 已审计；职责/导入修正 | `src/modules/models/model-content-contract.ts`                                 |
| `src/modules/model-detail/playground-types.ts`                              | 复制+微修 | 已审计；职责/导入修正 | `src/modules/models/playground/playground-contract.ts`                         |

## 测试和实施顺序

先迁移纯规则和契约，再迁移列表/详情/试用与全部引用，最后将详情正文读取收口到 server-only 服务入口，页面以 props 交付当前语言正文。搜索参数中的返回目录链接在客户端安全解析，不作为公开正文的服务端请求依赖。现有测试逐文件迁移，断言语义不变；新服务端装配使用同一正文同时生成 metadata 和页面 props。

范围检查先执行 typecheck 与相关 Vitest；根任务负责统一迁移架构脚本、覆盖率匹配、E2E、四门及独立行为审查。本子任务不修改这些共享配置，不声称范围检查替代最终门禁。

模型目录当前布局与交互见[模型目录界面](../../../features/model-catalog/DESIGN.md)。模型列表和详情不提供收藏功能。

首页与目录的发布模型卡片通过 models 公共入口 `ModelCatalogCard` 复用；首页直接传递完整发布模型与 Core 报价，不保留独立卡片、卡片框或首页精简模型类型。几何、图片优先级、参数和报价统一由该业务组件负责，首页入场动画由首页容器维护。具体规则见 [模型目录界面](../../../features/model-catalog/DESIGN.md)。
