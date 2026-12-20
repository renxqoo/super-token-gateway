import { Link } from '@tanstack/react-router'
import {
  type AttemptReservationQuote,
  type Hold,
  type RequestAttemptDiagnostic,
  type RequestDiagnosticSummary,
  type RequestDiagnostics,
} from '@/api/finance'
import { reconciliationReasonLabel } from '@/lib/status'
import { Amount } from '@/components/display/amount'
import { CopyableText } from '@/components/display/copyable-text'
import { DetailList } from '@/components/display/detail-list'
import { StatusBadge } from '@/components/display/status-badge'
import { SectionCard } from '@/components/page/section-card'
import { ClientParameters } from '@/features/shared/client-parameters'
import { gatewayHttpDetails } from '@/features/shared/gateway-http'

const outcomes = {
  succeeded: '成功',
  truncated: '截断完成',
  failed: '失败',
  cancelled: '客户端取消',
}

const usageStates: Record<string, string> = {
  complete: '已取得可用计费证据',
  missing: '缺少用量',
  incomplete: '用量不完整',
  invalid: '用量无效',
  conflict: '用量冲突',
}

const clampReasonLabels = {
  CUSTOMER: '客户资金或 API Key 额度不足',
  SUPPLIER: '上游可用资金不足',
  CONTEXT: '默认输出上限超过剩余上下文窗口',
  SUPPLIER_RESERVE_LIMIT: '超过路由的供应商预扣上限',
}

const limitSources: Record<string, string> = {
  request: '客户端请求',
  gateway: '网关上限',
  request_or_gateway: '与客户端请求和网关上限一致',
  provider_adapter: '适配后参数',
}

const usageLabels: Record<string, string> = {
  input_tokens: '输入 Token',
  output_tokens: '输出 Token',
  cached_input_tokens: '缓存读取 Token',
  cache_write_tokens: '缓存写入 Token',
  cache_write_5m_tokens: '5 分钟缓存写入 Token',
  cache_write_1h_tokens: '1 小时缓存写入 Token',
  cache_write_12h_tokens: '12 小时缓存写入 Token',
  reasoning_tokens: '推理 Token',
  web_search_calls: '网页搜索',
  code_interpreter_sessions: '代码执行会话',
  file_search_calls: '文件搜索',
}

const estimateMethods = {
  tokenizer: '分词器计数',
  prepared_text: '出站可见文本',
  request_body: '请求体估算',
  plaintext: '输出正文估算',
}

function contextItems(
  input: NonNullable<RequestAttemptDiagnostic['input_reservation']>
) {
  const {
    context_input_tokens: tokens,
    context_output_tokens: output,
    context_length: window,
  } = input
  if (tokens === undefined || output === undefined) return []
  const total = tokens + output
  const remaining =
    window === undefined
      ? '未配置窗口上限'
      : `窗口 ${window} · ${total <= window ? `剩余 ${window - total}` : `超出 ${total - window}`} Token`
  return [
    {
      label: '上下文预算',
      value: `输入 ${tokens} + 输出上限 ${output} = ${total} · ${remaining}`,
    },
  ]
}

function quoteItems(side: string, quote: AttemptReservationQuote | undefined) {
  if (!quote) return []
  const source =
    quote.text_input_source &&
    { wire: '出站文本估算', ceiling: '价卡上限', tokenizer: '分词器上界' }[
      quote.text_input_source
    ]
  const quantities = Object.entries(quote.worst_case_usage).map(
    ([key, value]) => `${usageLabels[key] ?? key} ${value}`
  )
  return [
    {
      label: `${side}本次预扣报价`,
      value: <Amount atoms={quote.amount_atoms} currency={quote.currency} />,
    },
    ...('rate_card_id' in quote
      ? [
          {
            label: `${side}预扣价卡`,
            value:
              quote.matched_cliff_tier_index === null
                ? quote.rate_card_id
                : `${quote.rate_card_id} · 全量阶梯第 ${quote.matched_cliff_tier_index + 1} 档`,
          },
        ]
      : []),
    {
      label: `${side}报价用量`,
      value:
        [source, ...quantities].filter(Boolean).join(' · ') || '无计价用量',
    },
  ]
}

function reconciliationReason(reason: string | null | undefined) {
  return reconciliationReasonLabel(reason, '未留存')
}

