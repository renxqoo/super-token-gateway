# 公共文案目录迁移

状态：已核销。设计、实施与迁移验收合并记录。

## 范围与行为基线

用户裁决：全站公共文案集中到src/i18n/messages；业务文案继续归modules/<模块>/messages。src/messages全部13文件一对一搬移，不保留转发入口或旧路径别名。

十二种语言的JSON、index.ts导出和site命名空间保持。locale-bundles仍按语言聚合，zh-tw.ts继续装配zh-TW.json；SSR、动态加载、语言切换、日期格式与失败反馈行为保持。不改变HTTP、持久化、配置、状态或异步任务，不新增运行开销。

## 审计、施工与验证

旧目录仅包含12个纯JSON与一个静态导出入口；内部依赖全部指向同目录JSON。外围引用包括十二语言聚合和业务测试Provider；按真实解析目标只修改指向旧目录的引用，保持每个JSON和index.ts逐字节不变。原业务文案及其他在途修改保留。

同步README与AGENTS目录规范，架构检查拒绝旧目录和解析到旧公共文案路径的导入。保留现有i18n边界，不新增跨模块消息例外或依赖。

先保存搬迁前内容与逐文件映射，再迁移、更新引用，执行i18n/日期/模块Provider相关测试与原四门。浏览器仅运行locales、language-refresh、docs的语言与SSR相关旅程。独立只读审查核对映射、原文内容、引用目标和测试断言，所有原覆盖率阈值保持。

## 接口与回滚

| 原入口 | 当前入口 | 契约 |
| --- | --- | --- |
| src/messages/index.ts | src/i18n/messages/index.ts | en、zh和messages导出不变 |
| src/messages/<locale>.json | src/i18n/messages/<locale>.json | site文案与键结构不变 |

无数据库、用户数据或配置值迁移，回滚无数据动作；需要回滚时整体逆向应用文件与引用映射。改动保持未提交，交由用户提交。

## 验收

- [x] 13个文件目标唯一、内容原样，旧目录及旧导入不存在。
- [x] 既有业务模块文案与用户在途改动保留。
- [x] 原语言、日期和Provider用例通过，无删除或弱化断言。
- [x] lint、typecheck、build、test及相关浏览器旅程通过，原覆盖率门禁达标。
- [x] 独立审查无遗留偏差，文档与当前目录同步，无commit/push。

## 逐文件映射

| 原文件 | 目标文件 | 裁决 |
| --- | --- | --- |
| `src/messages/ar.json` | `src/i18n/messages/ar.json` | 原样复制 |
| `src/messages/de.json` | `src/i18n/messages/de.json` | 原样复制 |
| `src/messages/en.json` | `src/i18n/messages/en.json` | 原样复制 |
| `src/messages/es.json` | `src/i18n/messages/es.json` | 原样复制 |
| `src/messages/fr.json` | `src/i18n/messages/fr.json` | 原样复制 |
| `src/messages/id.json` | `src/i18n/messages/id.json` | 原样复制 |
| `src/messages/index.ts` | `src/i18n/messages/index.ts` | 原样复制 |
| `src/messages/ja.json` | `src/i18n/messages/ja.json` | 原样复制 |
| `src/messages/ko.json` | `src/i18n/messages/ko.json` | 原样复制 |
| `src/messages/pt.json` | `src/i18n/messages/pt.json` | 原样复制 |
| `src/messages/ru.json` | `src/i18n/messages/ru.json` | 原样复制 |
| `src/messages/zh-TW.json` | `src/i18n/messages/zh-TW.json` | 原样复制 |
| `src/messages/zh.json` | `src/i18n/messages/zh.json` | 原样复制 |


## 验收结果

- 13个文件均唯一映射到src/i18n/messages，12个JSON和index.ts逐字节保持；18个消费者只调整导入定位，AST其余内容等价。旧目录已移除，无转发或别名。
- 独立审查确认153个业务模块消息文件和其余712个源码快照文件保持本批迁移前内容；site命名空间、十二语言映射及用户在途修改保留。
- 目标8个测试文件122条用例通过；全仓111个测试文件965条用例通过。lint零错误零警告，typecheck与build通过，开发及生产各2条真实浏览器冒烟通过。
- 相关3个浏览器测试文件共33条旅程通过，覆盖十二语言切换、导航与刷新持久化、SSR文案、日期格式和文档交互。
- 覆盖率保持：语句92.36%（3399/3680）、分支88.17%（1990/2257）、函数89.72%（987/1100）、行94.32%（3075/3260）；原分组阈值全部达标。
- 新增4个旧公共文案相对/alias路径拒绝回归；原断言未删除、跳过或弱化，独立审查无遗留偏差。
- README与AGENTS同步当前目录；测试自动生成的Next文档块已清理。无commit、push或PR操作，改动交由用户提交。
