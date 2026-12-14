# Client Docker 匿名探测修复记录

2026-11-05 为同步发布 CMS 无版本公共接口与 Client，对提交 `beffbfa5e1752d1c8dca1484bcb2ee59484fe48a` 执行 Linux amd64 离线 Docker 发布入口。生产 origin 为 `https://oneaster.ai`，CMS origin 为 `http://127.0.0.1:9091`；Bun 为 1.4.4，依赖按 frozen lockfile 安装。本文记录本地工件验收及交接，不代表远端安装或线上验收完成。

最终镜像验收失败：匿名 `GET /api/playground` 返回 400，旧验证器要求 405，未生成发布包。该验证请求无身份头、Cookie 或 Origin，经隔离容器共享网络直连 Client 9090，不经过主机代理；Next proxy 的 matcher 排除 `/api`。提交 `a907fefd` 新增 Playground GET 视频观察入口，无身份头时在会话认证前按契约返回 400、`{"ok":false}`、`Cache-Control: private, no-store` 与 `Vary: Cookie`。本轮消息协议变更没有修改该链路。

修复范围限定为发布验证器及其公开行为回归：通过真实 HTTP 监听验证合法匿名拒绝能继续健康和静态资源验收，错误状态、假成功或非法 JSON、不安全缓存及缺少 Cookie Vary 必须失败。验证器要求精确 400，不接受任意 4xx，不改 Playground 业务入口。

真实 HTTP 回归在原验证器下取得 2 个失败、8 个通过：合法 400 被拒绝，旧 405 被错误放行。修复后 10 个新用例以及 6 个既有 Docker 用例全部通过。测试从独立 Bun 进程调用公开 `verifyReleaseResponses`，HTTP 服务在用例结束后关闭连接和监听。有效 Red 日志为 `probe-regression-red-native.*`，Green 日志为 `probe-regression-green.*`；前两次装置调试遇到 happy-dom CORS，不计作缺陷 Red 证据。

修复提交为 `b4ed2245b5cfb6ffdea8ee5403e86348398b22e0`，只修改验证器、新回归及本文，不改变 Next 业务源码。提交前本机完成 lint、typecheck 和完整 `bun run test`；没有在用户开发目录执行本机生产 build。生产构建证据先沿用相同 Next 源码的首轮 Linux build，随后在 `b4ed2245` 的 Linux 发布入口再次实际执行 build。

浏览器冒烟的实际命令链为 `scripts/smoke.ts` → `run-process-smoke.ts` → `scripts/e2e.ts e2e/docs.spec.ts e2e/native-content.spec.ts --grep pilot:`。每种模式分别执行 journeys 的 2 个文档用例、publication-faults 的 12 个内容用例，完整一轮为 14 个。CI 另行执行的非 `pilot:` 浏览器回归没有在本次发布入口执行。下表的 S/B/F/L 分别为全量 statements、branches、functions、lines 汇总；各次单测运行的配置内覆盖率门禁均通过，不以汇总数字代称全仓统一阈值。

| 运行                                     | lint / typecheck / production build        | Vitest                  | S/B/F/L                           | 浏览器冒烟                                                  | 入口结论                                                |
| ---------------------------------------- | ------------------------------------------ | ----------------------- | --------------------------------- | ----------------------------------------------------------- | ------------------------------------------------------- |
| 首轮 `beffbfa5` Linux                    | 三项均通过                                 | 304 文件、3466 用例通过 | 83.60% / 79.09% / 82.43% / 85.76% | dev 14、prod 14 全通过                                      | 四门通过；最终镜像旧 405 探针失败，未出包               |
| `b4ed2245` 提交前本机                    | lint、typecheck 通过；未执行本机生产 build | 305 文件、3476 用例通过 | 83.60% / 79.10% / 82.43% / 85.76% | dev 14、prod 14 全通过                                      | 实际执行的检查通过；不宣称本机四门均实跑                |
| `20261105-unversioned-b4ed2245` Linux    | 三项均通过                                 | 305 文件、3476 用例通过 | 83.60% / 79.09% / 82.43% / 85.76% | dev 14、prod 14 全通过                                      | 四门通过；运行镜像构建遇到 Docker Hub EOF，发布入口失败 |
| `20261105-unversioned-b4ed2245-r2` Linux | 三项均通过                                 | 305 文件、3476 用例通过 | 83.60% / 79.09% / 82.43% / 85.76% | dev 14 通过；prod journeys 2 通过，faults 1 失败、11 未运行 | 完整 test 与发布入口未通过，不计作成功候选              |

`b4ed2245` 首次 Linux 发布在获取 `node:26.13.0-bookworm-slim` metadata 时，请求 `auth.docker.io` 的匿名 token 返回 EOF，尚未进入最终镜像验收。一次有界官方 pull 成功，得到与首轮一致的摘要 `sha256:26f1bff99274226f43ac0409abebde017f06d22079d8b1d5d011711f9e7dfa4a`，并验证 Linux x64 / Node 26.13.0。后续通过既有 `--node-image` 参数固定这个官方摘要，没有修改源码、daemon 或 DNS。失败清理已删除该次 Next 导出 stage 和 verification container，不能复用它们或把旧检查结果冒充新的完整运行。

`r2` 在生产第二组启动时，代理监听 40117 报 `EADDRINUSE`，紧接着首个用例的 `POST /__content-control` 报 `ECONNREFUSED 127.0.0.1:40117`。日志与 trace 证实 40117 是该组的代理端口，但没有保存另一监听者或连接的 socket 归属；容器已被入口清理，第二 owner 无法还原。重复分配和出站探活占用仅是候选机制，均未被本次现场证实。端口问题没有修复，没有增加 retries、超时或吞掉启动失败，也没有把另一次成功冒烟套用到 `r2`。临时诊断停止后已清理本次诊断容器，保留所需 verification 镜像及失败 trace。