function AttemptDetails({
  attempt,
  hold,
}: {
  attempt: RequestAttemptDiagnostic
  hold: Hold | null
}) {
  const supplier = hold?.supplierHolds?.find(
    (entry) => entry.attempt_id === attempt.attempt_id
  )
  const codes = attempt.provider_error
  const gateway = attempt.gateway_error
  const usage = attempt.billing_usage
  const rejectedUsage = attempt.usage_outside_authorization
  const input = attempt.input_reservation
  const hasInputPriceCeiling =
    input?.customer_price_ceiling !== undefined ||
    input?.supplier_price_ceiling !== undefined
  const limit = attempt.response_body_limit
  const finish = attempt.finish_reasons
    ?.map(
      ({ index, reason, category }) =>
        `${index === undefined ? '' : `候选 ${index} · `}${category === 'length' ? '长度限制 · ' : ''}${reason}`
    )
    .join('、')
  return (
    <details
      className='rounded-md border p-3'
      open={Boolean(
        gateway ||
        attempt.legacy_error ||
        supplier?.state === 'UNKNOWN' ||
        (attempt.upstream_status ?? 0) >= 400
      )}
    >
      <summary className='cursor-pointer text-sm font-medium'>
        {attempt.channel}
        {attempt.upstream_status === undefined
          ? ''
          : ` · HTTP ${attempt.upstream_status}`}
      </summary>
      <DetailList
        className='mt-3'
        items={[
          {
            label: '调用 ID',
            value: <CopyableText value={attempt.attempt_id} />,
          },
          {
            label: '上游 HTTP 状态',
            value:
              attempt.upstream_status ??
              (attempt.dispatch === 'not_sent' ? '未派发' : '未记录'),
          },
          ...(attempt.dispatch
            ? [
                {
                  label: '派发证据',
                  value: {
                    not_sent: '未派发',
                    uncertain: '未确认发送',
                    sent: '已发送',
                  }[attempt.dispatch],
                },
              ]
            : []),
          {
            label: '上游请求 ID',
            value: (
              <CopyableText
                value={
                  attempt.upstream_request_id ?? supplier?.provider_request_id
                }
              />
            ),
          },
          {
            label: '上游响应 ID',
            value: <CopyableText value={attempt.upstream_response_id} />,
          },
          {
            label: '上游终态',
            value:
              [attempt.upstream_response_status, attempt.terminal_event]
                .filter(Boolean)
                .join(' · ') || '未记录',
          },
          ...(attempt.response_body_complete ||
          attempt.upstream_protocol_complete
            ? [
                {
                  label: '上游响应读取',
                  value: attempt.upstream_protocol_complete
                    ? '已验证协议结束'
                    : '已读取完整响应体',
                },
              ]
            : []),
          { label: '停止原因', value: finish || '未记录' },
          ...(attempt.adapted_response_id
            ? [
                {
                  label: '适配后响应 ID',
                  value: <CopyableText value={attempt.adapted_response_id} />,
                },
              ]
            : []),
          ...(attempt.adapted_response_status || attempt.adapted_terminal_event
            ? [
                {
                  label: '适配后终态',
                  value: [
                    attempt.adapted_response_status,
                    attempt.adapted_terminal_event,
                  ]
                    .filter(Boolean)
                    .join(' · '),
                },
              ]
            : []),
          ...(attempt.adapted_finish_reasons?.length
            ? [
                {
                  label: '适配后停止原因',
                  value: attempt.adapted_finish_reasons
                    .map(({ reason }) => reason)
                    .join('、'),
                },
              ]
            : []),
          ...(attempt.adapted_provider_error
            ? [
                {
                  label: '适配后错误',
                  value:
                    [
                      attempt.adapted_provider_error.code,
                      attempt.adapted_provider_error.type,
                    ]
                      .filter(Boolean)
                      .join(' · ') || '未提供错误码',
                },
              ]
            : []),
          ...(codes
            ? [
                { label: '上游业务错误码', value: codes.code ?? '未提供' },
                ...(codes.retry_kind
                  ? [{ label: 'Provider 错误分类', value: codes.retry_kind }]
                  : []),
                ...(codes.rule_index !== undefined
                  ? [{ label: '命中时的合并规则索引', value: codes.rule_index }]
                  : []),
                ...(codes.rule_digest
                  ? [
                      {
                        label: '命中规则 SHA-256',
                        value: <CopyableText value={codes.rule_digest} />,
                      },
                    ]
                  : []),
                {
                  label: '上游错误类型与来源',
                  value: [
                    codes.type,
                    { header: '响应头', body: '响应体', event: '流式事件' }[
                      codes.source
                    ],
                  ]
                    .filter(Boolean)
                    .join(' · '),
                },
                ...(codes.summary
                  ? [{ label: '上游错误说明', value: codes.summary }]
                  : []),
              ]
            : []),
          ...(attempt.upstream_business_code &&
          attempt.upstream_business_code !== codes?.code
            ? [
                {
                  label: '上游业务状态码',
                  value: attempt.upstream_business_code,
                },
              ]
            : []),
          ...(gateway
            ? [
                { label: '网关错误码', value: gateway.code },
                {
                  label: '网关错误阶段',
                  value:
                    gateway.stage === 'unrecorded' ? '未留存' : gateway.stage,
                },
                ...(gateway.message
                  ? [{ label: '网关错误说明', value: gateway.message }]
                  : []),
              ]
            : []),
          ...(attempt.legacy_error
            ? [
                { label: '历史错误码', value: attempt.legacy_error.code },
                ...(attempt.legacy_error.message
                  ? [
                      {
                        label: '历史错误说明',
                        value: attempt.legacy_error.message,
                      },
                    ]
                  : []),
              ]
            : []),
          ...(usage
            ? [
                {
                  label: '计费证据',
                  value: usageStates[usage.status] ?? usage.status,
                },
                ...(usage.source
                  ? [
                      {
                        label: '计费证据来源',
                        value:
                          {
                            observed: '上游或协议计量',
                            estimated: '估算',
                            observed_partial: '已观察部分用量',
                          }[usage.source] ?? usage.source,
                      },
                    ]
                  : []),
                ...(usage.estimated_dimensions?.length
                  ? [
                      {
                        label: '结算估算维度',
                        value: usage.estimated_dimensions
                          .map((key) => usageLabels[key] ?? key)
                          .join('、'),
                      },
                    ]
                  : []),
                ...(usage.missing_dimensions?.length
                  ? [
                      {
                        label: '缺少的计费维度',
                        value: usage.missing_dimensions.join('、'),
                      },
                    ]
                  : []),
              ]
            : []),
          ...Object.entries(attempt.settlement_estimate ?? {}).map(
            ([key, trace]) => ({
              label: `${usageLabels[key] ?? key} 估算过程`,
              value: `${estimateMethods[trace.method]} ${trace.initial} → 限额后 ${trace.limited} → 预扣内 ${trace.fitted} Token`,
            })
          ),
          ...(rejectedUsage
            ? [
                {
                  label:
                    rejectedUsage.source === 'estimated'
                      ? '估算用量超出授权'
                      : '上游回报用量超出授权',
                  value: Object.entries(rejectedUsage.usage)
                    .map(
                      ([key, value]) => `${usageLabels[key] ?? key} ${value}`
                    )
                    .join(' · '),
                },
              ]
            : []),
          ...(input
            ? [
                {
                  label: '出站可见输入估算',
                  value: `${input.visible_tokens} Token`,
                },
                ...contextItems(input),
                ...(input.tokenizer_input_tokens !== undefined
                  ? [
                      {
                        label: '本地分词器计数',
                        value: `${input.tokenizer_input_tokens} Token`,
                      },
                    ]
                  : []),
                ...(input.tokenizer_bound
                  ? [
                      'fallback' in input.tokenizer_bound
                        ? {
                            label: '未使用分词器上界',
                            value: {
                              profile_mismatch: '渠道、模型或分词器版本不匹配',
                              unsupported_request: '请求超出已验证范围',
                              count_unavailable: '未取得有效计数',
                              bound_exceeded: '实报曾超过上界，已停用',
                              check_unavailable: '无法确认上界是否仍有效',
                              revision_unavailable: '插件版本不可用',
                            }[input.tokenizer_bound.fallback],
                          }
                        : {
                            label: '分词器输入上界',
                            value: `${input.tokenizer_bound.tokens} Token · 含额外开销上限 ${input.tokenizer_bound.max_extra_tokens} Token · 模型修订 ${input.tokenizer_bound.model_revision}`,
                          },
                    ]
                  : []),
                ...(input.provider_input_tokens !== undefined
                  ? [
                      {
                        label: '供应商输入计数',
                        value: `${input.provider_input_tokens} Token`,
                      },
                    ]
                  : []),
                ...(input.media_estimate_tokens > 0
                  ? [
                      {
                        label: '媒体输入近似值',
                        value: `${input.media_estimate_tokens} Token`,
                      },
                    ]
                  : []),
                ...(input.wire_text_estimate_tokens !== undefined ||
                hasInputPriceCeiling
                  ? [
                      {
                        label: '预扣候选输入估算',
                        value:
                          input.wire_text_estimate_tokens === undefined
                            ? '按价卡上限预留'
                            : `${input.wire_text_estimate_tokens} Token · 出站文本估算`,
                      },
                    ]
                  : []),
                ...(input.customer_price_ceiling !== undefined
                  ? [
                      {
                        label: '客户价卡输入上限',
                        value: `${input.customer_price_ceiling} Token`,
                      },
                    ]
                  : []),
                ...(input.supplier_price_ceiling !== undefined
                  ? [
                      {
                        label: '上游价卡输入上限',
                        value: `${input.supplier_price_ceiling} Token`,
                      },
                    ]
                  : []),
              ]
            : []),
          ...(attempt.reservation_policy
            ? [
                {
                  label: '请求预扣策略',
                  value: `${attempt.reservation_policy.mode === 'STRICT' ? '严格模式' : '常规模式'} · ${attempt.reservation_policy.rule_names.join('、') || '平台默认'}`,
                },
                ...quoteItems(
                  '客户',
                  attempt.reservation_policy.customer_quote
                ),
                ...quoteItems(
                  '供应商',
                  attempt.reservation_policy.supplier_quote
                ),
                ...(attempt.reservation_policy.clamp_reasons.length
                  ? [
                      {
                        label: '降额原因',
                        value: (
                          <div className='grid gap-1'>
                            {attempt.reservation_policy.clamp_reasons.map(
                              (reason) => (
                                <span key={reason}>
                                  {clampReasonLabels[reason]}
                                </span>
                              )
                            )}
                          </div>
                        ),
                      },
                    ]
                  : []),
              ]
            : []),
          ...(attempt.requested_output_tokens
            ? [
                {
                  label: '客户端请求的输出上限',
                  value: `${attempt.requested_output_tokens} Token`,
                },
              ]
            : []),
          ...(attempt.dispatch === 'sent' && attempt.sent_output_tokens
            ? [
                {
                  label: '发给上游的输出上限',
                  value: `${attempt.sent_output_tokens} Token${attempt.output_limit_source ? ` · ${limitSources[attempt.output_limit_source] ?? attempt.output_limit_source}` : ''}`,
                },
              ]
            : []),
          ...(attempt.reserved_output_tokens !== undefined
            ? [
                {
                  label: '预扣计算的输出上限',
                  value: `${attempt.reserved_output_tokens} Token`,
                },
              ]
            : []),
          ...(limit
            ? [
                {
                  label: '网关响应体字节上限',
                  value: `${limit.limit_bytes} 字节${limit.observed_bytes_at_least ? ` · 已读取至少 ${limit.observed_bytes_at_least} 字节` : limit.declared_bytes ? ` · 上游声明 ${limit.declared_bytes} 字节` : ''}`,
                },
              ]
            : []),
          ...(supplier
            ? [
                {
                  label: '供应商账务状态',
                  value: <StatusBadge domain='hold' value={supplier.state} />,
                },
              ]
            : []),
          ...(supplier?.state === 'UNKNOWN' ||
          (supplier?.state === 'HELD' && hold?.state === 'UNKNOWN')
            ? [
                {
                  label: '供应商对账原因',
                  value: reconciliationReason(
                    attempt.reconciliation_reason ??
                      (hold?.reconciliationReason === 'hold_expired'
                        ? 'hold_expired'
                        : null)
                  ),
                },
              ]
            : []),
          ...(attempt.upstream_model
            ? [{ label: '上游模型', value: attempt.upstream_model }]
            : []),
          ...(attempt.provider_name || attempt.provider_version
            ? [
                {
                  label: 'Provider 版本',
                  value: [attempt.provider_name, attempt.provider_version]
                    .filter(Boolean)
                    .join(' · '),
                },
              ]
            : []),
          ...(attempt.provider_plugin_id
            ? [
                {
                  label: 'Provider 插件 ID',
                  value: <CopyableText value={attempt.provider_plugin_id} />,
                },
              ]
            : []),
          ...(attempt.route_id
            ? [
                {
                  label: '路由 ID',
                  value: <CopyableText value={attempt.route_id} />,
                },
              ]
            : []),
        ]}
      />
    </details>
  )
}

