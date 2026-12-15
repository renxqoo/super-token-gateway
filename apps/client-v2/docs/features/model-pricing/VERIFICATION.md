# 模型价格重写验收记录

日期：2026-10-28。范围与用户裁决见 [方案](DESIGN.md)。

## 交付核销

- 多模型表使用 ModelPricingTable；模型详情使用 ModelPricingPanel。旧 ModelPricingList、ModelDetailPricing 文件、公共导出与调用路径已删除；原测试迁入 pricing/__test__，没有兼容层。
- 每个模型保留一条主记录；复杂价格的入口为单元格右上角信息图标。支持 hover、键盘聚焦、点击固定、触屏点击、Escape、关闭按钮与外部关闭。
- 价格通过统一记录与共享 RateTable 展示；保留单位、所有报价、分辨率、时长及明确的 false 音频条件。缺价、空内容、读取失败与模型不可用分别显示。媒体详情使用全宽价格区，文本详情保留平台限制与估算。
- 金额沿用整数微积分字符串，摘要按计费类别求价格范围。没有引入 HTTP、持久化、运行时配置或价格计算契约变更。
- 时段、上下文阶梯、缓存计费待 Core 契约确认后接入，属于用户明确选择的范围边界。

## 最终验证

| 检查 | 结果 |
| --- | --- |
| bun run typecheck | 通过 |
| bun run lint | 通过；架构检查、oxlint 零错误零警告、oxfmt 检查通过 |
| bun run build | 通过 |
| bun run test | 通过；301 个测试文件、3956 个单测；开发与生产浏览器冒烟各 7 项，共 14 项 |
| bun run test:e2e e2e/pricing.spec.ts e2e/home.spec.ts --grep 'price-cell\|shared rate table\|homepage pricing navigation' | 5 项通过；英文桌面、中文和阿拉伯语窄屏触摸、详情价格与原首页价格导航 |
| git diff --check | 通过 |

定向浏览器验收包含从图标移动进入浮层、点击固定、Escape 与焦点恢复、外部关闭、Shift+Tab 离开后再次 Tab 返回，以及页面无横向溢出、浮层处于视口内。截图仅使用现有隔离测试装置的数据，不作为真实 CMS/Core 内容验收证据。

## 覆盖率

| 范围 | Statements | Branches | Functions | Lines |
| --- | --- | --- | --- | --- |
| 全仓实际统计 | 91.38% | 88.02% | 90.58% | 93.67% |
| pricing 模块 | 98.88% | 97.32% | 100% | 100% |

全仓覆盖分子/分母分别为 statements 10315/11287、branches 9026/10254、functions 2713/2995、lines 9127/9743。原配置门禁保持不变并通过；新增 pricing 目录逐文件 statements/functions/lines ≥90%、branches ≥85% 门禁并通过。没有以局部结果代替全仓实际数字。修改前 HEAD 隔离快照完整单测为 3947 项通过，覆盖率分别为 91.35%、87.97%、90.54%、93.64%，本次没有下降。

## 对抗审查与回归证据

独立只读子 agent 按 diff、方案和测试口径审查，发现一项 P2：焦点离开关闭浮层后，finalFocus 残留的标记使下次键盘聚焦不打开预览。新增用例 `keyboard preview opens again after tabbing backward out of the price popup` 在修复前失败；修复后新模块 20 项用例通过，并加入浏览器同路径回归。focus-out 和外部点击关闭时不设置恢复标记，Escape 和关闭按钮仍恢复图标焦点。

独立复审确认问题已消除，未发现新 bug；覆盖率配置增补也经过独立复审，未发现降低阈值、skip 或有效断言弱化。原详情价格的 Token 文案断言改为共享的每百万 Token 格式，原金额、估算、身份、单位和状态断言保留；原列表布局断言按两列摘要表更新，详细规格断言迁到浮层表内。

## 执行中的问题与边界

- 初次并行启动冒烟和定向 E2E，争用共享构建与 test-results 目录；结果作废。方案明确浏览器流程串行，最终均串行通过。
- Studio 的 `request inspector copies a usable request body without leaking stored Key handles` 在部分全仓/组合运行中读不到异步复制提示；单文件运行通过，最终独占的完整运行通过。该测试和对应运行时代码未修改，没有通过修改断言规避时序问题。
- 额外执行 e2e/home-api-controls.spec.ts 时，英文热门模型缺价提示断言要求两条，实际只有一条；该次其他相关用例通过。此文件及热门模型卡片实现未在本次修改，未扩大范围修改其断言；未对修改前 HEAD 单独重跑该浏览器文件，因此不将其归因为已证实的基线缺陷。该额外巡检失败不包含在上述最终 5 项定向验收结果内。
- 保留开始前四个在途文件的修改：e2e/home.spec.ts、site-header.test.tsx、site-navigation-links.tsx、site-layout.test.tsx。本次仅执行其中已有首页价格导航用例，没有编辑这些文件。


## 横向价格表样式调整验收（2026-10-28）

用户提供新的横向列表参考。首页价格表改为模型、输入、输出、媒体价格四列，采用浅灰表头、小圆角、细横线、模型列竖向分隔与居中价格。提供方和公开名称合并到一行次级信息，Core-only 模型不补资料或详情链接。详情表和浮层表同步采用相同灰白配色、字体、边线和对齐。基础 Table 与首页外围样式未改，HTTP、DTO、公开导出、计费规则和浮层状态机未改。