经明确授权，最终采用保持来源的原成品恢复：首轮运行镜像的 immutable ID 为 `sha256:878c6f2773fa6b7bb13e1ad9538f4d2513c55062e691819098226f8ca5585fcd`，与首轮 Docker 构建日志及现存镜像核对一致。它来自已经通过首轮四门和 28 个冒烟的同份编译 runtime，仅最终旧探针失败。原日志没有打印 BUILD_ID 字符串；实际从该不可变镜像读取的 BUILD_ID 为 `Pmhi6iD3Srj0oaG9PRi4r`，不能表述为曾与日志中的 BUILD_ID 逐字比对。

恢复使用 `git archive beffbfa5e1752d1c8dca1484bcb2ee59484fe48a`，源 tree 为 `90852c59752b7a2a4dc04dd3ea943608fd6e02cc`。1578 个归档源码文件的 Git blob 和模式逐项核对通过，包含原提交的 public、deploy 与 Dockerfile；源归档 SHA-256 为 `d866e7a577748159392e4ab15989a2dfc4fcc48c5c8dddd37d35f28d9df65500`。从固定镜像恢复 `/app`、`.next/static` 和 BUILD_ID，没有混入 `b4ed2245` 业务源码或重新编译 Next。

归档 `beffbfa5` 的公开 `stageDockerBuild` 在 Linux/x64 中生成真实 staging metadata；随后使用既有 `packageDockerRelease` 和上述固定 Node 摘要构建离线包。该两个公开打包模块在 `beffbfa5` 与 `b4ed2245` 的 Git blob 相同，没有另造 packager。原镜像、恢复 standalone、staging runtime、最终新镜像 `/app` 的 1869 个文件在 SHA、模式、链接和 BUILD_ID 上逐项一致。原镜像与最终镜像的完整 runtime 清单 JSON 也逐字节相同，SHA-256 均为 `a218ba831b8c435b4690eb61cdf99011e944b25387268bef511b57209a1030c1`。

本次实际调用修复提交 `b4ed2245` 的 `verifyDockerImage`，使用未注入诊断配置的同提交 verification 镜像，完整通过隔离 CMS/网关下的 live/ready、匿名 Playground 精确 400 / `ok:false` / 私有缓存 / Cookie Vary、首页与静态资源，以及缺认证配置时登录页可渲染并报告配置错误的验收。它是本次新镜像的实际验收；编译和四门、28 个冒烟的来源仍是原 `beffbfa5` 成品，不宣称此次恢复重跑了顶层 `deploy:release`，也不代表真实线上 CMS 已验收。

最终交接工件为 `output/oneaster-client-20261105-unversioned-beffbfa5-verified.docker.tar.gz` 及其 `.sha256`，大小约 178 MiB。外包 SHA-256 经重新校验通过：`4c19c00ea49bd04b28a618329a4394e4783e6958455726085ceeb97e6b21c8e6`。归档仅含 `deploy`、`image.tar`、`release.json` 三个根，共 21 项，未包含私密、测试或逃逸路径。

| 产物身份               | 值                                                                        |
| ---------------------- | ------------------------------------------------------------------------- |
| release ID             | `20261105-unversioned-beffbfa5-verified`                                  |
| manifest source commit | `beffbfa5e1752d1c8dca1484bcb2ee59484fe48a`                                |
| 验收工具 commit        | `b4ed2245b5cfb6ffdea8ee5403e86348398b22e0`                                |
| BUILD_ID               | `Pmhi6iD3Srj0oaG9PRi4r`                                                   |
| runtime                | Linux x64、Bun 1.4.4、Node 26.13.0                                        |
| image ID               | `sha256:9556f6b1e0b86a83a5024ef412062ad28ac4440e01c0d9667d45b1cf84e5867d` |
| config ID              | `sha256:7b7a75b8ee4ca88aeca736c461c3b13f20697fa74551bbbdfb4b1d926773ac9a` |
| image.tar SHA-256      | `e00fad31155a4428fb6f6d5d555a1e12225eddc1cddf5294e6d4155c9ca6248e`        |

本地验收与来源审计完成后交主流程处理协调发布。交接时主流程报告已独立核对外包摘要、manifest 与 21 项归档路径，正在上传，尚未切换；本执行者没有 SSH、安装、Git push 或远端验收。真实线上验收由主流程补入 [CMS 协调发布记录（codex/unversioned-interface）](https://github.com/juyuanzhisuan/oneaster-cms/blob/codex/unversioned-interface/docs/deployments/2026-11-05-unversioned-interface.md)。

本地证据保留位置：

- `/tmp/oneaster-client-release-beffbfa5.gVd0Y2`：首轮日志、有效 Red/Green、本机检查与覆盖率。
- `/tmp/oneaster-client-release-b4ed2245.WBxWdv`：修复提交的 Linux 四门、28 冒烟、EOF 与官方 pull 证据。
- `/tmp/oneaster-client-release-b4ed2245-r2.sBHIju` 及 `output/release-failure/20261105-unversioned-b4ed2245-r2-oneaster-release-442e2d2c-2fd7-4a48-b56d-654709f2ebff`：端口失败日志与 trace。
- `/tmp/oneaster-client-port-diagnostic.cfhJSe`：原不可变镜像 runtime 清单及未形成端口根因结论的临时诊断记录。
- `/tmp/oneaster-client-recovered-beffbfa5.dt1SbB`：归档来源、逐文件清单、Linux staging、公开 packager 与最终镜像验收日志，及 `provenance-summary.json`、`package-result.json`、`final-release.json`。