function VideoTaskDetails({
  task,
}: {
  task: NonNullable<RequestDiagnosticSummary['video_task']>
}) {
  const poll = task.poll
  return (
    <section className='space-y-2' aria-label='视频任务诊断'>
      <h3 className='font-medium'>视频任务诊断</h3>
      <DetailList
        items={[
          {
            label: '任务操作',
            value: { poll: '轮询', cancel: '取消', list: '查询列表' }[
              task.action
            ],
          },
          ...(task.task_id
            ? [
                {
                  label: '视频任务 ID',
                  value: <CopyableText value={task.task_id} />,
                },
              ]
            : []),
          ...(task.status
            ? [
                {
                  label: '任务状态',
                  value: <StatusBadge domain='task' value={task.status} />,
                },
              ]
            : []),
          ...(task.submission_request_id
            ? [
                {
                  label: '提交请求',
                  value: (
                    <Link
                      className='text-primary underline'
                      to='/requests/$requestId'
                      params={{ requestId: task.submission_request_id }}
                    >
                      原提交请求账务
                    </Link>
                  ),
                },
              ]
            : []),
          ...(poll
            ? [
                { label: '轮询 ID', value: <CopyableText value={poll.id} /> },
                {
                  label: '派发证据',
                  value: {
                    not_sent: '未派发',
                    uncertain: '未确认发送',
                    sent: '已发送',
                  }[poll.dispatch],
                },
                {
                  label: '上游 HTTP 状态',
                  value:
                    poll.upstream_status === undefined
                      ? '未记录'
                      : `HTTP ${poll.upstream_status}`,
                },
                ...(poll.upstream_request_id
                  ? [
                      {
                        label: '上游请求 ID',
                        value: (
                          <CopyableText value={poll.upstream_request_id} />
                        ),
                      },
                    ]
                  : []),
                ...(poll.provider_name || poll.provider_version
                  ? [
                      {
                        label: 'Provider 版本',
                        value: [poll.provider_name, poll.provider_version]
                          .filter(Boolean)
                          .join(' · '),
                      },
                    ]
                  : []),
                ...(poll.observed_task_status
                  ? [
                      {
                        label: '上游任务状态',
                        value: (
                          <StatusBadge
                            domain='task'
                            value={poll.observed_task_status}
                          />
                        ),
                      },
                    ]
                  : []),
                ...(poll.provider_error?.code
                  ? [
                      {
                        label: '上游业务错误码',
                        value: poll.provider_error.code,
                      },
                    ]
                  : []),
                ...(poll.provider_error?.rule_digest
                  ? [
                      {
                        label: '命中规则 SHA-256',
                        value: (
                          <CopyableText
                            value={poll.provider_error.rule_digest}
                          />
                        ),
                      },
                    ]
                  : []),
              ]
            : []),
        ]}
      />
    </section>
  )
}

