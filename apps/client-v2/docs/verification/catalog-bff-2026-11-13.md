# Client BFF 价格封装验证

本次修改仅涉及 client。gateway 的公开接口和原始响应保持不变，误扩展到 gateway 隔离 worktree 的临时改动已清除，未合入 gateway 仓库。client 改动从 `/Users/wr/work/.x-harness-worktrees/client-catalog-bff` 同步到 `/Users/wr/work/oneaster-client` 的 `main` 工作区，未提交、未推送。

## 行为证据

- 使用原始 gateway 响应验证 GPT Image 2.5 的 1K、2K、4K 报价及通用官方参考价，BFF 按展示的基准价输出相对降幅并保留来源标注。
- 在基线代码上运行分辨率回归，确认因额外生成 1.5K 并继承 4K 价格而失败；修复后同一用例通过。
- 通过公共 `parseModelCatalogDetail` 验证上下文输入/输出独立最低价、同价档位比较价、零价、微小节省、负节省、大整数视频总价和 120 个时长。
- 独立审查发现 provider 枚举顺序影响等价判断，已修复。复查执行相关文件 5 个用例，全部通过，无待处理审查项。
- SSR 与分页共用服务端投影；浏览器不再解析表达式或计算最低价、折扣、视频总价。

## 隔离 worktree 检查

| 检查 | 结果 |
| --- | --- |
| `bun run lint` | 通过，架构、类型感知检查和格式检查无错误或警告 |
| `bun run typecheck` | 通过 |
| `bun run build` | 通过 |
| `bun run test` | 365 个测试文件、4337 个单测通过；开发和生产模式共 24 个浏览器冒烟通过 |
| `bun run test:e2e e2e/catalog-prices.spec.ts e2e/model-detail-price-presentation.spec.ts e2e/model-detail-video-pricing.spec.ts` | 9 个回归通过，覆盖 en、zh、ar、窄屏、分页和视频时长价格 |

全仓实际覆盖率为 statements 84.15%、branches 80.33%、functions 83.84%、lines 86.51%。`vitest.config.ts` 配置的范围和逐文件覆盖率门禁全部通过；这不表示全仓每项覆盖率达到 90%。

## 合入工作区检查

合入后已核对本次拥有的文件与通过验证的 worktree 一致；唯一重叠的 `src/modules/creation/__test__/read-creation.test.ts` 使用三方合并保留原有修改。

`bun run typecheck`、`bun run build` 和 `git diff --check` 通过。以下现有在途状态使当前混合工作区尚不能声明全量门禁通过：

- `bun run lint` 被 `src/modules/console/__test__/console-toast.test.tsx` 的 `../billing/wallet-page` 私有导入拦住。该文件在本次修改前已存在于未跟踪文件中，本次未修改它。
- `bun run test` 在单测启动时退出：另一个 Vitest 进程占用了 `/Users/wr/work/oneaster-client/coverage`。未终止该进程，也未覆盖其报告，因此本次在混合工作区未执行到后续单测和冒烟。

上述合入检查记录属于首次 BFF 重构时的混合工作区状态，未修改其他功能以消除这些阻塞。

## 参考价折扣补充验证

按本次明确要求，BFF 的 `discount` 以页面展示基准价计算：优先同条件标准价，缺失时使用已校验的官方参考价。参考价来源标记和标准价划线规则保留。生产改动仅在 `catalog-pricing.server.ts`，浏览器继续渲染 BFF 提供的结果，不增加价格计算。

截图四行以 180、900、360、1350 积分对比 400、2000、400、2000 积分，得到 55%、55%、10%、32.5%。上下文报价和公开目录的两个回归在修复前均因 `discount: null` 失败，修复后通过。零或缺失基准返回 `null`，明确标准价优先于参考价，负降幅保持为负数；摘要对同价最低档取最小可确认降幅。

此次隔离 worktree 的 `bun run lint`、`bun run typecheck`、`bun run build`、`bun run test` 全部通过，包含 365 个文件、4338 个单测和 24 个开发/生产浏览器冒烟。全仓覆盖率 statements 84.05%、branches 80.24%、functions 83.75%、lines 86.41%，配置覆盖率门禁通过。独立复查另执行 31 个相关测试，全部通过，未发现待修复问题。

价格相关的同一组 9 个浏览器回归已重新执行并通过，验证 en、zh、ar 的四行参考价降幅、窄屏、分页、标准价划线和视频时长价格。

此次修改已同步到 client `main` 工作区，9 个受影响文件与验证后的 worktree 一致。合入后重新运行 `bun run lint`、`bun run typecheck` 和 `git diff --check` 均通过；本轮构建、完整测试及浏览器回归在隔离 worktree 执行。
