# 旧用例迁移矩阵

状态：已核销；独立审查通过。每一行保持该旧用例内全部断言，含边界、零值、异常和fallback；变更仅为下列载体适配。

| 编号 | 旧文件与完整用例名 | 新测试计划路径与同名用例 | 适配 |
| --- | --- | --- | --- |
| M1 | tests/models.test.js · catalog keeps the six existing public model IDs and explicit sample notices | src/modules/catalog/__test__/models.test.ts · 同名 | Vitest/TS，全部数据断言保留 |
| M2 | tests/models.test.js · safe lookup returns only exact catalog IDs, never object prototype properties | src/modules/catalog/__test__/models.test.ts · 同名 | Vitest/TS，全部数据断言保留 |
| M3 | tests/models.test.js · default results preserve featured order and return a new array | src/modules/catalog/__test__/models.test.ts · 同名 | Vitest/TS，全部数据断言保留 |
| M4 | tests/models.test.js · query matches model ID, provider, description and capability case-insensitively | src/modules/catalog/__test__/models.test.ts · 同名 | Vitest/TS，全部数据断言保留 |
| M5 | tests/models.test.js · query, capability and provider combine rather than replacing one another | src/modules/catalog/__test__/models.test.ts · 同名 | Vitest/TS，全部数据断言保留 |
| M6 | tests/models.test.js · saved-only results intersect with all other filters and ignore unknown saved IDs | src/modules/catalog/__test__/models.test.ts · 同名 | Vitest/TS，全部数据断言保留 |
| M7 | tests/models.test.js · price sorts are numeric and do not mutate source order | src/modules/catalog/__test__/models.test.ts · 同名 | Vitest/TS，全部数据断言保留 |
| M8 | tests/models.test.js · largest-context sort understands K and M and preserves ties | src/modules/catalog/__test__/models.test.ts · 同名 | Vitest/TS，全部数据断言保留 |
| M9 | tests/models.test.js · name sort is alphabetical and stable for equal names | src/modules/catalog/__test__/models.test.ts · 同名 | Vitest/TS，全部数据断言保留 |
| M10 | tests/models.test.js · invalid filter options use safe defaults and absent model arrays return no results | src/modules/catalog/__test__/models.test.ts · 同名 | Vitest/TS，全部数据断言保留 |
| M11 | tests/models.test.js · URL state parses a combined query using only accepted enum and boolean values | src/modules/catalog/__test__/models.test.ts · 同名 | Vitest/TS，全部数据断言保留 |
| M12 | tests/models.test.js · untrusted URL enums and unknown keys do not become UI state | src/modules/catalog/__test__/models.test.ts · 同名 | Vitest/TS，全部数据断言保留 |
| M13 | tests/models.test.js · query text is length-bounded and serialized as text rather than extra query keys | src/modules/catalog/__test__/models.test.ts · 同名 | Vitest/TS，全部数据断言保留 |
| M14 | tests/models.test.js · URL serialization omits defaults and round-trips supported state | src/modules/catalog/__test__/models.test.ts · 同名 | Vitest/TS，全部数据断言保留 |
| M15 | tests/examples.test.js · generated curl example preserves the selected model and uses a placeholder endpoint | src/modules/examples/__test__/get-example.test.ts · 同名 | Vitest/TS，生成示例原样执行与断言 |
| M16 | tests/examples.test.js · generated python example preserves the selected model and uses a placeholder endpoint | src/modules/examples/__test__/get-example.test.ts · 同名 | Vitest/TS，生成示例原样执行与断言 |
| M17 | tests/examples.test.js · generated javascript example preserves the selected model and uses a placeholder endpoint | src/modules/examples/__test__/get-example.test.ts · 同名 | Vitest/TS，生成示例原样执行与断言 |
| M18 | tests/examples.test.js · generated js example preserves the selected model and uses a placeholder endpoint | src/modules/examples/__test__/get-example.test.ts · 同名 | Vitest/TS，生成示例原样执行与断言 |
| M19 | tests/examples.test.js · generated unknown example preserves the selected model and uses a placeholder endpoint | src/modules/examples/__test__/get-example.test.ts · 同名 | Vitest/TS，生成示例原样执行与断言 |
| M20 | tests/examples.test.js · cURL payload survives shell quoting of a model with apostrophes | src/modules/examples/__test__/get-example.test.ts · 同名 | Vitest/TS，生成示例原样执行与断言 |
| M21 | tests/examples.test.js · default model is stable across code and documentation | src/modules/docs/__test__/docs.test.tsx · 同名 | ReactDOMServer/DOM替代HTML生成器，完整内容/ARIA/安全断言保留 |
| M22 | tests/examples.test.js · documentation preserves selected model in both prose and code | src/modules/docs/__test__/docs.test.tsx · 同名 | ReactDOMServer/DOM替代HTML生成器，完整内容/ARIA/安全断言保留 |
| M23 | tests/examples.test.js · model query cannot inject markup into documentation | src/modules/docs/__test__/docs.test.tsx · 同名 | ReactDOMServer/DOM替代HTML生成器，完整内容/ARIA/安全断言保留 |
| M24 | tests/examples.test.js · local preview keeps response, model label and sample cost together for gpt-4.1 | src/modules/demo/__test__/preview-data.test.ts · 同名 | Vitest/TS，全部数据断言保留 |
| M25 | tests/examples.test.js · local preview keeps response, model label and sample cost together for claude-sonnet-4 | src/modules/demo/__test__/preview-data.test.ts · 同名 | Vitest/TS，全部数据断言保留 |
| M26 | tests/examples.test.js · local preview keeps response, model label and sample cost together for gemini-2.5-pro | src/modules/demo/__test__/preview-data.test.ts · 同名 | Vitest/TS，全部数据断言保留 |
| M27 | tests/examples.test.js · empty and non-text prompts do not produce a local submission | src/modules/demo/__test__/preview-data.test.ts · 同名 | Vitest/TS，全部数据断言保留 |
| M28 | tests/examples.test.js · unknown and prototype-like model IDs use the safe demo default | src/modules/demo/__test__/preview-data.test.ts · 同名 | Vitest/TS，全部数据断言保留 |
| M29 | tests/docs.test.js · all documentation navigation anchors resolve to the generated content | src/modules/docs/__test__/docs.test.tsx · 同名 | ReactDOMServer/DOM替代HTML生成器，完整内容/ARIA/安全断言保留 |
| M30 | tests/docs.test.js · documentation exposes three keyboard tabs controlling one selected-model example | src/modules/docs/__test__/docs.test.tsx · 同名 | ReactDOMServer/DOM替代HTML生成器，完整内容/ARIA/安全断言保留 |
| M31 | tests/docs.test.js · model values remain data in documentation attributes, prose and response JSON | src/modules/docs/__test__/docs.test.tsx · 同名 | ReactDOMServer/DOM替代HTML生成器，完整内容/ARIA/安全断言保留 |
| M32 | tests/docs.test.js · JavaScript request example sends selected model, prompt and bearer credentials | src/modules/docs/__test__/docs.test.tsx · 同名 | ReactDOMServer/DOM替代HTML生成器，完整内容/ARIA/安全断言保留 |
| M33 | tests/showcase.test.js · workspace overview reconciles with its three project keys | src/modules/home/__test__/showcase.test.tsx · 同名 | ReactDOMServer/DOM替代HTML生成器，完整内容/ARIA/安全断言保留 |
| M34 | tests/showcase.test.js · request cost uses input and output rates from the shared model catalog | src/modules/home/__test__/showcase.test.tsx · 同名 | ReactDOMServer/DOM替代HTML生成器，完整内容/ARIA/安全断言保留 |
| M35 | tests/showcase.test.js · walkthrough frames keep the project and sample scope visible | src/modules/home/__test__/showcase.test.tsx · 同名 | ReactDOMServer/DOM替代HTML生成器，完整内容/ARIA/安全断言保留 |
| M36 | tests/showcase.test.js · page scroll targets deduct each sticky inset from its stable document slot | src/modules/home/__test__/showcase.test.tsx · 同名 | ReactDOMServer/DOM替代HTML生成器，完整内容/ARIA/安全断言保留 |
| M37 | tests/showcase.test.js · selection follows page targets without treating an unrelated page bottom as the last scene | src/modules/home/__test__/showcase.test.tsx · 同名 | ReactDOMServer/DOM替代HTML生成器，完整内容/ARIA/安全断言保留 |
| M38 | tests/showcase-interaction.test.js · normal page scroll updates dots continuously without local scrolling or input interception | src/modules/home/__test__/showcase-interaction.test.ts · 同名 | React生命周期/类型化DOM装置，全部滚动和清理断言保留 |
| M39 | tests/showcase-interaction.test.js · dots scroll to the three stable document slots minus computed 200/240/280px insets | src/modules/home/__test__/showcase-interaction.test.ts · 同名 | React生命周期/类型化DOM装置，全部滚动和清理断言保留 |
| M40 | tests/showcase-interaction.test.js · Usage produces the complete 440px final stack below the shared page pin position | src/modules/home/__test__/showcase-interaction.test.ts · 同名 | React生命周期/类型化DOM装置，全部滚动和清理断言保留 |
| M41 | tests/showcase-interaction.test.js · the three faces retain 40px strips and exit at the same 440px boundary as the left column | src/modules/home/__test__/showcase-interaction.test.ts · 同名 | React生命周期/类型化DOM装置，全部滚动和清理断言保留 |
| M42 | tests/showcase-interaction.test.js · regression: Overview and Keys dots still navigate backwards after all cards become sticky | src/modules/home/__test__/showcase-interaction.test.ts · 同名 | React生命周期/类型化DOM装置，全部滚动和清理断言保留 |
| M43 | tests/showcase-interaction.test.js · reduced motion changes dot scrolling without adding wheel or keyboard handlers | src/modules/home/__test__/showcase-interaction.test.ts · 同名 | React生命周期/类型化DOM装置，全部滚动和清理断言保留 |
| M44 | tests/showcase-interaction.test.js · mobile and oversized left content retain normal-flow native element navigation | src/modules/home/__test__/showcase-interaction.test.ts · 同名 | React生命周期/类型化DOM装置，全部滚动和清理断言保留 |
| M45 | tests/showcase-interaction.test.js · resize updates document targets without programmatically moving the page | src/modules/home/__test__/showcase-interaction.test.ts · 同名 | React生命周期/类型化DOM装置，全部滚动和清理断言保留 |
| M46 | tests/showcase-interaction.test.js · destroy cancels the selection frame, removes window listeners and restores authored DOM state | src/modules/home/__test__/showcase-interaction.test.ts · 同名 | React生命周期/类型化DOM装置，全部滚动和清理断言保留 |
| M47 | tests/showcase-interaction.test.js · reinitialization keeps page position, static copy and exactly one controller | src/modules/home/__test__/showcase-interaction.test.ts · 同名 | React生命周期/类型化DOM装置，全部滚动和清理断言保留 |
| M48 | tests/showcase-interaction.test.js · initialization outside the workspace is a safe no-op | src/modules/home/__test__/showcase-interaction.test.ts · 同名 | React生命周期/类型化DOM装置，全部滚动和清理断言保留 |

共 48 个旧用例。没有删除或跳过项；新路径在实施期如有拆分，必须先更新本矩阵。

装置适配记录：返回数组原地修改断言使用splice(...toReversed())；undefined参数通过Reflect.apply传入；JS示例由node:vm Script/createContext执行替代Function构造器，HTTP和输出断言完整不变；React实体解码补充&#x27;；仅替换环境载体，未改变输入或弱化预期。

最终验收：[验证记录](VALIDATION.md)，包含四门、覆盖率、真实浏览器、双形态进程与假绿抽查结果。