export function RequestDiagnosticsSection({
  diagnostics,
  hold,
}: {
  diagnostics: RequestDiagnostics | null | undefined
  hold: Hold | null
}) {
  const request = diagnostics?.request
  return (
    <SectionCard title='请求结果'>
      <DetailList
        items={[
          {
            label: '请求交付',
            value: request?.outcome
              ? outcomes[request.outcome]
              : request?.error_code
                ? '失败'
                : '未留存',
          },
          {
            label: '客户端 HTTP 状态',
            value: request?.client_http_status ?? '未留存',
          },
          ...gatewayHttpDetails(request),
          ...(request?.status !== undefined &&
          request.client_http_status !== request.status
            ? [{ label: '网关终止状态', value: request.status }]
            : []),
          ...(request?.terminal_error_code
            ? [
                {
                  label:
                    request.client_transport === 'sse'
                      ? 'SSE 终止错误'
                      : '客户端错误码',
                  value: request.terminal_error_code,
                },
              ]
            : []),
          ...(request?.error_code &&
          request.error_code !== request.terminal_error_code
            ? [{ label: '请求记录错误码', value: request.error_code }]
            : []),
          ...(request?.error_message
            ? [{ label: '请求错误说明', value: request.error_message }]
            : []),
          ...(hold
            ? [
                {
                  label: '客户账务状态',
                  value: <StatusBadge domain='hold' value={hold.state} />,
                },
              ]
            : []),
          ...(hold?.state === 'UNKNOWN'
            ? [
                {
                  label: '客户对账原因',
                  value: reconciliationReason(hold.reconciliationReason),
                },
              ]
            : []),
        ]}
      />
      <ClientParameters parameters={request?.client_parameters} />
      {request?.video_task && <VideoTaskDetails task={request.video_task} />}
      {diagnostics?.attempts.map((attempt) => (
        <AttemptDetails
          key={attempt.attempt_id}
          attempt={attempt}
          hold={hold}
        />
      ))}
    </SectionCard>
  )
}
