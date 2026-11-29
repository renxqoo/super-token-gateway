# 官方模型 Tokenizer 候选

这个 Rust 插件实现 Gateway 的 `count_tokens` 接口。目前可构建 DeepSeek V4.1 Flash 1017 和 MiniMax M3.1 Flash 的 Chat 候选。发布和比对使用 `shadow` 模式。

## 构建

分别将官方资产的 `tokenizer.json` 和 `chat_template.jinja` 放到两个本地目录。构建会验证两份原始文件的 SHA-256，并将词表转换成只读合并表。DeepSeek 模板中带默认值的 `m.get` 改用 MiniJinja 等价表达式。其余模板内容来自固定版本。

- [DeepSeek 官方资产](https://huggingface.co/deepseek-ai/DeepSeek-V4.1-Flash-1017/tree/08c8657f02291e11b6f6b63e0e16014f8e748518)
- [MiniMax 官方资产](https://huggingface.co/MiniMaxAI/MiniMax-M3.1-Flash/tree/ce7f4df87d2e05262f5775f373dac4772f134041)

在仓库根目录执行。为 `deepseek` 和 `minimax` 分别指定资产目录和产物路径。Wizer 预初始化正则与模板，产物沿用 Wasmtime 零导入和逐次隔离。

```sh
rustup target add wasm32-unknown-unknown
export CARGO_TARGET_DIR="$PWD/.local/tokenizer-wasm"
export STG_TOKENIZER_MODEL=deepseek
export STG_TOKENIZER_ASSET_DIR=/path/to/deepseek-assets
cargo test --locked --manifest-path native/tokenizer-wasm/Cargo.toml
cargo build --locked --release --target wasm32-unknown-unknown \
  --manifest-path native/tokenizer-wasm/Cargo.toml
wizer --init-func wizer.initialize -o /path/to/deepseek.wasm \
  "$CARGO_TARGET_DIR/wasm32-unknown-unknown/release/stg_tokenizer_wasm.wasm"
```

用同样命令构建 MiniMax，设置 `STG_TOKENIZER_MODEL=minimax`。本次验证使用 Wizer 11.0.3。 [Wizer 发布包](https://github.com/bytecodealliance/wizer/releases/tag/v11.0.3)

## 回放和发布预检

```sh
bun run scripts/verify-tokenizer-plugin.ts /path/to/deepseek.wasm /path/to/minimax.wasm
STG_DEEPSEEK_TOKENIZER_WASM=/path/to/deepseek.wasm \
  STG_MINIMAX_TOKENIZER_WASM=/path/to/minimax.wasm \
  bun --env-file=.env.local test apps/gateway/test/tokenizer --timeout 30000
```

第一条命令在真实 Wasmtime Worker 中回放完整、长度截止和中断输出。第二条命令使用测试 PostgreSQL，验证两个资产走完整的 Gateway 上传、发布、影子路由、回放和账本结算。发布清单使用 50,000,000 指令预算和 64 MiB 内存上限，`manifest.tokenizer.template_sha256` 使用构建时验证的原始模板摘要。

插件计量已知文本和可见推理。工具、结构化输出、图像和无法还原的序列允许省略计数。MiniMax 只在收到明确的 Chat `stop` 且上游流正常结束时补回合结束标记。中断和长度截止不会补该标记。只有在看到推理进入正文时才补结束思考标记。

留存的 DeepSeek 正常样本重放为 126 输入、422 输出，与上游一致。MiniMax 为 287 输入、371 输出，上游分别为 298 和 371。把文档规定的默认档位显式交给 MiniMax 公开模板后，原对话增加 9 个输入 token。脚本用八个真实 API 对照样本验证公开模板的计数，并对照两家实际取消时收到的流式前缀。DeepSeek 账单显示上游会记录超出该前缀的输出。 [真实上下文、用量与差额](../../tests/fixtures/provider-billing/README.md)

## 计数和性能验证

独立差分共比较 24,029 条文本。覆盖两份词表的附加 token、多语言、组合字符、控制标记与空白序列。计数与 Hugging Face Tokenizers 0.23.3 一致。

构建将合并记录按左、右 token 排序。左侧索引保存左 token 小于当前值的记录总数，因此从当前偏移到下一个偏移之间正好包含同一左 token 的全部合并规则。只在这个范围按右 token 查找，仍使用词表原始合并优先级。

在同一台本机真实 Wasmtime Worker 中交替运行前后版本，每档 7 次。4,096 字符的计数中位耗时降低 19%–25%。16,384 字符的混合文本从两家各 0/7 次成功提高到各 7/7 次。相同长度的连续长词和 65,536 字符样本仍有 fuel 回退。当前插件输出用于影子比较，不能据此放开生产扣款。