原表头断言根据用户新布局更新为精确的 Models/Input/Output/Price 四列，并验证输入、输出价格属于各自单元格；保留金额与全部交互断言。增加 Core-only 名称不重复、不发明提供方或链接的行为用例。价格模块最终 21 项用例通过。独立只读复审未发现漏报价、状态、RTL 或焦点回归，未发现断言弱化。

- typecheck、lint（零错误零警告）、build 通过。
- 完整 bun run test 通过：301 个文件、3956 个单测与开发/生产模式各 7 项冒烟，共 14 项。
- 增补 Core-only 用例后，bun run test:unit --maxWorkers=1 完整复跑通过：301 个文件、3957 个单测；全仓实际覆盖率 statements 91.39%、branches 88.04%、functions 90.60%、lines 93.68%。原有和新增的逐文件门禁均通过。
- pricing 模块实际覆盖率 statements 98.96%、branches 98.36%、functions 100%、lines 100%，相比上次交付没有下降。
- 定向 E2E 原入口与筛选参数不变，5 项通过；截图已查看，桌面横向价格列、手机和 RTL 浮层显示正常，保留本地预览于 output/model-pricing/（测试装置数据）。
- 增补用例后的默认并发全仓覆盖率复跑再次遇到上文记录的 Studio 复制提示时序问题；没有修改该测试或运行时代码，没有跳过或删除用例，最终采用单 worker 完整复跑取得以上结果。

## 紧凑间距验收（2026-10-29）

列表表头与正文上下留白统一为 10px，水平留白从 24px 收为 16px，最小表宽从 1000px 收为 900px。模型链接高度从 32px 收为 24px，次级信息间隔从 4px 收为 2px。价格摘要、详情表、浮层内边距同步收紧；保留字号、完整数据、分列、键盘焦点与 28px 详情图标点击区域。仅修改三个价格组件的 Tailwind 类，没有改数据或交互逻辑，没有新增样式实现断言。

- bun run typecheck、bun run lint（零错误零警告）、bun run build、bun run test 全部通过。
- 完整默认单测：301 个文件、3957 个用例通过；开发与生产浏览器冒烟共 14 项通过。价格模块 21 项用例通过。
- 原定向 E2E 命令与筛选不变，5 项通过，覆盖英文桌面、中文与阿拉伯语窄屏、详情页与原价格导航。
- 全仓实际覆盖率 statements 91.39%、branches 88.04%、functions 90.60%、lines 93.68%；配置门禁通过，未降低任何阈值，覆盖率没有下降。
- 已查看桌面和 RTL 浮层截图；紧凑版预览保存于 output/model-pricing/table-compact-desktop.png 与 details-compact-rtl.png，均为隔离测试数据。
- git diff --check 通过；原有四个在途文件未修改。

## 参考列表重排与区域滚动验收（2026-10-29）

用户要求进一步对齐参考列表，并明确首页 Pricing 区域内滚动。单行模型名称配 CMS 已有 logo，完整名称和调用名通过 title 保留；提供方、上下文和能力列按实际资料出现，缺失行使用横线，不推断未知字段。金额与单位换行，Credits、范围和四位微积分精度不变；详情图标与状态机保持。CMS 品牌、能力与上下文通过现有别名精确关联装配，Core-only 模型不补造数据。

Table 的可选 containerClassName 默认不影响其他调用方；首页滚动容器桌面最高 560px、窄屏最高 440px，横纵均可滚动，表头 sticky，滚动边界 containment。浏览器隔离装置追加 24 条符合当前 Core 报价契约的记录，确保滚动验证不是空跑；该数据不进入产品运行时。

最终验证：

- typecheck、lint（零错误零警告）、build、完整 test 均通过；301 个文件、3959 个单测，开发和生产冒烟共 14 项。
- 增强无提供方行断言后完整 test:unit 再跑通过，同为 3959 项。相关模型/价格局部测试 25 项通过，没有 skip 或有效断言弱化。
- 定向 E2E 使用原入口，增加 `Pricing scrolls` 筛选：7 项通过。新增桌面与 RTL 测试验证 scrollHeight 大于 clientHeight、scrollTop 增长、页面 scrollY 保持、表头位置变化小于 2px、最后一条记录在视口内；原图标、详情与导航用例保留。
- 滚动测试最初在初始 hash 滚动未完成时取样导致页面坐标变化，改为普通页面导航并使用 Playwright 定位滚动容器后取样；滚动与表头断言完整保留。
- 全仓实际覆盖率 statements 91.40%（10342/11314）、branches 88.08%（9071/10298）、functions 90.62%（2725/3007）、lines 93.69%（9154/9770）。pricing 模块为 99.13%、98.64%、100%、100%；所有配置门禁通过，未降低阈值，覆盖率没有下降。
- 独立只读对抗审查核对 diff、方案、测试和完整数据装配函数，未发现可证实 bug、门禁或断言弱化。
- 已查看桌面重排与滚动后截图，预览保存在 output/model-pricing/reference-desktop.png 与 reference-scroll-desktop.png，内容为隔离测试数据。
- git diff --check 通过；开始前四个在途文件未编辑。
