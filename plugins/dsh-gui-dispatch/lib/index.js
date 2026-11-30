/**
 * dsh-gui-dispatch — Host half.
 *
 * Lets one GUI session hand a task to another GUI session through the SAME
 * channel the GUI itself uses (`ctx.sessionController.prompt`), so the message
 * lands in the target session live, is visible in its GUI, and runs there.
 *
 * Design notes:
 *  - Runs inside the Host process, so no Inspector / no extra network port is
 *    needed. Everything is an in-process service call.
 *  - Only the final assistant text is returned (truncated) — never the event
 *    stream — to keep multi-session round-trips cheap in tokens.
 *  - Configuration (workspaces → sessions) is persisted as plain JSON under
 *    `$DSH_HOME/gui-dispatch/config.json`.
 *
 * @module gui-dispatch
 */
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { readFileSync } from 'node:fs'
import Schema from '@deepseek-ai/schemastery'
import { installOutbox } from './outbox.js'
import { readBuildInfo } from './build-info.js'
import { createApprovedDispatchHost } from './approved-dispatch-host.js'
import { MAX_COMMAND_BYTES, boardFailure } from './dispatch-canvas-state.js'
import { createPersistentBuffer, enqueuePersistent, persistentSize } from './report-buffer-persist.js'
import { createRateLimiter, loadLearned } from './report-rate-limit.js'
import { createUnconfirmedStore, unconfirmedSize, listUnconfirmed, confirmDelivery, discardDelivery, moveToUnconfirmed, pruneUnconfirmed } from './report-unconfirmed.js'
import { createLinePool, acquireLine, releaseLine, lineUsageOf, resetLinePool } from './line-queue.js'
import { readAuditTail, filterSuppressed, MAX_TAIL_LINES } from './audit-reader.js'
import { resolveAvatarDataUri } from './avatar.js'
import { createCredentialResolver, createDirectSender, shouldUseDirectSend } from './direct-send.js'
import { createEventHub, collectSessionIds, diffSessionIds } from './event-hub.js'
import { makeEnvelope, envelopeToText, clipAtWordBoundary, redactImperative, parseEnvelopeText } from './aim-envelope.js'
import { createTurnStats, noteEvent, latestTurnStats } from './turn-stats.js'
import { DEFAULT_SUPPRESS_CONFIG, createSuppressState, decideSuppress, recordReport, resolveSuppressConfig } from './report-suppress.js'
import { routeEnvelope } from './aim-router.js'
import { createReportConsumer, runConsumerOnce } from './report-consumer.js'
import {
  KEEPALIVE_RECHECK_MS,
  createKeepAliveState,
  recordProbe,
  shouldWake,
  KEEPALIVE_OFFLINE_THRESHOLD_MS,
  KEEPALIVE_MAX_PER_DAY,
  KEEPALIVE_MAX_CONSECUTIVE_FAILURES,
  recordWakeAttempt,
  keepAliveText,
} from './keepalive.js'
import { canCall, compileRules, diffRules, writeCommState, readCommState, commStatePath, evaluateEdges, sanitizeLabel } from './comm-core.js'
import {
  FALLBACK_MAX_CHARS,
  FALLBACK_WAIT_MS,
  normalizeSessionId,
  findTarget,
  truncate,
  turnEndSeq,
  lastAssistantText,
  userMessageSeq,
  normalizeWorkspace,
  migrateConfig,
  configPath,
  normalizeSessionEntry,
  loadConfig,
  saveConfig,
  compileParameters,
  isReceiptText,
  shouldSendReceipt,
  assertNotSelfDispatch,
  formatSendResult,
  isAgentIdle,
  ReceiptGuard,
  AuditLog,
  DispatchCache,
  resolveHome,
  assertReplyTargetAllowed,
  replyTargetFlag,
  isSelfReply,
} from './core.js'

export const name = 'gui-dispatch'
export const inject = ['tools', 'webServer']


/**
 * Row config. Must be a Schemastery schema (NOT raw JSON Schema): the loader
 * validates `config:` in the bundle patch against this export, and a plain
 * object makes the row `unsupported`.
 */
export const Config = Schema.object({
  defaultMaxChars: Schema.number().default(FALLBACK_MAX_CHARS),
  defaultWaitMs: Schema.number().default(FALLBACK_WAIT_MS),
  // Loader-validated configuration defaults to A. Legacy operation requires an explicit opt-out.
  explicitApproval: Schema.boolean().default(true),
  // 汇报抑制：入队前判定，避免打扰。UI 暂未暴露，先由配置文件生效。
  suppress: Schema.object({
    shortTurnMs: Schema.number().default(DEFAULT_SUPPRESS_CONFIG.shortTurnMs),
    perSession10min: Schema.number().default(DEFAULT_SUPPRESS_CONFIG.perSession10min),
    quietHours: Schema.object({
      start: Schema.string().default(DEFAULT_SUPPRESS_CONFIG.quietHours.start),
      end: Schema.string().default(DEFAULT_SUPPRESS_CONFIG.quietHours.end),
    }),
  }),
})

// Effective defaults; apply() overrides these from the row config.
let DEFAULT_MAX_CHARS = FALLBACK_MAX_CHARS
let DEFAULT_WAIT_MS = FALLBACK_WAIT_MS
const POLL_MS = 400

/**
 * SSE 订阅中心。
 *
 * 整个插件只关心一件事：会话集合变了。所以一个实例就够，不按会话分流。
 */
const eventHub = createEventHub()
/** 换行符常量（避免在补丁脚本里写转义被吞掉）。 */
const NEWLINE = '\n'

/** Never-aborting signal for internal waits that no caller can cancel. */
const NEVER_ABORT = new AbortController()

/* ------------------------------------------------------------------ *
 * timers
 * ------------------------------------------------------------------ */

/**
 * Await a delay, rejecting early when the abort signal fires.
 *
 * @param {number} ms delay in milliseconds
 * @param {AbortSignal} signal cancellation signal
 * @returns {Promise<void>} resolves after the delay
 */
function sleep(ms, signal) {
  // HTTP 路由没有调用方 signal（undefined），旧实现直接读 signal.aborted 会抛
  // TypeError，表现为 wait:true 走 HTTP 时 400。缺省按"永不取消"处理。
  const effective = signal ?? NEVER_ABORT.signal
  return new Promise((resolve, reject) => {
    if (effective.aborted) return reject(effective.reason instanceof Error ? effective.reason : new Error('aborted'))
    const timer = setTimeout(() => {
      cleanup()
      resolve()
    }, ms)
    // unref：等待本身不应独占进程生命周期。
    // 异步回执 watcher 用 NEVER_ABORT 反复 sleep，不 unref 会把测试进程拖住。
    if (timer && typeof timer.unref === 'function') timer.unref()
    const onAbort = () => {
      cleanup()
      reject(signal.reason instanceof Error ? signal.reason : new Error('aborted'))
    }
    const cleanup = () => {
      clearTimeout(timer)
      effective.removeEventListener('abort', onAbort)
    }
    effective.addEventListener('abort', onAbort, { once: true })
  })
}

/**
 * 把唤醒失败的原因翻译成用户能一眼看懂的报错。
 *
 * 唤醒内部也会走一次投递，因此「线全忙」会被包进唤醒失败里，看起来像会话掉线。
 * 这里把它拆出来，直接报 line-saturated。
 *
 * @param {unknown} reason 唤醒失败原因
 * @param {number} lineCount 该会话配置的线数
 * @returns {{message: string, code: string}} 面向调用方的错误
 */
export function describeWakeFailure(reason, lineCount) {
  const text = String(reason ?? 'timeout')
  const saturated = /line-saturated|对话线全部忙碌/.test(text)
  if (saturated) {
    return {
      message: '该会话的 ' + lineCount + ' 条对话线全部忙碌（comm/line-saturated），请稍后重试',
      code: 'comm/line-saturated',
    }
  }
  return {
    message: '目标会话离线且自动唤醒失败（' + text + '），请手动唤醒后重试',
    code: 'comm/wake-failed',
  }
}

/* ------------------------------------------------------------------ *
 * service
 * ------------------------------------------------------------------ */

function createService(ctx, pluginConfig) {
  let config = loadConfig()

  function getSessionController() {
    const controller = ctx.get('sessionController')
    if (!controller || typeof controller.prompt !== 'function') {
      throw new Error('sessionController service is unavailable')
    }
    return controller
  }

  function liveSession(sessionId) {
    const sessions = ctx.get('sessions')
    if (!sessions || typeof sessions.get !== 'function') return undefined
    return sessions.get(sessionId)
  }

  function liveAgent(sessionId) {
    const agents = ctx.get('agents')
    if (!agents || typeof agents.get !== 'function') return undefined
    return agents.get(sessionId)
  }

  /** Wait until a live agent leaves `running`; cold/unknown sessions count as idle. */
  async function waitUntilIdle(sessionId, timeoutMs = 120000) {
    const deadline = Date.now() + Math.max(0, timeoutMs)
    for (;;) {
      const agent = liveAgent(sessionId)
      if (!agent || agent.status === 'idle') return true
      if (Date.now() >= deadline) return false
      await sleep(400, NEVER_ABORT.signal)
    }
  }

  /**
   * Deliver one prompt with busy-state resilience. The session controller
   * refuses a prompt while its agent is between steps ("prompt rejected" /
   * agent-busy), so wait for idle and retry instead of losing the message.
   */
  async function promptResilient(request, timeoutMs, signal) {
    const controller = getSessionController()
    const budget = Number.isFinite(timeoutMs) && timeoutMs > 0 ? Math.min(timeoutMs, 180000) : 60000
    let lastError
    for (let attempt = 1; attempt <= 8; attempt += 1) {
      await waitUntilIdle(request.sessionId, budget)
      try {
        return await controller.prompt(request, signal ?? AbortSignal.timeout(budget))
      } catch (error) {
        lastError = error
        const message = String(error?.message ?? error)
        if (!/prompt rejected|agent-busy|writer-held/i.test(message)) throw error
        await sleep(600 * attempt, signal ?? NEVER_ABORT.signal)
      }
    }
    throw lastError
  }

  /**
 * Poll until the dispatched turn ends.
 *
 * @param {string} sessionId live session id
 * @param {number} baseline turn-end sequence at dispatch time
 * @param {number} timeoutMs wait budget
 * @param {AbortSignal} signal cancellation
 * @param {string} requestId dispatch marker
 * @returns {Promise<{ended: boolean, via: string, marker: number}>} outcome
 */
async function waitForTurn(sessionId, baseline, timeoutMs, signal, requestId) {
    const started = Date.now()
    const limit = Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : DEFAULT_WAIT_MS
    let marker = 0
    // P0-2: an idle (or cold/absent) agent cannot emit a new turn/end, so
    // polling would spin until the timeout. Report idle immediately — but only
    // when nothing is running AND no new marker could appear.
    if (!requestId && isAgentIdle(liveAgent(sessionId))) {
      return { ended: true, via: 'idle', marker: 0 }
    }
    // Primary: wait for this dispatch's own user message, then its turn end.
    // This works for cold sessions too, where a stale turn/end from earlier
    // history would otherwise be mistaken for the new turn.
    while (Date.now() - started < limit) {
      const session = liveSession(sessionId)
      if (session) {
        if (!marker && requestId) marker = userMessageSeq(session, requestId)
        const endSeq = turnEndSeq(session)
        if (marker > 0) {
          if (endSeq > marker) return { ended: true, via: 'session-log', marker }
        } else if (Date.now() - started > 10000 && endSeq > baseline) {
          // Fallback only when the marker cannot be observed at all.
          return { ended: true, via: 'session-log-fallback', marker: 0 }
        }
      }
      await sleep(POLL_MS, signal)
    }
    return { ended: false, via: 'timeout', marker }
  }

  /* ---------------- receipts (主动回传) ---------------- */

  // P0-6: TTL-bounded, dispatchId-keyed bookkeeping. The old plain Sets grew
  // forever and keyed suppression by replyTo, so two concurrent dispatches to
  // the same recipient cancelled each other's receipt.
  const receiptGuard = new ReceiptGuard()
  // M2-1: append-only audit trail beside the config.
  const audit = new AuditLog(join(resolveHome(), 'gui-dispatch', 'audit.jsonl'))
  // 汇报抑制：回合统计 + 频率/夜间判定，全部纯内存、时钟注入。
  const turnStats = createTurnStats()
  const suppressState = createSuppressState()
  const suppressConfig = resolveSuppressConfig(pluginConfig?.suppress)

  /**
   * 宿主里当前存在的会话 id 快照。
   *
   * null = 还没取到（首轮之前）。此时投影【不输出】 exists，
   * 让客户端按「未知」处理而不是把所有会话藏起来。
   *
   * @type {Set<string>|null}
   */
  let knownSessionIds = null

  /**
   * Direct-to-Feishu sender.
   *
   * Credentials are read per call and kept in memory only: this module never
   * logs or persists the secret, and it lives only long enough to mint a
   * tenant access token.
   */
  const directSender = createDirectSender({
    http: async (url, init, timeoutMs) => {
      // Timeout enforced here so the sender can treat it as an UNKNOWN outcome.
      const controller = new AbortController()
      const timer = setTimeout(() => controller.abort(), timeoutMs)
      if (timer && typeof timer.unref === 'function') timer.unref()
      try {
        const response = await fetch(url, { ...init, signal: controller.signal })
        const body = await response.json().catch(() => ({}))
        return { status: response.status, body }
      } catch {
        // Abort or network error: the request MAY already have been delivered.
        return { timedOut: true }
      } finally {
        clearTimeout(timer)
      }
    },
    loadCredentials: createCredentialResolver({
      readChannelsFile: () => readFileSync(join(resolveHome(), 'dsh-im-connect', 'channels.json'), 'utf8'),
      resolveRef: async (ref) => {
        const credentials = ctx.get('credentials')
        if (!credentials || typeof credentials.resolve !== 'function') return undefined
        return credentials.resolve(ref)
      },
    }),
  })
  // M2-3: replay a repeat dispatchId instead of delivering twice.
  const dispatchCache = new DispatchCache()
  // 通讯口: the compiled runtime rules. `config` is the UI source of truth;
  // this table is its compiled artefact. `canCall` verifies the two agree.
  /** @type {any} */
  let commRules = compileRules(config)

  /**
   * 多对话线池：出站排队位，不代表并行。纯内存，重载清空。
   */
  const linePool = createLinePool()

  /**
   * 汇报缓冲区（三级缓冲第三级接线）。
   *
   * 落盘汇报不再直发，而是入队；由一个串行消费者按完成时间逐条送出。
   * 这样多会话同时完成时，IM 侧看到的是有先后的序列而不是并发风暴。
   */
  // 第一级：落盘持久队列（jsonl），重启可恢复。
  const reportBuffer = createPersistentBuffer({
    file: join(resolveHome(), 'gui-dispatch', 'report-queue.jsonl'),
    maxLength: config.workspaces[0]?.reportBuffer?.maxLength,
  })
  // 自适应限流器：学到的值持久化，重启不必重新撞墙。
  // 第三级：待确认区。超时等「结果未知」的汇报移到这里，不直接丢。
  const unconfirmedStore = createUnconfirmedStore({
    file: join(resolveHome(), 'gui-dispatch', 'report-unconfirmed.jsonl'),
  })
  const reportLimiter = createRateLimiter({
    file: join(resolveHome(), 'gui-dispatch', 'report-rate.json'),
  })
  loadLearned(reportLimiter)
  let reportSent = 0
  /** 最近一次汇报投递失败的 epoch ms（0 = 从未失败）。 */
  let lastReportFailureAt = 0
  const reportConsumer = createReportConsumer({
    buffer: reportBuffer,
    limiter: reportLimiter,
    unconfirmed: unconfirmedStore,
    send: (item) => sendReportItem(item),
    minIntervalMs: config.workspaces[0]?.reportBuffer?.minIntervalMs,
    maxRetries: config.workspaces[0]?.reportBuffer?.maxRetries,
    timeoutMs: config.workspaces[0]?.reportBuffer?.timeoutMs,
  })

  /**
   * Deliver one queued report. Runs through the internal channel so the comm
   * gate does not block system notifications (P0-1).
   *
   * @param {any} item queued report
   * @returns {Promise<{ok: boolean, reason?: string}>} outcome
   */
  async function sendReportItem(item) {
    try {
      await send({
        sessionId: item.reportTo,
        text: item.text,
        wait: false,
        callback: false,
        internal: true,
        // 【关键】用条目 id 做稳定 dispatchId。
        // 之前不传，send() 每次生成新 randomUUID，
        // 导致重试无法命中幂等缓存，同一条内容被反复投递。
        dispatchId: 'report-' + item.id,
      }, undefined)
      return { ok: true }
    } catch (error) {
      return { ok: false, reason: String(error?.message ?? error) }
    }
  }

  /**
   * Record one finished turn's report for serial delivery.
   *
   * @param {any} payload outbox notification payload
   * @returns {{queued: boolean, dropped: any|null}} outcome
   */
  function queueReport(payload) {
    const result = enqueuePersistent(reportBuffer, {
      sessionId: payload.sessionId,
      sessionName: payload.sessionName,
      reportTo: payload.reportTo,
      finishedAt: payload.finishedAt ?? Date.now(),
      summary: payload.summary ?? '',
      outboxPath: payload.path,
      text: payload.text,
    })
    return { queued: result.accepted, dropped: result.dropped }
  }

  /**
   * Drain the queue once and audit the outcome.
   *
   * @returns {Promise<{sent: number, failed: number, dropped: number}>} summary
   */
  async function drainReports() {
    const run = await runConsumerOnce(reportConsumer)
    reportSent += run.sent
    // 面板用：最近一次汇报投递失败的时间（成功不清零，失败才更新）。
    if (run.failed.length > 0) lastReportFailureAt = Date.now()
    for (const item of run.dropped) {
      audit.record({
        dispatchId: 'report-buffer',
        action: 'error',
        caller: 'buffer',
        target: item.reportTo ?? null,
        status: 'report-dropped',
        elapsedMs: 0,
        hop: 0,
      })
    }
    for (const item of run.failed) {
      audit.record({
        dispatchId: 'report-buffer',
        action: 'error',
        caller: 'buffer',
        target: item.reportTo ?? null,
        status: 'report-failed',
        elapsedMs: 0,
        hop: 0,
      })
    }
    return { sent: run.sent, failed: run.failed.length, dropped: run.dropped.length }
  }

  /**
   * 探活与唤醒运行时状态。内存态：重启不复活旧的「曾离线」结论。
   */
  const keepAlive = createKeepAliveState()

  /**
   * Extract a session id from one element of sessionPersistence.list().
   *
   * Mirrors the host's own normalizer (dsh-config-manager/src/index.ts:800):
   *   - if element.header is an object carrying a non-empty string id, use that
   *   - otherwise fall back to element.id
   *   - neither yields an id -> the element is unresolvable (not absent)
   *
   * @param {unknown} element one listed element
   * @returns {string|undefined} session id, or undefined when unrecognisable
   */
  function listedSessionIdOf(element) {
    if (!element || typeof element !== 'object') return undefined
    const record = /** @type {any} */ (element)
    const nested = record.header
    if (nested && typeof nested === 'object' && typeof nested.id === 'string' && nested.id !== '') {
      return nested.id
    }
    if (typeof record.id === 'string' && record.id !== '') return record.id
    return undefined
  }

  /**
   * Validate a proposed reportTo target.
   *
   * 汇报对象配错是「静默丢消息」的错：配了收不到汇报，事后还查不出原因。
   * 所以三档一律拒绝，不做「先存进去再警告」。
   *
   * @param {unknown} value proposed reportTo (empty string clears it)
   * @returns {Promise<{ok: true} | {ok: false, error: string}>} verdict
   */
  async function validateReportTo(value) {
    // 空字符串是「清空汇报对象」的合法语义。
    if (value === '') return { ok: true }

    // 第 1 档：格式
    const normalized = normalizeSessionId(value)
    if (!normalized) {
      return {
        ok: false,
        error: '汇报对象格式不对：必须以 session- 或 im: 开头（例如 im:feishu_xxx:dm:xxx 或 session-xxxxxxxx）',
      }
    }

    // 第 2 档 / 第 3 档：存在性（服务失败也拒绝）
    const store = ctx.get('sessionPersistence')
    if (!store || typeof store.list !== 'function') {
      return { ok: false, error: '会话服务暂不可用（sessionPersistence 未挂载），请稍后重试' }
    }
    let elements
    try {
      elements = await store.list()
    } catch (error) {
      return {
        ok: false,
        error: '会话服务暂不可用，稍后重试（' + String(error?.message ?? error) + '）',
      }
    }
    if (!Array.isArray(elements)) {
      return { ok: false, error: '会话服务暂不可用（返回格式异常），请稍后重试' }
    }

    // 元素形状归一。宿主返回的有两种形态（照抄 dsh-config-manager/src/index.ts:800
    // 的 normalizeListedSession，它已在真机上验证过）：
    //   handle 形态 = { header: { id } }
    //   legacy 形态 = { id }
    // 只比对 element.id 会把嵌套形态全部判成「不存在」，导致任何 reportTo 都存不进去。
    let resolved = 0
    let matched = false
    for (const element of elements) {
      const id = listedSessionIdOf(element)
      if (id === undefined) continue
      resolved += 1
      if (id === normalized) matched = true
    }

    // 整批一个都认不出：语义是「服务形状不认识」，不是「会话不存在」。
    // 报「不存在」会误导用户去改一个本来就对的 id。
    // 注意区分：空列表是确定事实（本机确实没有会话），应报「不存在」。
    if (resolved === 0 && elements.length > 0) {
      return { ok: false, error: '会话服务暂不可用（无法识别会话列表格式），请稍后重试' }
    }

    if (!matched) {
      return {
        ok: false,
        error: '目标会话不存在：' + normalized + ' 可能是已归档或未登记，请检查后再填',
      }
    }
    return { ok: true }
  }

  /**
   * Passive probe: read agent liveness for every session in the book.
   *
   * Deliberately does NOT dispatch anything. A probe is free; a turn is not.
   *
   * @returns {{online: number, offline: number, checkedAt: string}} summary
   */
  function probeAll() {
    const now = Date.now()
    let online = 0
    let offline = 0
    for (const workspace of config.workspaces) {
      for (const session of workspace.sessions) {
        const isOnline = Boolean(liveAgent(session.id))
        recordProbe(keepAlive, session.id, { online: isOnline, now })
        if (isOnline) online += 1
        else offline += 1
      }
    }
    return { online, offline, checkedAt: new Date(now).toISOString() }
  }

  /**
   * Wake one sleeping session with the minimal heartbeat.
   *
   * Runs through the normal dispatch path so the turn is indistinguishable from
   * real traffic, but with receipts disabled and an isolated dispatch id.
   *
   * @param {any} session session entry from the book
   * @returns {Promise<{ok: boolean, reason: string|null}>} outcome
   */
  /**
   * Wait until the target reports a live agent, bounded.
   *
   * @param {string} sessionId target session
   * @param {number} maxWaitMs budget
   * @returns {Promise<boolean>} true when it came online
   */
  async function waitUntilOnline(sessionId, maxWaitMs) {
    const startedAt = Date.now()
    while (Date.now() - startedAt < maxWaitMs) {
      if (liveAgent(sessionId)) return true
      await new Promise((resolve) => {
        const t = setTimeout(resolve, 200)
        if (t && typeof t.unref === 'function') t.unref()
      })
    }
    return Boolean(liveAgent(sessionId))
  }

  async function wakeSession(session) {
    const startedAt = Date.now()
    try {
      await dispatchOnce({
        sessionId: session.id,
        text: keepAliveText(),
        wait: false,
        callback: false,
        maxChars: 8,
        // 心跳自身绝不触发唤醒，否则会递归。
        noWake: true,
      }, undefined, 'keepalive-' + randomUUID())
      const verdict = recordWakeAttempt(keepAlive, session.id, { ok: true, now: Date.now() })
      audit.record({
        dispatchId: 'keepalive',
        action: 'send',
        caller: 'keepalive',
        target: session.id,
        status: 'keepalive-wake',
        elapsedMs: Date.now() - startedAt,
        hop: 0,
      })
      console.warn('gui-dispatch: keepalive wake ok', { sessionId: session.id, dayCount: verdict.dayCount })
      return { ok: true, reason: null }
    } catch (error) {
      const reason = String(error?.message ?? error)
      const verdict = recordWakeAttempt(keepAlive, session.id, { ok: false, now: Date.now() })
      audit.record({
        dispatchId: 'keepalive',
        action: 'error',
        caller: 'keepalive',
        target: session.id,
        status: 'keepalive-fail',
        elapsedMs: Date.now() - startedAt,
        hop: 0,
      })
      console.warn('gui-dispatch: keepalive wake failed', { sessionId: session.id, reason })

      // 连续失败达到阈值：停用该会话的 keepAlive 并告警。
      if (verdict.shouldDisable) {
        try {
          mutate((draft) => {
            for (const workspace of draft.workspaces) {
              const hit = workspace.sessions.find((x) => x.id === session.id)
              if (hit) hit.keepAlive = false
            }
          })
          audit.record({
            dispatchId: 'keepalive',
            action: 'error',
            caller: 'keepalive',
            target: session.id,
            status: 'keepalive-disabled',
            elapsedMs: 0,
            hop: 0,
          })
          console.warn('gui-dispatch: keepAlive auto-disabled after repeated failures', {
            sessionId: session.id,
            failures: verdict.consecutiveFailures,
          })
        } catch (disableError) {
          console.warn('gui-dispatch: failed to disable keepAlive', String(disableError?.message ?? disableError))
        }
      }
      return { ok: false, reason }
    }
  }

  /**
   * Re-check a session shortly after a wake.
   *
   * A wake is only considered successful if the agent actually comes back.
   * Unrecovered sessions are recorded as failures (which feeds the
   * consecutive-failure auto-disable).
   *
   * @param {any} session session entry
   * @returns {Promise<{recovered: boolean}>} outcome
   */
  async function recheckAfterWake(session) {
    await new Promise((resolve) => setTimeout(resolve, KEEPALIVE_RECHECK_MS))
    const recovered = Boolean(liveAgent(session.id))
    if (recovered) {
      recordProbe(keepAlive, session.id, { online: true, now: Date.now() })
      return { recovered: true }
    }
    // 唤醒发出去了但没回来：按失败计，触发连续失败降级。
    const verdict = recordWakeAttempt(keepAlive, session.id, { ok: false, now: Date.now() })
    audit.record({
      dispatchId: 'keepalive',
      action: 'error',
      caller: 'keepalive',
      target: session.id,
      status: 'keepalive-fail',
      elapsedMs: KEEPALIVE_RECHECK_MS,
      hop: 0,
    })
    console.warn('gui-dispatch: keepalive wake did not recover session', {
      sessionId: session.id,
      failures: verdict.consecutiveFailures,
    })
    if (verdict.shouldDisable) {
      try {
        mutate((draft) => {
          for (const workspace of draft.workspaces) {
            const hit = workspace.sessions.find((x) => x.id === session.id)
            if (hit) hit.keepAlive = false
          }
        })
      } catch { /* 停用失败不影响主流程 */ }
    }
    return { recovered: false }
  }

  /**
   * One keep-alive tick: probe first, then decide per session.
   *
   * The order is the contract — an online session is never woken.
   *
   * @returns {Promise<{probed: object, woken: string[], skipped: Array<{sessionId: string, reason: string}>}>} summary
   */
  async function keepAliveTick() {
    const probed = probeAll()
    /** @type {string[]} */
    const woken = []
    /** @type {Array<{sessionId: string, reason: string}>} */
    const skipped = []

    for (const workspace of config.workspaces) {
      for (const session of workspace.sessions) {
        const online = Boolean(liveAgent(session.id))
        const decision = shouldWake(keepAlive, {
          sessionId: session.id,
          keepAlive: session.keepAlive === true,
          online,
        }, Date.now())

        if (decision.wake !== true) {
          skipped.push({ sessionId: session.id, reason: /** @type {any} */ (decision).reason })
          continue
        }
        const result = await wakeSession(session)
        if (result.ok) {
          woken.push(session.id)
          await recheckAfterWake(session)
        }
      }
    }
    return { probed, woken, skipped }
  }

  /**
   * Last successful probe per "from->to" edge. In-memory on purpose: a probe is
   * evidence for the current process, and a restart must not resurrect a stale
   * "reachable" claim.
   * @type {Map<string, string>}
   */
  const lastProbeOk = new Map()

  /**
   * Recompile the runtime rule table from the current UI config.
   *
   * Called after every config write so the UI change takes effect immediately
   * (decision #4); the 15s detector only covers files edited outside the UI.
   *
   * @returns {{inSync: boolean, added: string[], removed: string[], wildcardChanged: boolean}} diff
   */
  function recompileComm() {
    const next = compileRules(config)
    const diff = diffRules(commRules, next)
    commRules = next
  // 检测器：把「已编译」的事实写进缓存，UI 用它决定置灰与否。
    try {
      writeCommState(commStatePath(resolveHome()), next)
    } catch (error) {
      console.warn('gui-dispatch: comm-state write failed', String(error?.message ?? error))
    }
    return diff
  }

  /**
   * Compile the rules from the file on disk, not from memory.
   *
   * P0-6: the detector used to compare "memory rules" against "recompile memory
   * config", which is always equal, so it could never report stale. A hand-edited
   * config.json therefore never took effect and the UI stayed green forever.
   *
   * @returns {{ok: true, rules: any, config: any} | {ok: false, error: string}} disk state
   */
  function compileFromDisk() {
    const file = configPath()
    let parsed
    try {
      parsed = JSON.parse(readFileSync(file, 'utf8'))
    } catch (error) {
      return { ok: false, error: '配置文件无法解析: ' + String(error?.message ?? error) }
    }
    const migrated = migrateConfig(parsed)
    return { ok: true, rules: compileRules(migrated), config: migrated }
  }

  /**
   * Detector verdict: runtime rules vs. what the FILE would compile to.
   *
   * This is the honest comparison the UI banner is actually about.
   *
   * @returns {{inSync: boolean, added: string[], removed: string[], wildcardChanged: boolean, error: string|null}} verdict
   */
  function diskDiff() {
    const disk = compileFromDisk()
    if (disk.ok !== true) {
      return { inSync: false, added: [], removed: [], wildcardChanged: false, error: disk.error }
    }
    const diff = diffRules(commRules, disk.rules)
    return { ...diff, error: null }
  }

  /**
   * Enforce the 通讯口 authorization gate.
   *
   * MUST run before the idempotency cache: a cached result for a now-forbidden
   * call would otherwise be replayed straight past the gate.
   *
   * @param {string|null} callerId calling session (null = external HTTP)
   * @param {string} targetId target session
   * @returns {void}
   * @throws {Error} with a `comm/*` code when denied
   */
  function assertCanCall(callerId, targetId) {
    const verdict = canCall(callerId, targetId, config, commRules)
    if (verdict.ok === true) return
    /** @type {{ok: false, code: string, reason: string}} */
    const denied = /** @type {any} */ (verdict)
    audit.record({
      dispatchId: 'comm-gate',
      action: 'error',
      caller: callerId ?? '__external__',
      target: targetId,
      status: denied.code,
      elapsedMs: 0,
      hop: 0,
    })
    throw Object.assign(new Error(denied.reason), { code: denied.code })
  }

  function sessionNameOf(sessionId) {
    for (const workspace of config.workspaces) {
      const hit = workspace.sessions.find((s) => s.id === sessionId)
      if (hit) return hit.name
    }
    return sessionId
  }

  /**
   * Inject one receipt into `replyTo`. Never throws: a failed receipt is logged
   * and swallowed so it can never break the dispatch that triggered it.
   */
  /**
   * Turn a dispatch result into an envelope summary.
   *
   * The summary MUST be a statement: the raw assistant text frequently contains
   * instruction-like phrasing, so it is reduced to a factual description of what
   * happened instead of being forwarded verbatim.
   *
   * @param {string} text raw assistant text
   * @param {string} status dispatch status
   * @returns {string} statement summary (no imperative markers, <= 120 chars)
   */
  function summarizeForEnvelope(text, status) {
    const state = status === 'done' ? '完成' : status === 'timeout' ? '超时' : '失败'
    // 注意是 \s（空白），不是字母 s —— 早先这里漏了反斜杠，会把文本里的 s 吃掉。
    const body = String(text ?? '').replace(/\s+/g, ' ').trim()
    if (body === '') return '目标会话本轮' + state + '，无正文输出。'
    // 命中祈使句时【只净化那一句】，不整段丢弃。
    // 整段丢弃会把信息和指令一起丢掉，收件人反而更难判断发生了什么。
    const safe = redactImperative(body)
    // 按词边界截断：硬截会切出「 uppre 」「er…」这种半个词，读者看不出那是摘录。
    const excerpt = clipAtWordBoundary(safe, 100)
    return '目标会话本轮' + state + '。输出摘录：' + excerpt
  }

  async function deliverReceipt({ dispatchId, replyTo, targetId, targetName: _targetName, status, elapsedMs, text, dispatchCaller }) {
    try {
      if (replyTo === targetId) {
        console.warn('gui-dispatch: receipt skipped (replyTo === target)', replyTo)
        return
      }
      // 通讯口: a receipt is still an A→B message, so it passes the gate too.
      // Self-reply (replyTo === the dispatching session) is always allowed —
      // that is the answer the caller is waiting for.
      const selfReply = typeof dispatchCaller === 'string' && dispatchCaller !== ''
        && replyTo === dispatchCaller
      if (!selfReply) {
        try {
          assertCanCall(dispatchCaller ?? null, replyTo)
        } catch (gateError) {
          console.warn('gui-dispatch: receipt blocked by comm gate', {
            replyTo,
            code: String(gateError?.code ?? ''),
          })
          return
        }
      }
      if (receiptGuard.isSuppressed(dispatchId)) {
        console.warn('gui-dispatch: receipt skipped (this dispatch is a receipt in flight)', dispatchId)
        return
      }
      if (!receiptGuard.canSend(dispatchId)) {
        console.warn('gui-dispatch: receipt skipped (already sent)', dispatchId)
        return
      }
      receiptGuard.markSent(dispatchId)
      // AIM v1 信封：陈述只在 summary，要对方做的事只能进 needs[]。
      // summary 必须是无祈使句的陈述句，由 makeEnvelope/validateEnvelope 保证。
      const envelope = makeEnvelope({
        inReplyTo: dispatchId ?? 'unknown',
        from: targetId,
        to: replyTo,
        kind: status === 'done' ? 'report' : 'blocked',
        status: status === 'done' ? 'ok' : (status === 'timeout' ? 'unknown' : 'failed'),
        summary: summarizeForEnvelope(text, status),
        elapsedMs,
        evidence: [],
        risk: [],
        needs: [],
        hop: 1,
      })
      const receiptText = envelopeToText(envelope)
      // Guard: while this receipt is in flight it must not spawn another one.
      receiptGuard.markSuppressed(dispatchId)
      try {
        await promptResilient(
          {
            sessionId: replyTo,
            requestId: `gui-receipt-${randomUUID()}`,
            content: [{ type: 'text', text: receiptText }],
          },
          120000,
        )
        // M2-1: a receipt is hop 1 — it must never spawn another dispatch.
        audit.record({
          dispatchId,
          action: 'receipt',
          caller: replyTo,
          target: targetId,
          status,
          elapsedMs,
          hop: 1,
          // M2-2: mark IM deliveries and whether the receipt went back to the
          // session that issued the dispatch.
          flag: replyTargetFlag(replyTo),
          self: isSelfReply(replyTo, dispatchCaller),
        })
        console.log('gui-dispatch: receipt delivered', { replyTo, targetId, status })
      } finally {
        receiptGuard.clearSuppressed(dispatchId)
      }
    } catch (error) {
      audit.record({
        dispatchId,
        action: 'error',
        caller: replyTo,
        target: targetId,
        status: 'receipt-failed',
        elapsedMs,
        hop: 1,
      })
      console.error('gui-dispatch: receipt delivery failed (ignored)', {
        replyTo,
        targetId,
        error: String(error?.message ?? error),
      })
    }
  }

  /**
   * Deliver one dispatch, replaying a cached result for a repeated id.
   *
   * Callers retry (network blips, tool re-entry, a model repeating itself).
   * Within DISPATCH_CACHE_TTL_MS the same `dispatchId` returns the earlier
   * result and does not deliver again; a duplicate that arrives while the
   * first is still in flight awaits that same promise.
   *
   * @param {object} options dispatch options (may carry `dispatchId`)
   * @param {AbortSignal} [signal] cancellation
   * @returns {Promise<object>} dispatch result
   */
  async function send(options, signal) {
    const supplied = typeof options.dispatchId === 'string' && options.dispatchId.trim() !== ''
      ? options.dispatchId.trim()
      : null

    // No caller-supplied id: nothing to deduplicate against.
    // ---- 通讯口授权闸 ----
    // Resolve the target now so the gate runs BEFORE any cache lookup.
    // A stale cached result must never bypass an authorization change.
    const gateTarget = findTarget(options, config.workspaces)
    // P0-1: 内部可信投递（落盘汇报等）不受通讯授权闸约束，
    // 那是给「会话之间互相呼叫」设的闸，不是给系统通知设的。
    if (options.internal !== true) {
      assertCanCall(options.receiptTo ?? null, gateTarget.sessionId)
    }

    if (!supplied) return dispatchOnce(options, signal, randomUUID())

    const cached = dispatchCache.get(supplied)
    if (cached) {
      audit.record({
        dispatchId: supplied,
        action: 'send',
        caller: options.receiptTo ?? null,
        target: cached.sessionId ?? null,
        status: 'idempotent-replay',
        elapsedMs: 0,
        hop: 0,
      })
      return { ...cached, idempotentReplay: true }
    }

    const inFlight = dispatchCache.pending(supplied)
    if (inFlight) return inFlight

    const promise = dispatchOnce(options, signal, supplied)
      .then((result) => {
        dispatchCache.set(supplied, result)
        return result
      })
    return dispatchCache.track(supplied, promise)
  }

  /**
   * The actual delivery for one dispatch id.
   *
   * @param {object} options dispatch options
   * @param {AbortSignal} signal cancellation
   * @param {string} dispatchId identity used by logs, audit and receipts
   * @returns {Promise<object>} dispatch result
   */
  async function dispatchOnce(options, signal, dispatchId) {
    const {
      workspaceId, sessionId, name, text,
      noWake = false,
      wait = true,
      maxChars,
      timeoutMs,
      replyTo,
      callback,
    } = options
    if (typeof text !== 'string' || text.trim() === '') {
      throw Object.assign(new Error('text must be a non-empty string'), { code: 'dispatch/invalid-text' })
    }
    // A receipt must never be re-dispatched: no forwarding of receipts.
    // 【接收端分流】回执信封按 kind 决定行为：
    //   report  -> 只读存档，绝不触发任何动作
    //   question / blocked -> 提示
    //   ack     -> 只确认
    // 非法信封直接丢弃，并写 receipt-rejected 审计（不提示，防止「故意写坏」绕过规则）。
    const incomingEnvelope = parseEnvelopeText(text)
    if (incomingEnvelope !== null) {
      const routing = routeEnvelope(incomingEnvelope)
      if (routing.rejected === true) {
        audit.record({
          dispatchId: 'receipt-rejected',
          action: 'error',
          caller: 'receiver',
          target: null,
          status: 'receipt-rejected',
          elapsedMs: 0,
          hop: 0,
        })
        throw Object.assign(
          new Error('回执信封被拒收：' + String(routing.reason) + '（' + String(routing.detail) + '）'),
          { code: 'comm/receipt-rejected' },
        )
      }
    }

    const forwardingReceipt = isReceiptText(text)
    const target = findTarget({ workspaceId, sessionId, name }, config.workspaces)
    // P0-3: a self-dispatch deadlocks — the calling session is blocked inside
    // this very tool call, so its turn can never end. Reject before any prompt.
    assertNotSelfDispatch(target.sessionId, options.receiptTo)
    const baselineSession = liveSession(target.sessionId)
    const baseline = baselineSession ? turnEndSeq(baselineSession) : 0

    // 多对话线：占用一条出站排队位。全忙直接报错，不排队等待。
    const targetEntry = config.workspaces
      .flatMap((w) => w.sessions || [])
      .find((x) => x.id === target.sessionId)
    const lineCount = targetEntry && targetEntry.lines ? targetEntry.lines.count : 1
    // 派单时按需唤醒：目标离线才拉起，在线不产生任何额外投递。
    const wakeEntry = config.workspaces
      .flatMap((w) => w.sessions || [])
      .find((x) => x.id === target.sessionId)
    const wakeEnabled = wakeEntry ? wakeEntry.keepAlive === true : false
    if (noWake !== true && !liveAgent(target.sessionId) && wakeEnabled) {
      // 按需路径没有定时探活，需要在这里登记离线起点。
      // 直接登记「已经离线足够久」——因为派单这一刻目标确实不在线，
      // 不需要像定时探活那样再等一个观察窗口。
      if (!keepAlive.offlineSince.has(target.sessionId)) {
        keepAlive.offlineSince.set(target.sessionId, Date.now() - KEEPALIVE_OFFLINE_THRESHOLD_MS)
      }
      // 保护阈值：与定时路径共用同一套判定，避免按需唤醒绕过限制。
      const gate = shouldWake(keepAlive, {
        sessionId: target.sessionId,
        keepAlive: true,
        online: false,
      }, Date.now())
      if (gate.wake !== true) {
        const why = String((gate && gate.reason) || 'throttled')
        throw Object.assign(
          new Error('目标会话离线，自动唤醒暂不可用（' + why + '），请手动唤醒或稍后重试'),
          { code: 'comm/wake-throttled' },
        )
      }
      const wakeStartedAt = Date.now()
      const wakeResult = await wakeSession(wakeEntry ?? { id: target.sessionId })
      const cameOnline = await waitUntilOnline(target.sessionId, 10000)
      audit.record({
        dispatchId: 'wake-on-demand',
        action: 'send',
        caller: 'dispatch',
        target: target.sessionId,
        status: 'wake-on-demand',
        elapsedMs: Date.now() - wakeStartedAt,
        hop: 0,
      })
      if (wakeResult.ok !== true || cameOnline !== true) {
        // 唤醒发生在占线【之前】，这里还没有线可释放。
        const described = describeWakeFailure(wakeResult.reason, lineCount)
        throw Object.assign(new Error(described.message), { code: described.code })
      }
    }

    const slot = acquireLine(linePool, target.sessionId, lineCount)
    if (slot.ok !== true) {
      throw Object.assign(
        new Error('该会话的 ' + lineCount + ' 条对话线全部忙碌（comm/line-saturated），请稍后重试'),
        { code: 'comm/line-saturated' },
      )
    }
    const acquiredLine = slot.line

    try {

    const startedAt = Date.now()
    const requestId = `gui-dispatch-${dispatchId}`
    const targetName = sessionNameOf(target.sessionId)
    const clientTimeZone = typeof Intl !== 'undefined' && Intl.DateTimeFormat
      ? Intl.DateTimeFormat().resolvedOptions().timeZone
      : undefined

    // Decision is centralized in core.shouldSendReceipt(): the inline
    // `a && b ? c : d` form was misread as `a && (b ? c : d)` for months.
    const wantsReceipt = shouldSendReceipt({ forwardingReceipt, callback, wait })

    const resolvedReplyTo = typeof replyTo === 'string' && replyTo.trim()
      ? normalizeSessionId(replyTo)
      : options.receiptTo || null

    // M2-2: a receipt must not leak into an IM channel (it would wake that
    // channel and can surface an empty assistant message to the user's chat).
    // Only reached when a receipt is actually going to be sent.
    if (wantsReceipt && resolvedReplyTo) {
      assertReplyTargetAllowed(resolvedReplyTo, options.allowImReceipt, options.receiptTo ?? null)
    }

    let accepted
    let promptFailure = null
    try {
      accepted = await promptResilient(
        {
          sessionId: target.sessionId,
          requestId,
          content: [{ type: 'text', text }],
          ...(clientTimeZone ? { clientTimeZone } : {}),
        },
        Number.isFinite(timeoutMs) ? timeoutMs : undefined,
        signal,
      )
    } catch (error) {
      const message = String(error?.message ?? error)
      const code = /active write handle|owned/i.test(message)
        ? 'dispatch/busy'
        : /not found|unknown session/i.test(message)
          ? 'session/not-found'
          : 'dispatch/failed'
      promptFailure = Object.assign(new Error(message), { code, cause: error })
    }

    if (promptFailure) {
      audit.record({
        dispatchId,
        action: 'error',
        caller: options.receiptTo ?? null,
        target: target.sessionId,
        status: promptFailure.code,
        elapsedMs: Date.now() - startedAt,
        hop: 0,
      })
      if (wantsReceipt && resolvedReplyTo) {
        await deliverReceipt({
          dispatchId,
          replyTo: resolvedReplyTo,
          targetId: target.sessionId,
          targetName,
          status: 'error',
          elapsedMs: Date.now() - startedAt,
          text: `${promptFailure.code} ${promptFailure.message}`,
          dispatchCaller: options.receiptTo ?? null,
        })
      }
      throw promptFailure
    }

    // M2-1: audit the accepted dispatch (hop 0 = original dispatch).
    audit.record({
      dispatchId,
      action: 'send',
      caller: options.receiptTo ?? null,
      target: target.sessionId,
      status: 'accepted',
      elapsedMs: Date.now() - startedAt,
      hop: 0,
    })

    const result = {
      ok: true,
      sessionId: target.sessionId,
      workspace: target.workspace ? target.workspace.name : null,
      accepted: Boolean(accepted),
      turnEnded: false,
      text: '',
      truncated: false,
      elapsedMs: 0,
      receipt: null,
    }

    const finish = async (status, finalText) => {
      result.elapsedMs = Date.now() - startedAt
      // M2-1: a waited dispatch records its terminal outcome here.
      audit.record({
        dispatchId,
        action: status === 'timeout' ? 'timeout' : 'send',
        caller: options.receiptTo ?? null,
        target: target.sessionId,
        status,
        elapsedMs: result.elapsedMs,
        hop: 0,
      })
      if (!wantsReceipt || !resolvedReplyTo) return
      await deliverReceipt({
        dispatchId,
        replyTo: resolvedReplyTo,
        targetId: target.sessionId,
        targetName,
        status,
        elapsedMs: result.elapsedMs,
        text: finalText,
        dispatchCaller: options.receiptTo ?? null,
      })
      result.receipt = { to: resolvedReplyTo, status }
    }

    if (wait !== false) {
      const outcome = await waitForTurn(target.sessionId, baseline, timeoutMs, signal, requestId)
      result.turnEnded = outcome.ended
      result.via = outcome.via
      const finalText = lastAssistantText(liveSession(target.sessionId), outcome.marker || 0)
      const limited = truncate(finalText, maxChars ?? DEFAULT_MAX_CHARS)
      result.text = limited
      result.truncated = limited.length !== finalText.length
      await finish(outcome.ended ? 'done' : 'timeout', finalText)
      return result
    }

    result.elapsedMs = Date.now() - startedAt
    // Async receipt: do not block the caller; the receipt lands later.
    if (wantsReceipt && resolvedReplyTo) {
      const limit = Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : DEFAULT_WAIT_MS
      result.receipt = { to: resolvedReplyTo, status: 'pending' }
      // sleep() requires an AbortSignal; undefined would throw inside the watcher.
      waitForTurn(target.sessionId, baseline, limit, NEVER_ABORT.signal, requestId)
        .then(async (outcome) => {
          const finalText = lastAssistantText(liveSession(target.sessionId), outcome.marker || 0)
          await deliverReceipt({
            dispatchId,
            replyTo: resolvedReplyTo,
            targetId: target.sessionId,
            targetName,
            status: outcome.ended ? 'done' : 'timeout',
            elapsedMs: Date.now() - startedAt,
            text: finalText,
            dispatchCaller: options.receiptTo ?? null,
          })
        })
        .catch((error) => {
          console.error('gui-dispatch: async receipt watcher failed', String(error?.message ?? error))
        })
    }
    return result
    } finally {
      // 无论成功失败都要释放线，否则会永久占用导致后续派单全被拒。
      releaseLine(linePool, target.sessionId, acquiredLine)
    }
  }

  /**
   * Wait for a session's current turn without dispatching anything.
   *
   * @param {{sessionId?: string, timeoutMs?: number}} params wait parameters
   * @param {any} [signal] cancellation
   * @returns {Promise<{sessionId: string, turnEnded: boolean, via: string}>} outcome
   */
  async function waitOnly({ sessionId, timeoutMs }, signal) {
    const target = normalizeSessionId(sessionId)
    if (!target) throw Object.assign(new Error(`invalid session id: ${sessionId}`), { code: 'session/invalid-id' })
    const session = liveSession(target)
    const baseline = session ? turnEndSeq(session) : 0
    const outcome = await waitForTurn(target, baseline, timeoutMs, signal, undefined)
    return {
      sessionId: target,
      turnEnded: outcome.ended,
      via: outcome.via,
    }
  }

  /**
   * Project the config into the shape the settings UI renders.
   *
   * Display names are computed HERE, not in the browser: the config is the only
   * rule source, so picker labels must be derived from the same data or the two
   * sides drift apart.
   *
   * Rules:
   *  - every session carries `workspaceId` / `workspaceName`;
   *  - the same session id appears ONCE (first owning workspace wins);
   *  - `label` defaults to the session name; when that name exists on more than
   *    one distinct id, the label becomes "工作区名 · 会话名".
   *
   * @returns {{workspaces: Array<object>, conflicts: Array<{sessionId: string, keptIn: string, duplicates: string[]}>}} UI projection
   */
  function list() {
    // 归档集合每次投影时取一次：宿主可能随时改，缓存住会读到旧状态。
    const archivedNow = (() => {
      const registry = ctx.get('workspaceRegistry')
      const archivedList = registry && registry.archivedSessionIds
      return Array.isArray(archivedList) ? new Set(archivedList.filter((x) => typeof x === 'string')) : null
    })()

    // Pass 1: first occurrence of each id, with its owning workspace attached.
    //
    // P0-2: a duplicate id must never be silently swallowed. The FIRST record
    // wins for display — the same rule `indexSessions()` uses — and every
    // duplicate is reported in `conflicts` so the user can act on it.
    const seen = new Set()
    /** @type {Array<{workspace: any, session: any}>} */
    const rows = []
    /** @type {Array<{sessionId: string, keptIn: string, duplicates: string[]}>} */
    const conflicts = []
    /** @type {Map<string, string[]>} */
    const duplicateBy = new Map()
    for (const workspace of config.workspaces) {
      for (const session of workspace.sessions) {
        if (seen.has(session.id)) {
          const list = duplicateBy.get(session.id) ?? []
          list.push(workspace.name)
          duplicateBy.set(session.id, list)
          continue
        }
        seen.add(session.id)
        rows.push({ workspace, session })
      }
    }
    for (const [sessionId, duplicateWorkspaces] of duplicateBy) {
      const kept = rows.find((r) => r.session.id === sessionId)
      conflicts.push({
        sessionId,
        keptIn: kept ? kept.workspace.name : '(unknown)',
        duplicates: duplicateWorkspaces,
      })
    }

    // Pass 2: how many DISTINCT ids share each display name.
    /** @type {Map<string, number>} */
    const nameCount = new Map()
    for (const { session } of rows) {
      const clean = sanitizeLabel(session.name)
      nameCount.set(clean, (nameCount.get(clean) || 0) + 1)
    }

    // Pass 3: emit in workspace order, skipping sessions a later duplicate lost.
    return {
      conflicts,
      workspaces: config.workspaces.map((workspace) => ({
        id: workspace.id,
        name: workspace.name,
        // The UI is the only rule source, so the projection MUST carry every
        // editable field. An earlier version projected only id/name/role/online,
        // which made the comm widgets render defaults and silently revert every
        // edit (the "cannot change anything" bug).
        sessions: workspace.sessions
          .filter((session) => {
            const row = rows.find((r) => r.session.id === session.id)
            return Boolean(row) && row.session === session
          })
          .map((session) => {
            const cleanName = sanitizeLabel(session.name)
            const workspaceName = sanitizeLabel(workspace.name)
            const collides = (nameCount.get(cleanName) || 0) > 1
            return {
              id: session.id,
              name: cleanName,
              label: collides ? workspaceName + ' · ' + cleanName : cleanName,
              workspaceId: workspace.id,
              workspaceName,
              role: session.role,
              online: Boolean(liveAgent(session.id)),
              // 宿主里还在不在。快照未建立时不输出该字段（未知 ≠ 已消失）。
              ...(knownSessionIds === null ? {} : { exists: knownSessionIds.has(session.id) }),
              // 归档状态取 workspaceRegistry；拿不到就不输出，绝不猜。
              ...(archivedNow === null ? {} : { archived: archivedNow.has(session.id) }),
              // 头像在服务端读成 data URI：前端没有本地文件权限。
              // 失败（缺失/超大/非图片）一律不出现该字段，不影响其它投影。
              ...(() => {
                const uri = resolveAvatarDataUri(session.avatar, resolveHome())
                return uri === undefined ? {} : { avatarDataUri: uri }
              })(),
              // ---- 通讯口 ----
              lines: session.lines,
              peers: session.peers,
              acceptFrom: session.acceptFrom,
              acceptExternal: session.acceptExternal,
              isSupervisor: session.isSupervisor,
              keepAlive: session.keepAlive === true,
              // ---- 落盘守卫（legacy，存在才投影）----
              ...(session.archive !== undefined ? { archive: session.archive } : {}),
              ...(session.reportTo !== undefined ? { reportTo: session.reportTo } : {}),
              ...(session.directSend !== undefined ? { directSend: session.directSend } : {}),
            }
          }),
      })),
    }
  }

  /**
   * Apply one mutation. The change is computed on a copy and only committed to
   * the live store after the write succeeds, so a rejected save (e.g. the
   * read-only guard after a corrupt config) leaves in-memory state untouched.
   *
   * @param {(draft: import('./core.js').DispatchConfig) => void} operation mutation
   * @returns {object} fresh listing after the commit
   */
  /**
   * Per-session wake state for the UI.
   *
   * @param {string} sessionId session id
   * @returns {{enabled: boolean, dayCount: number, dailyLimit: number, disabled: boolean}} status
   */
  function readKeepAliveStatus(sessionId) {
    const entry = config.workspaces
      .flatMap((w) => w.sessions || [])
      .find((x) => x.id === sessionId)
    const record = /** @type {any} */ (keepAlive.sessions)[sessionId] || {}
    return {
      enabled: entry ? entry.keepAlive !== false : false,
      dayCount: Number(record.dayCount) || 0,
      dailyLimit: KEEPALIVE_MAX_PER_DAY,
      disabled: Number(record.consecutiveFailures) >= KEEPALIVE_MAX_CONSECUTIVE_FAILURES,
    }
  }

  /**
   * Apply 通讯口 field updates for one session.
   *
   * @param {string} workspaceId owning workspace
   * @param {string} sessionId session id
   * @param {object} patch comm fields
   * @returns {object} fresh listing
   */
  function applySessionComm(workspaceId, sessionId, patch) {
    return mutate((next) => {
      const workspace = next.workspaces.find((w) => w.id === workspaceId)
      if (!workspace) throw new Error('unknown workspace: ' + workspaceId)
      const index = workspace.sessions.findIndex((s) => s.id === sessionId)
      if (index < 0) throw new Error('unknown session: ' + sessionId)
      const current = /** @type {any} */ (workspace.sessions[index])
      const merged = {
        ...current,
        ...(patch.lines !== undefined ? { lines: patch.lines } : {}),
        ...(patch.peers !== undefined ? { peers: patch.peers } : {}),
        ...(patch.acceptFrom !== undefined ? { acceptFrom: patch.acceptFrom } : {}),
        ...(patch.acceptExternal !== undefined ? { acceptExternal: patch.acceptExternal } : {}),
        ...(patch.isSupervisor !== undefined ? { isSupervisor: patch.isSupervisor } : {}),
        ...(patch.keepAlive !== undefined ? { keepAlive: patch.keepAlive } : {}),
        // 落盘归档与汇报对象：写路径此前缺失，导致只有 config.json 手改能开。
        ...(patch.archive !== undefined ? { archive: patch.archive } : {}),
        ...(patch.reportTo !== undefined ? { reportTo: patch.reportTo } : {}),
        ...(patch.directSend !== undefined ? { directSend: patch.directSend } : {}),
      }
      workspace.sessions[index] = normalizeSessionEntry(merged)
    })
  }

  function mutate(operation) {
    const draft = /** @type {import('./core.js').DispatchConfig} */ (structuredClone(config))
    operation(draft)
    for (const workspace of draft.workspaces) workspace.updatedAt = Date.now()
    saveConfig(draft)
    config = draft
    // 决断4: a UI save recompiles immediately; the 15s detector only
    // covers config files edited outside the UI.
    recompileComm()
    return list()
  }

  return {
    send,
    wait: waitOnly,
    list,
    getConfig: () => config,
    /** 喂一条会话事件给回合统计（turn/start、tool/call、turn/end）。 */
    noteTurnEvent: (sessionId, event, now) => noteEvent(turnStats, sessionId, event, now),
    /** 回合统计快照（排障用）。 */
    getTurnStats: (sessionId) => latestTurnStats(turnStats, sessionId),
    /**
     * 决定这一轮要不要汇报；被抑制时写审计。
     *
     * @param {object} payload report payload (sessionId/status/kind/text)
     * @param {number} [now] epoch ms (injectable for tests)
     * @returns {{suppress: boolean, merge?: boolean, reason?: string}} verdict
     */
    decideReport(payload, now = Date.now()) {
      const sessionId = String(payload?.sessionId ?? '')
      const stats = latestTurnStats(turnStats, sessionId)
      const text = String(payload?.text ?? '').trim()
      const verdict = decideSuppress(suppressState, {
        sessionId,
        turn: payload?.turn,
        durationMs: stats.durationMs,
        durationKnown: stats.observed,
        toolCalls: stats.toolCalls,
        hasText: text !== '',
        status: payload?.status ?? 'done',
        kind: payload?.kind ?? 'report',
      }, suppressConfig, now)

      if (verdict.suppress === true) {
        audit.record({
          dispatchId: 'report-suppressed',
          action: 'report-suppressed',
          caller: null,
          target: sessionId,
          status: String(verdict.reason ?? 'suppressed'),
          elapsedMs: stats.durationMs,
          hop: 0,
          flag: 'turn=' + String(payload?.turn ?? 0) + ' tools=' + String(stats.toolCalls),
        })
      } else {
        recordReport(suppressState, sessionId, now, { merge: verdict.merge === true })
      }
      return verdict
    },
    getCommRules: () => commRules,
    // P0-6: compare against the FILE, not against a recompile of memory.
    getCommDiff: () => diskDiff(),
    getCommState: () => readCommState(commStatePath(resolveHome())),
    /** 把一条汇报放进缓冲队列（供落盘守卫调用）。 */
    queueReport: (payload) => queueReport(payload),
    /** 排空缓冲队列一次（定时器与手动触发都会调）。 */
    drainReports: () => drainReports(),
    /** 待确认区列表（人工处理用）。 */
    listUnconfirmed: () => listUnconfirmed(unconfirmedStore),
    /** 人工确认某条待确认已送达。 */
    /**
     * Confirm one parked report as manually handled; write the audit line.
     *
     * Audit is written even though the store already records it: the audit
     * trail is what the operator scans, and a queue action that leaves no
     * trace there is invisible after the fact.
     *
     * @param {string} id report id
     * @returns {boolean} whether it was present
     */
    confirmUnconfirmed(id) {
      const item = listUnconfirmed(unconfirmedStore).find((x) => x.id === id)
      const done = confirmDelivery(unconfirmedStore, id)
      if (done) {
        audit.record({
          dispatchId: 'unconfirmed-confirm',
          action: 'unconfirmed-confirm',
          caller: null,
          target: item ? item.sessionId : null,
          status: item ? String(item.reason ?? 'confirmed') : 'confirmed',
          elapsedMs: 0,
          hop: 0,
          flag: item ? 'turn=' + String(item.turn ?? 0) : null,
        })
      }
      return done
    },
    /**
     * Discard one parked report; write the audit line.
     *
     * @param {string} id report id
     * @returns {boolean} whether it was present
     */
    discardUnconfirmed(id) {
      const item = listUnconfirmed(unconfirmedStore).find((x) => x.id === id)
      const done = discardDelivery(unconfirmedStore, id)
      if (done) {
        audit.record({
          dispatchId: 'unconfirmed-discard',
          action: 'unconfirmed-discard',
          caller: null,
          target: item ? item.sessionId : null,
          status: 'discarded',
          elapsedMs: 0,
          hop: 0,
          flag: item ? 'turn=' + String(item.turn ?? 0) : null,
        })
      }
      return done
    },
    /** 清理过期待确认项。 */
    pruneUnconfirmed: () => pruneUnconfirmed(unconfirmedStore),
    /** 每会话的对话线占用（排队位，非并行）。 */
    getLineUsage: () => {
      const out = {}
      for (const workspace of config.workspaces) {
        for (const session of workspace.sessions) {
          const count = session.lines ? session.lines.count : 1
          out[session.id] = lineUsageOf(linePool, session.id, count)
        }
      }
      return out
    },
    /** 清空线占用（插件重载语义）。 */
    resetLines: () => resetLinePool(linePool),
    /** 缓冲队列运行状态（排障用）。 */
    getReportBufferState: () => ({
      pending: persistentSize(reportBuffer),
      intervalMs: reportConsumer.limiter ? reportConsumer.limiter.intervalMs : null,
      sent: reportSent,
      failed: reportConsumer.failed.length,
      dropped: reportConsumer.dropped.length,
      unconfirmed: unconfirmedSize(unconfirmedStore),
      unknownLastRun: reportConsumer.unknown.length,
      maxLength: reportBuffer.maxLength,
      // 面板总览用：最近失败时间（ISO）与失败条数。
      lastFailureAt: lastReportFailureAt > 0 ? new Date(lastReportFailureAt).toISOString() : null,
    }),
    /** 写一条审计（供模块级汇报流程用）。 */
    audit: (entry) => audit.record(entry),
    /**
     * Send one report directly to Feishu (only when the session opted in).
     *
     * @param {{reportId: string, reportTo: unknown, text: string}} input report
     * @returns {Promise<any>} outcome
     */
    sendDirect: (input) => directSender.send(input),
    /**
     * Park a report in the unconfirmed area.
     *
     * @param {object} item report item
     * @returns {boolean} whether it was newly parked
     */
    parkUnconfirmed: (item) => moveToUnconfirmed(unconfirmedStore, item),

    /**
     * 记录一次宿主会话快照（供 exists 投影与 SSE 比对使用）。
     *
     * @param {Set<string>} ids 宿主里存在的会话 id
     * @returns {void}
     */
    noteSessionSnapshot(ids) {
      knownSessionIds = ids instanceof Set ? ids : new Set(ids || [])
    },
    /**
     * 宿主里已归档的会话 id（拿不到返回 null，绝不编造）。
     *
     * 归档状态不在 sessionPersistence 的摘要里，而在 workspaceRegistry.archivedSessionIds，
     * 这是宿主自己判定「归档会话不许起回合」用的同一来源。
     *
     * @returns {Set<string>|null} archived ids
     */
    archivedIds() {
      const registry = ctx.get('workspaceRegistry')
      const list = registry && registry.archivedSessionIds
      if (!Array.isArray(list)) return null
      return new Set(list.filter((x) => typeof x === 'string'))
    },

    /** 被动探活：只读状态，不发回合。 */
    probe: () => probeAll(),
    /** 一轮完整的探活+唤醒（供手动触发与测试）。 */
    keepAliveTick: () => keepAliveTick(),
    /** 当前 keepalive 运行时状态（排障用）。 */
    /**
     * Wake one session on demand (manual UI button).
     *
     * Result is written to the audit trail so the manual path is as traceable
     * as the automatic one.
     *
     * @param {string} sessionId target session
     * @returns {Promise<object>} outcome plus refreshed status
     */
    async wakeOneNow(sessionId) {
      const entry = config.workspaces
        .flatMap((w) => w.sessions || [])
        .find((x) => x.id === sessionId)
      if (!entry) return { ok: false, error: 'unknown session: ' + sessionId }

      const wakeStartedAt = Date.now()
      const result = await wakeSession(entry)
      audit.record({
        dispatchId: 'keepalive-manual',
        action: 'send',
        caller: 'ui',
        target: sessionId,
        status: result.ok === true ? 'wake-manual-ok' : 'wake-manual-fail',
        elapsedMs: Date.now() - wakeStartedAt,
        hop: 0,
      })
      return {
        ok: result.ok === true,
        ...(result.ok === true ? {} : { error: String(result.reason ?? 'wake failed') }),
        status: readKeepAliveStatus(sessionId),
      }
    },

    /**
     * 单会话的唤醒状态（UI 展示用）。
     *
     * @param {string} sessionId session id
     * @returns {{enabled: boolean, dayCount: number, dailyLimit: number, disabled: boolean}} status
     */
    getKeepAliveStatus: (sessionId) => readKeepAliveStatus(sessionId),
    getKeepAliveState: () => ({
      offline: [...keepAlive.offlineSince.entries()].map(([id, since]) => ({ sessionId: id, since })),
      sessions: keepAlive.sessions,
      // 每会话的就绪状态：面板唤醒按钮据此禁用并说明原因。
      status: Object.fromEntries(
        config.workspaces
          .flatMap((w) => w.sessions || [])
          .map((x) => [x.id, readKeepAliveStatus(x.id)]),
      ),
    }),
    /** Live-agent probe used by the edge detector. */
    isOnline: (sessionId) => Boolean(liveAgent(sessionId)),
    /** Per-edge green/grey report, with the last real probe result attached. */
    getEdgeState: () => {
      const report = evaluateEdges(commRules, config, (id) => Boolean(liveAgent(id)))
      return {
        ...report,
        edges: report.edges.map((edge) => ({
          ...edge,
          lastOkAt: lastProbeOk.get(edge.from + '->' + edge.to) ?? null,
        })),
      }
    },
    /**
     * Probe one edge for real: authorization gate + target liveness.
     *
     * This is the "实测" layer — it does not trust the config, it asks the same
     * questions `send()` would ask, and records the last success.
     *
     * @param {string} fromId calling session
     * @param {string} toId target session
     * @returns {{ok: boolean, reachable: boolean, code: string|null, reason: string|null, checkedAt: string, lastOkAt: string|null}} probe result
     */
    probeEdge(fromId, toId) {
      const checkedAt = new Date().toISOString()
      const verdict = canCall(fromId, toId, config, commRules)
      const reachable = Boolean(liveAgent(toId))
      const key = fromId + '->' + toId

      let ok = verdict.ok === true && reachable
      /** @type {string|null} */
      let code = verdict.ok === true ? null : /** @type {any} */ (verdict).code
      /** @type {string|null} */
      let reason = verdict.ok === true ? null : /** @type {any} */ (verdict).reason

      if (verdict.ok === true && !reachable) {
        ok = false
        code = 'comm/target-offline'
        reason = `目标会话当前没有活跃 agent（可冷启动，但此刻不可即时接收）: ${toId}`
      }

      if (ok) lastProbeOk.set(key, checkedAt)

      audit.record({
        dispatchId: 'comm-probe',
        action: 'send',
        caller: fromId,
        target: toId,
        status: ok ? 'probe-ok' : 'probe-failed',
        elapsedMs: 0,
        hop: 0,
      })

      return {
        ok,
        reachable,
        code,
        reason,
        checkedAt,
        lastOkAt: lastProbeOk.get(key) ?? null,
      }
    },
    getLastProbeOk: (fromId, toId) => lastProbeOk.get(fromId + '->' + toId) ?? null,
    /**
     * Force-recompile from DISK and adopt it (the "同步" button).
     *
     * P0-6: previously this recompiled memory, so it was a no-op for external
     * edits. Now it reads the file, and only adopts it if the file parses.
     *
     * @returns {{ok: boolean, diff: any, rules: any, error: string|null}} result
     */
    syncComm: () => {
      const disk = compileFromDisk()
      if (disk.ok !== true) {
        return { ok: false, diff: null, rules: commRules, error: disk.error }
      }
      const diff = diffRules(commRules, disk.rules)
      config = disk.config
      commRules = disk.rules
      try {
        writeCommState(commStatePath(resolveHome()), commRules)
      } catch { /* 状态文件是缓存，写失败不影响规则 */ }
      return { ok: true, diff, rules: commRules, error: null }
    },
    reload: () => { config = loadConfig(); recompileComm(); return list() },
    addWorkspace(name) {
      const clean = String(name ?? '').trim()
      if (!clean) throw new Error('workspace name required')
      return mutate((next) => {
        next.workspaces.push(normalizeWorkspace({ name: clean, sessions: [] }))
      })
    },
    renameWorkspace(workspaceId, name) {
      const clean = String(name ?? '').trim()
      if (!clean) throw new Error('workspace name required')
      return mutate((next) => {
        const workspace = next.workspaces.find((w) => w.id === workspaceId)
        if (!workspace) throw new Error(`unknown workspace: ${workspaceId}`)
        workspace.name = clean
      })
    },
    removeWorkspace(workspaceId) {
      return mutate((next) => {
        next.workspaces = next.workspaces.filter((w) => w.id !== workspaceId)
      })
    },
    addSession(workspaceId, { id, name, role }) {
      const sessionId = normalizeSessionId(id)
      if (!sessionId) throw new Error('session id must look like session-xxxxxxxx')
      const cleanName = String(name ?? '').trim() || sessionId
      return mutate((next) => {
        const workspace = next.workspaces.find((w) => w.id === workspaceId)
        if (!workspace) throw new Error(`unknown workspace: ${workspaceId}`)
        // P0-2: 会话 id 必须【全簿唯一】。只查本工作区会让同一个 id
        // 在两处并存，而 list() 与 indexSessions() 各取一条，形成
        // 「UI 看不见的授权」。这里跨整个会话簿查重。
        for (const other of next.workspaces) {
          if (other.sessions.some((x) => x.id === sessionId)) {
            throw Object.assign(
              new Error(`duplicate session id already exists in workspace "${other.name}": ${sessionId}`),
              { code: 'session/duplicate-id' },
            )
          }
        }
        // Build through normalizeSessionEntry so a new session starts with the
        // same closed-state 通讯口 defaults as a migrated one.
        workspace.sessions.push(normalizeSessionEntry({ id: sessionId, name: cleanName, role: String(role ?? ''), createdAt: Date.now() }))
      })
    },
    /**
     * Update only the 通讯口 fields of one session.
     *
     * Whitelisted on purpose: the UI must not be able to rewrite identity
     * fields through this endpoint, and every accepted field is normalized by
     * normalizeSessionEntry so ranges and closed-state defaults still apply.
     *
     * @param {string} workspaceId owning workspace
     * @param {string} sessionId session to update
     * @param {object} patch comm fields
     * @returns {object} fresh listing
     */
    /**
     * Update 通讯口 fields, validating reportTo first.
     *
     * Validation runs BEFORE mutate so a rejected input leaves the stored
     * config untouched (mutate commits atomically; throwing inside it is too late).
     *
     * @param {string} workspaceId owning workspace
     * @param {string} sessionId session id
     * @param {object} patch comm fields
     * @returns {Promise<object>} fresh listing
     */
    async updateSessionCommValidated(workspaceId, sessionId, patch) {
      if (patch?.reportTo !== undefined) {
        const verdict = await validateReportTo(patch.reportTo)
        if (verdict.ok !== true) {
          throw Object.assign(
            new Error(/** @type {any} */ (verdict).error),
            { code: 'session/invalid-report-to' },
          )
        }
      }
      return applySessionComm(workspaceId, sessionId, patch)
    },
    updateSessionComm(workspaceId, sessionId, patch) {
      return applySessionComm(workspaceId, sessionId, patch)
    },

    updateSession(workspaceId, sessionId, patch) {
      return mutate((next) => {
        const workspace = next.workspaces.find((w) => w.id === workspaceId)
        if (!workspace) throw new Error(`unknown workspace: ${workspaceId}`)
        const session = workspace.sessions.find((s) => s.id === sessionId)
        if (!session) throw new Error(`unknown session: ${sessionId}`)
        if (patch?.id !== undefined) {
          const newId = normalizeSessionId(patch.id)
          if (!newId) throw new Error('session id must look like session-xxxxxxxx')
          if (newId !== session.id) {
            // P0-2: 改名同样要全簿查重，而不只是本工作区。
            for (const other of next.workspaces) {
              if (other.sessions.some((x) => x.id === newId)) {
                throw Object.assign(
                  new Error(`duplicate session id already exists in workspace "${other.name}": ${newId}`),
                  { code: 'session/duplicate-id' },
                )
              }
            }
          }
          session.id = newId
        }
        if (patch?.name !== undefined) session.name = String(patch.name).trim() || session.id
        if (patch?.role !== undefined) session.role = String(patch.role)
      })
    },
    removeSession(workspaceId, sessionId) {
      return mutate((next) => {
        const workspace = next.workspaces.find((w) => w.id === workspaceId)
        if (!workspace) throw new Error(`unknown workspace: ${workspaceId}`)
        workspace.sessions = workspace.sessions.filter((s) => s.id !== sessionId)
      })
    },
    sessionStatus(sessionId) {
      const target = normalizeSessionId(sessionId)
      if (!target) throw new Error('invalid session id')
      const agent = liveAgent(target)
      return {
        sessionId: target,
        online: Boolean(agent),
        status: agent?.status ?? 'unknown',
      }
    },
  }
}

/* ------------------------------------------------------------------ *
 * tools
 * ------------------------------------------------------------------ */

const text = (value) => [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value) }]

/**
 * Resolve the calling session id from a ToolRunContext without trusting the
 * model. Tries the documented agent/session shapes and normalizes only ids
 * that look like real sessions.
 */
function currentSessionOf(exec) {
  if (!exec || typeof exec !== 'object') return null
  const candidates = [
    exec.sessionId,
    exec.session?.id,
    exec.agent?.sessionId,
    exec.agent?.session?.id,
    exec.agent?.id,
    exec.context?.sessionId,
    exec.context?.agent?.session?.id,
  ]
  for (const candidate of candidates) {
    const id = normalizeSessionId(candidate)
    if (id) return id
  }
  return null
}

function defineTool(options) {
  return {
    ...options,
    parameters: compileParameters(options.parameters),
  }
}

function registerTools(ctx, service, approved) {
  const disposers = []
  const register = (definition) => {
    disposers.push(ctx.tools.register(definition))
  }

  register(defineTool({
    name: 'gui_workspaces_list',
    description: approved ? 'List GUI sessions this session is authorized to propose a dispatch to. No authorization is changed.'
      : 'List GUI dispatch workspaces and their sessions (id, name, role, online).',
    parameters: {},
    // execute() must return the canonical value declared by output.schema:
    // a `type: 'string'` schema rejects the `{ workspaces: [...] }` object.
    output: { schema: { type: 'string' }, render: (_args, value) => text(value) },
    async execute(_args, exec) {
      if (approved) return JSON.stringify({ targets: await approved.targets(exec?.agent?.id, exec?.signal) })
      return JSON.stringify(service.list())
    },
  }))

  if (approved) {
    register(defineTool({
      name: 'gui_send',
      description: 'Dispatch using the host-authorized direction and its current policy. Draft means not sent: request native review separately. Submitted means accepted by the host, not finished. Do not retry uncertain submissions. Use an exact session ID and share only necessary task text.',
      parameters: {
        sessionId: { type: 'string', description: 'Exact authorized destination session ID.', required: true },
        text: { type: 'string', description: 'Exact task text. No session transcript or unrelated context.', required: true },
      },
      output: { schema: { type: 'string' }, render: (_args, value) => text(value) },
      async execute(args, exec) {
        return JSON.stringify(await approved.send(exec?.agent?.id, args.sessionId, args.text, exec))
      },
    }))
    register(defineTool({
      name: 'gui_request_dispatch_review',
      description: 'Ask the human in this session through the native DSH approval card. Cannot approve on their behalf or act on another session’s drafts. A grant submits asynchronously; it does not mean the target completed the task.',
      parameters: { id: { type: 'string', description: 'Draft ID returned by gui_send in this session.', required: true } },
      output: { schema: { type: 'string' }, render: (_args, value) => text(value) },
      async execute(args, exec) {
        return JSON.stringify({ id: args.id, status: await approved.review(args.id, exec?.agent?.id, exec) })
      },
    }))
    return () => { for (const dispose of disposers) { try { dispose() } catch { /* ignore */ } } }
  }

  register(defineTool({
    name: 'gui_send',
    description: 'Send a task to another GUI session. wait:true returns its final reply; wait:false returns at once and the target replies later via a receipt to replyTo (default: this session).',
    parameters: {
      text: { type: 'string', description: 'Task text to deliver.', required: true },
      sessionId: { type: 'string', description: 'Target session id (session-...).' },
      name: { type: 'string', description: 'Configured session name inside the current workspace.' },
      workspaceId: { type: 'string', description: 'Workspace id; sends to its first session.' },
      wait: { type: 'boolean', description: 'Wait for the turn to end (default true).' },
      maxChars: { type: 'number', description: 'Max reply characters (default 2000).' },
      timeoutMs: { type: 'number', description: 'Wait timeout in ms (default 180000).' },
      replyTo: { type: 'string', description: 'Receipt target session id; default = calling session.' },
      callback: { type: 'boolean', description: 'Send a receipt on completion; default false when wait, true when not waiting.' },
      dispatchId: { type: 'string', description: 'Idempotency key; repeating it within 10m replays the first result instead of delivering again.' },
      allowImReceipt: { type: 'boolean', description: 'Allow delivering a receipt into an IM session; default false.' },
    },
    output: { schema: { type: 'string' }, render: (_args, value) => text(value) },
    async execute(args, exec) {
      const callerSession = currentSessionOf(exec)
      const result = await service.send(
        { sessionId: args.sessionId, workspaceId: args.workspaceId, name: args.name, text: args.text,
          wait: args.wait, maxChars: args.maxChars, timeoutMs: args.timeoutMs, replyTo: args.replyTo,
          callback: args.callback, dispatchId: args.dispatchId, allowImReceipt: args.allowImReceipt, receiptTo: callerSession },
        exec?.signal,
      )
      // P0-4: rendering distinguishes fire-and-forget from a waited timeout.
      return formatSendResult({ ...result, wait: args.wait, dispatchId: args.dispatchId })
    },
  }))

  register(defineTool({
    name: 'gui_wait',
    description: 'Wait for a GUI session turn to end without sending anything.',
    parameters: {
      sessionId: { type: 'string', description: 'Target session id.', required: true },
      timeoutMs: { type: 'number', description: 'Wait timeout in ms (default 180000).' },
    },
    output: { schema: { type: 'string' }, render: (_args, value) => text(value) },
    async execute(args, exec) {
      const result = await service.wait(args, exec?.signal)
      return `[session ${result.sessionId}] turnEnded=${result.turnEnded} via=${result.via}`
    },
  }))

  return () => { for (const dispose of disposers) { try { dispose() } catch { /* ignore */ } } }
}

/* ------------------------------------------------------------------ *
 * HTTP routes for the settings UI (loopback only)
 * ------------------------------------------------------------------ */

function isLoopback(address) {
  if (typeof address !== 'string') return false
  const value = address.toLowerCase()
  if (value === '::1') return true
  const v4 = value.startsWith('::ffff:') ? value.slice(7) : value
  const parts = v4.split('.')
  return parts.length === 4 && parts[0] === '127' && parts.every((p) => /^\d{1,3}$/.test(p) && Number(p) <= 255)
}

function trusted(request) {
  if (!isLoopback(request.socket?.remoteAddress)) return false
  const host = request.headers?.host
  if (typeof host !== 'string') return false
  let parsed
  try { parsed = new URL('http://' + host) } catch { return false }
  if (!isLoopback(parsed.hostname.replace(/^\[|\]$/g, ''))) return false
  if (request.headers['sec-fetch-site'] === 'cross-site') return false
  const origin = request.headers.origin
  if (origin === undefined) return true
  try {
    const o = new URL(origin)
    if (o.protocol === 'dsh-app:') return o.hostname === 'app'
    return isLoopback(o.hostname.replace(/^\[|\]$/g, ''))
  } catch { return false }
}

async function readBody(request, maxBytes = 1024 * 1024) {
  const chunks = []
  let size = 0
  // Do not let Node's async iterator destroy the socket before a 413 reply.
  const stream = typeof request.iterator === 'function' ? request.iterator({ destroyOnReturn: false }) : request
  for await (const chunk of stream) {
    size += chunk.length
    if (size > maxBytes) {
      request.resume?.()
      boardFailure('payload-too-large', '请求正文超出长度限制。')
    }
    chunks.push(chunk)
  }
  if (size === 0) return {}
  const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'))
  return parsed && typeof parsed === 'object' ? parsed : {}
}

function readBoardCommand(request) {
  if (String(request.headers['content-type']).split(';')[0].trim().toLowerCase() !== 'application/json') {
    boardFailure('content-type', '画布命令要求 JSON 请求。')
  }
  return readBody(request, MAX_COMMAND_BYTES)
}

// One prefix route, dispatching internally — the shape the host's webServer
// actually supports (see dsh-im-connect's `/api/dsh-im-connect` handler).
function mountRoutes(ctx, service, approved, strict = Boolean(approved)) {
  const webServer = ctx.get('webServer')
  if (!webServer || typeof webServer.register !== 'function') {
    console.warn('gui-dispatch: webServer unavailable; settings UI cannot reach the API')
    return () => {}
  }

  const BASE = '/api/gui-dispatch'

  /**
   * 写操作成功后广播「会话集合可能变了」。
   *
   * 挂在 reply 里统一处理，而不是每个写路由各写一遍 —— 漏一处就是
   * 「改完界面不动」，正是本次要修的问题。
   *
   * 失败响应（>=400）不广播：写没成功，界面没必要刷。
   *
   * @param {any} response Node response（其上挂着本次请求的 method）
   * @param {number} status response status
   * @returns {void}
   */
  function broadcastIfWrite(response, status) {
    const method = String(response && response.__guiDispatchMethod ? response.__guiDispatchMethod : 'GET')
    if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') return
    if (status >= 400) return
    eventHub.broadcast('sessions-changed', { at: new Date().toISOString() })
  }

  function reply(response, status, body) {
    const payload = JSON.stringify(body)
    response.writeHead(status, {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
    })
    response.end(payload)
    broadcastIfWrite(response, status)
  }

  async function dispatch(request, response) {
    if (!trusted(request)) return reply(response, 403, { ok: false, error: 'forbidden' })

    const url = new URL(request.url ?? BASE, 'http://127.0.0.1')
    const method = (request.method ?? 'GET').toUpperCase()
    // 挂到 response 上：reply 里要据此判断是否广播，用全局变量会被并发串掉。
    response.__guiDispatchMethod = method
    const rest = url.pathname.slice(BASE.length) || '/'

    try {
      // Strict mode protects the settings and ledger with native browser
      // admission as well as the existing loopback fence. It never exposes
      // an HTTP approval or uses a client-supplied actor for sending.
      if (strict || rest === '/board' || rest.startsWith('/board/')) {
        const connection = ctx.get('connection')
        const admission = connection?.admit?.(request)
        if (!connection?.browserPeer || admission?.peer !== connection.browserPeer) {
          return reply(response, 403, { ok: false, error: '要求已认证的 DSH 浏览器会话。' })
        }
      }
      if (rest === '/board' && method === 'GET') {
        return reply(response, 200, { ok: true, ...(approved ? await approved.snapshot() : { enabled: false }) })
      }
      if (rest === '/board/relations' && method === 'GET') {
        const id = url.searchParams.get('sessionId')
        const sessionId = url.searchParams.getAll('sessionId').length === 1 && id?.length <= 256 && normalizeSessionId(id) === id ? id : null
        return reply(response, 200, { ok: true, ...(approved ? await approved.relations(sessionId) : { enabled: false, available: false, rows: [] }) })
      }
      if (approved && method === 'POST' && rest === '/board/command') {
        return reply(response, 200, { ok: true, ...await approved.command(await readBoardCommand(request)) })
      }
      if (approved && method === 'POST' && ['/board/assign', '/board/revoke'].includes(rest)) {
        await approved.edit(rest.slice('/board/'.length), await readBoardCommand(request))
        return reply(response, 200, { ok: true })
      }
      if (strict && method === 'POST' && ['/dispatch', '/keepalive/wake', '/keepalive/tick', '/report-buffer/drain'].includes(rest)) {
        return reply(response, 409, { ok: false, code: 'board/legacy-paused', error: '画布授权模式暂停旧直发、主动探活和汇报投递。' })
      }
      // GET /events — SSE 推送「会话集合变了」。
      //
      // 注意：这条路由【不调用 reply】——SSE 连接要保持打开，
      // reply 会 writeHead + end，直接把流关掉。
      if (rest === '/events' && method === 'GET') {
        const accepted = eventHub.subscribe(response, request)
        if (accepted !== true) {
          // 超过订阅上限或响应不可写：明确拒绝，不要留半开的连接。
          return reply(response, 503, { ok: false, error: 'events: too many subscribers' })
        }
        return undefined
      }

      // GET /workspaces
      if (rest === '/workspaces' && method === 'GET') {
        return reply(response, 200, { ok: true, ...service.list() })
      }
      // POST /workspaces
      if (rest === '/workspaces' && method === 'POST') {
        const body = await readBody(request)
        return reply(response, 200, { ok: true, ...service.addWorkspace(body.name) })
      }
      // PUT|DELETE /workspaces/:id
      if (rest.startsWith('/workspaces/')) {
        const id = decodeURIComponent(rest.slice('/workspaces/'.length))
        if (method === 'PUT') {
          const body = await readBody(request)
          return reply(response, 200, { ok: true, ...service.renameWorkspace(id, body.name) })
        }
        if (method === 'DELETE') {
          return reply(response, 200, { ok: true, ...service.removeWorkspace(id) })
        }
      }
      // POST /sessions
      if (rest === '/sessions' && method === 'POST') {
        const body = await readBody(request)
        return reply(response, 200, {
          ok: true,
          ...service.addSession(body.workspaceId, { id: body.id, name: body.name, role: body.role }),
        })
      }
      // PUT|DELETE /sessions/:id
      // PUT /sessions/:id/comm — update the 通讯口 block of one session.
      // Goes through mutate() so the rules recompile immediately (决断4).
      if (rest.startsWith('/sessions/') && rest.endsWith('/comm') && method === 'PUT') {
        const id = decodeURIComponent(rest.slice('/sessions/'.length, -'/comm'.length))
        const body = await readBody(request)
        return reply(response, 200, {
          ok: true,
          ...await service.updateSessionCommValidated(body.workspaceId, id, {
            lines: body.lines,
            peers: body.peers,
            acceptFrom: body.acceptFrom,
            acceptExternal: body.acceptExternal,
            isSupervisor: body.isSupervisor,
            keepAlive: body.keepAlive,
            archive: body.archive,
            reportTo: body.reportTo,
            directSend: body.directSend,
          }),
        })
      }
      if (rest.startsWith('/sessions/')) {
        const id = decodeURIComponent(rest.slice('/sessions/'.length))
        if (method === 'PUT') {
          const body = await readBody(request)
          return reply(response, 200, {
            ok: true,
            ...service.updateSession(body.workspaceId, id, { id: body.id, name: body.name, role: body.role }),
          })
        }
        if (method === 'DELETE') {
          return reply(response, 200, {
            ok: true,
            ...service.removeSession(url.searchParams.get('workspaceId'), id),
          })
        }
      }
      // POST /dispatch
      if (rest === '/dispatch' && method === 'POST') {
        const body = await readBody(request)
        const result = await service.send({
          // HTTP 没有会话身份：传 null 让 authorized 走 external 分支（决断1）
          receiptTo: typeof body.caller === 'string' ? body.caller : null,
          sessionId: body.sessionId,
          workspaceId: body.workspaceId,
          name: body.name,
          text: body.text,
          wait: body.wait,
          maxChars: body.maxChars,
          timeoutMs: body.timeoutMs,
        })
        return reply(response, 200, { ok: true, result })
      }
      // Re-read config from disk and recompile the runtime rules.
      if (rest === '/reload' && method === 'POST') {
        service.reload()
        return reply(response, 200, { ok: true, ...service.list() })
      }
      // 决断4 同步按钮：force-recompile and report the diff.
      if (rest === '/comm/sync' && method === 'POST') {
        const { diff, rules } = service.syncComm()
        return reply(response, 200, {
          ok: true,
          inSync: diff.inSync,
          added: diff.added,
          removed: diff.removed,
          wildcardChanged: diff.wildcardChanged,
          hash: rules.hash,
          compiledAt: rules.compiledAt,
          wildcardSessions: rules.wildcardSessions,
          diagnostics: rules.diagnostics,
        })
      }
      // GET /report-buffer — queue state.
      if (rest === '/report-buffer' && method === 'GET') {
        return reply(response, 200, { ok: true, ...service.getReportBufferState() })
      }
      // POST /report-buffer/drain — force one drain (test / troubleshooting).
      if (rest === '/report-buffer/drain' && method === 'POST') {
        const result = await service.drainReports()
        return reply(response, 200, { ok: true, ...result })
      }
      // GET /report-buffer/unconfirmed — 待确认区列表（人工处理用）。
      if (rest === '/report-buffer/unconfirmed' && method === 'GET') {
        return reply(response, 200, { ok: true, items: service.listUnconfirmed() })
      }
      // POST /report-buffer/unconfirmed/:id/discard — 人工丢弃某条（不再投递）。
      if (rest.startsWith('/report-buffer/unconfirmed/') && rest.endsWith('/discard') && method === 'POST') {
        const id = decodeURIComponent(rest.slice('/report-buffer/unconfirmed/'.length, -'/discard'.length))
        return reply(response, 200, { ok: true, discarded: service.discardUnconfirmed(id) })
      }

      // POST /report-buffer/unconfirmed/:id/confirm — 人工确认某条已送达。
      if (rest.startsWith('/report-buffer/unconfirmed/') && rest.endsWith('/confirm') && method === 'POST') {
        const id = decodeURIComponent(rest.slice('/report-buffer/unconfirmed/'.length, -'/confirm'.length))
        return reply(response, 200, { ok: true, confirmed: service.confirmUnconfirmed(id) })
      }
      // GET /audit?limit=N — 只读审计尾部（面板审计尾用）。
      // 尾部倒读，不整文件加载；坏行跳过。
      if (rest === '/audit' && method === 'GET') {
        const rawLimit = Number.parseInt(String(url.searchParams.get('limit') ?? ''), 10)
        const limit = Number.isFinite(rawLimit) && rawLimit > 0 ? rawLimit : 50
        const items = readAuditTail(join(resolveHome(), 'gui-dispatch', 'audit.jsonl'), limit)
        return reply(response, 200, { ok: true, items })
      }

      // GET /report-suppressed?minutes=M — 近 M 分钟被抑制的汇报。
      if (rest === '/report-suppressed' && method === 'GET') {
        const rawMinutes = Number.parseInt(String(url.searchParams.get('minutes') ?? ''), 10)
        const minutes = Number.isFinite(rawMinutes) && rawMinutes > 0 ? rawMinutes : 10
        // 时间窗口筛选需要足够多的尾部记录；上限有界，不会整文件读。
        const records = readAuditTail(join(resolveHome(), 'gui-dispatch', 'audit.jsonl'), MAX_TAIL_LINES)
        const filtered = filterSuppressed(records, minutes, Date.now())
        return reply(response, 200, { ok: true, ...filtered })
      }

      // GET /version — which build is actually running.
      if (rest === '/version' && method === 'GET') {
        return reply(response, 200, { ok: true, ...readBuildInfo() })
      }
      // POST /probe — passive probe only (no prompts, no turns).
      if (rest === '/probe' && method === 'POST') {
        return reply(response, 200, { ok: true, ...service.probe() })
      }
      // POST /keepalive/wake — wake ONE session now (manual button).
      // Result is returned to the caller and written to the audit trail.
      if (rest === '/keepalive/wake' && method === 'POST') {
        const body = await readBody(request)
        const target = String(body?.sessionId ?? '').trim()
        if (target === '') {
          return reply(response, 400, { ok: false, error: 'sessionId is required' })
        }
        const result = await service.wakeOneNow(target)
        return reply(response, result.ok === true ? 200 : 400, result)
      }
      // POST /keepalive/tick — run one probe + wake cycle (manual/test trigger).
      if (rest === '/keepalive/tick' && method === 'POST') {
        const summary = await service.keepAliveTick()
        return reply(response, 200, { ok: true, ...summary })
      }
      // GET /keepalive/state — runtime state for troubleshooting.
      if (rest === '/keepalive/state' && method === 'GET') {
        return reply(response, 200, { ok: true, ...service.getKeepAliveState() })
      }
      // POST /comm/probe — real connectivity test for one edge.
      if (rest === '/comm/probe' && method === 'POST') {
        const body = await readBody(request)
        return reply(response, 200, {
          ok: true,
          ...service.probeEdge(String(body.from ?? ''), String(body.to ?? '')),
        })
      }
      // Detector view: current runtime rules vs. what the UI config would compile to.
      if (rest === '/comm/state' && method === 'GET') {
        const diff = service.getCommDiff()
        const rules = service.getCommRules()
        const report = service.getEdgeState()
        return reply(response, 200, {
          ok: true,
          inSync: diff.inSync,
          added: diff.added,
          removed: diff.removed,
          wildcardChanged: diff.wildcardChanged,
          hash: rules.hash,
          compiledAt: rules.compiledAt,
          wildcardSessions: rules.wildcardSessions,
          diagnostics: rules.diagnostics,
          // Real per-edge health: config + membership + target liveness.
          edges: report.edges,
          greenCount: report.greenCount,
          greyCount: report.greyCount,
          // 多对话线占用：排队位，非并行。
          lineUsage: service.getLineUsage(),
        })
      }
      return reply(response, 404, { ok: false, error: `no route: ${method} ${rest}` })
    } catch (error) {
      // 把错误码一并返回，调用方可据此区分饱和/授权/校验失败。
      const status = ['board/conflict', 'board/concurrent-write', 'board/stale'].includes(error?.code) ? 409
        : error?.code === 'board/payload-too-large' ? 413 : error?.code === 'board/content-type' ? 415 : 400
      return reply(response, status, {
        ok: false,
        error: String(error?.message ?? error),
        ...(error?.code ? { code: String(error.code) } : {}),
      })
    }
  }

  const dispose = webServer.register({
    kind: 'prefix',
    path: BASE,
    handler: dispatch,
  })
  return () => { try { dispose() } catch { /* ignore */ } }
}

/* ------------------------------------------------------------------ *
 * plugin entry
 * ------------------------------------------------------------------ */

/**
 * Announce an archived turn to its own reporter.
 *
 * The report is a pointer, not the payload: one line of summary plus the file
 * path. Dumping the full text would spam the recipient's channel and is exactly
 * what the outbox exists to avoid.
 *
 * @param {any} service dispatch service (for `send`)
 * @param {object} payload archived turn details
 * @returns {Promise<void>} delivery completion
 */
/**
 * Look up one session entry by id across all workspaces.
 *
 * @param {any} config dispatch config
 * @param {string} sessionId session id
 * @returns {any} session entry or undefined
 */
function sessionEntryOf(config, sessionId) {
  const workspaces = (config && config.workspaces) || []
  for (const workspace of workspaces) {
    const hit = (workspace.sessions || []).find((x) => x.id === sessionId)
    if (hit) return hit
  }
  return undefined
}

async function notifyOutboxReport(service, payload) {
  const { reportTo, sessionName, workspaceName, turn, path, bytes } = payload
  // 按词边界截断，避免把英文单词切成半个（曾出现「 uppre 」「er…」这种）。
  const summary = clipAtWordBoundary(String(payload.text ?? '').replace(/\s+/g, ' ').trim(), 120)
  const body = [
    '【落盘】' + sessionName + ' 第 ' + turn + ' 轮已存档',
    '工作区: ' + workspaceName,
    '文件: ' + path,
    '大小: ' + bytes + ' bytes',
    '摘要: ' + (summary || '(无)'),
  ].join('\n')
  // 内部汇报是「系统发给用户」的通知，不是会话间呼叫，
  // 因此走 internal 通道：不经过 canCall（否则会被 external-forbidden 拦掉），
  // 但仍保留自派单防护。
  // 自汇报无意义，且会造成循环；明确拒绝。
  if (reportTo === payload.sessionId) {
    console.warn('gui-dispatch: outbox report skipped (reportTo === source)', reportTo)
    return
  }
  // 直发：只有该会话显式开了 directSend 才走。缺省关闭，既有行为不变。
  // 直发只对 IM 目标有意义：session- 开头的目标是本机会话，没有飞书 chat_id。
  if (shouldUseDirectSend(sessionEntryOf(service.getConfig(), payload.sessionId))
    && String(reportTo ?? '').startsWith('im:')) {
    const direct = await service.sendDirect({
      reportId: 'report-' + String(turn) + '-' + String(payload.sessionId),
      reportTo,
      text: body,
    })
    if (direct && direct.ok === true) {
      service.audit({
        dispatchId: 'direct-send',
        action: 'direct-send-ok',
        caller: null,
        target: reportTo,
        status: 'sent',
        elapsedMs: 0,
        hop: 0,
      })
      return
    }
    if (direct && direct.unknown === true) {
      // 结果未知：可能已送达。绝不重试，直接进待确认区。
      service.audit({
        dispatchId: 'direct-send',
        action: 'direct-send-timeout',
        caller: null,
        target: reportTo,
        status: 'unknown',
        elapsedMs: 0,
        hop: 0,
      })
      service.parkUnconfirmed({
        id: 'direct-' + String(turn) + '-' + String(payload.sessionId),
        sessionId: payload.sessionId,
        reportTo,
        summary,
        text: body,
        reason: String(direct.reason || 'direct-send-timeout'),
        attempts: 1,
        turn,
      })
      return
    }
    if (direct && direct.unavailable === true) {
      // 凭据不可用是环境问题，不是投递结果：回退注入路径，汇报照常送达。
      service.audit({
        dispatchId: 'direct-send',
        action: 'direct-send-unavailable',
        caller: null,
        target: reportTo,
        status: String(direct.reason || 'credential-unavailable'),
        elapsedMs: 0,
        hop: 0,
      })
    } else {
      // 明确的失败（限流/被拒/参数错）：不重试，进待确认由人处理。
      // 回退到注入会绕过这里刚做的判断，等于把失败悄悄变成「再来一次」。
      service.audit({
        dispatchId: 'direct-send',
        action: 'direct-send-failed',
        caller: null,
        target: reportTo,
        status: String((direct && direct.reason) || 'failed'),
        elapsedMs: 0,
        hop: 0,
      })
      service.parkUnconfirmed({
        id: 'direct-failed-' + String(turn) + '-' + String(payload.sessionId),
        sessionId: payload.sessionId,
        reportTo,
        summary,
        text: body,
        reason: String((direct && direct.reason) || 'direct-send-failed'),
        attempts: 1,
        turn,
      })
      return
    }
  }

  // 汇报抑制：在【入队前】判定。被抑制时不入队，只写审计。
  // 这比「发出去再过滤」更彻底：队列里根本不会出现不该打扰用户的东西。
  const finishedAt = payload.finishedAt ?? Date.now()
  const verdict = service.decideReport({
    sessionId: payload.sessionId,
    turn,
    text: payload.text,
    status: payload.status ?? 'done',
    kind: payload.kind ?? 'report',
  }, finishedAt)
  if (verdict.suppress === true) return

  // 频率超限时不是逐条报，而是并入一条汇总：保留「发生了多少轮」这件事，
  // 不保留每一轮的细节——细节已在 outbox 目录里。
  const finalBody = verdict.merge === true
    ? [
      '【落盘·汇总】' + sessionName + ' 近期多轮已存档',
      '工作区: ' + workspaceName,
      '本轮文件: ' + path,
      '摘要: ' + (summary || '(无)'),
      '（10 分钟内汇报已达上限，后续合并为汇总）',
    ].join(NEWLINE)
    : body

  // 三级缓冲：不再直发，入队由串行消费者统一送出。
  // 这样多会话同时完成时，IM 侧收到的是一条条有间隔的汇报，
  // 而不是一串并发请求（那正是把通道打挂的原因）。
  service.queueReport({
    sessionId: payload.sessionId,
    sessionName,
    reportTo,
    finishedAt,
    summary,
    path,
    text: finalBody,
  })
}

export function apply(ctx, config) {
  // 每次都重置，而不是「有效才覆盖」。
  // 否则同一进程内第二次 apply(空配置) 会继承上一次的默认值——
  // 以前靠测试里的 ?v= 随机 query 重新求值模块把这个泄漏掩盖了。
  DEFAULT_MAX_CHARS = Number.isFinite(config?.defaultMaxChars) && config.defaultMaxChars > 0
    ? Math.floor(config.defaultMaxChars)
    : FALLBACK_MAX_CHARS
  DEFAULT_WAIT_MS = Number.isFinite(config?.defaultWaitMs) && config.defaultWaitMs > 0
    ? Math.floor(config.defaultWaitMs)
    : FALLBACK_WAIT_MS
  const service = createService(ctx, config)
  const approved = config?.explicitApproval === true ? createApprovedDispatchHost({
    ctx, file: join(resolveHome(), 'gui-dispatch', 'approved-board-v1.json'),
    legacy: () => service.getConfig(),
    changed: () => eventHub.broadcast('sessions-changed', { at: new Date().toISOString() }),
    waitMs: Math.min(DEFAULT_WAIT_MS, 300_000),
  }) : null
  if (approved) ctx.effect(() => () => approved.dispose(), 'gui-dispatch: approved orders')
  ctx.effect(() => {
    // 插件卸载时主动断开所有 SSE 订阅，不留悬挂连接。
    return () => eventHub.closeAll()
  }, 'gui-dispatch: events')
  ctx.effect(() => registerTools(ctx, service, approved), 'gui-dispatch: tools')
  ctx.effect(() => mountRoutes(ctx, service, approved), 'gui-dispatch: routes')

  // A 模式使用宿主事件重读原生名单，不维护第二份会话目录。
  if (approved) ctx.effect(() => {
    if (typeof ctx.on !== 'function') return () => {}
    let pending
    const refresh = () => {
      if (pending || eventHub.size() === 0) return
      pending = setTimeout(() => {
        pending = undefined
        eventHub.broadcast('sessions-changed', { at: new Date().toISOString() })
      }, 150)
      pending.unref?.()
    }
    const dispose = ['api-session/added', 'api-session/removed', 'api-session/status']
      .map((name) => ctx.on(name, refresh))
    dispose.push(ctx.on('domain/changed', (change) => { if (change?.domain === 'workspace') refresh() }))
    dispose.push(ctx.on('session/event', (_session, event) => {
      if (event?.type === 'session/title' || event?.type === 'turn/start') refresh()
    }))
    return () => {
      if (pending) clearTimeout(pending)
      for (const release of dispose) if (typeof release === 'function') release()
    }
  }, 'gui-dispatch: native directory events')

  // 仅旧模式保留按持久会话 ID 的轮询。
  if (!approved) ctx.effect(() => {
    if (typeof ctx.on !== 'function') return () => {}
    let disposed = false
    /** @type {Set<string>|null} */
    let last = null

    const tick = async () => {
      if (disposed) return
      const store = ctx.get('sessionPersistence')
      if (!store || typeof store.list !== 'function') return
      let elements
      try {
        elements = await store.list()
      } catch {
        return
      }
      const current = collectSessionIds(elements)
      // 投影与 SSE 共用这份快照：exists 字段由此而来。
      service.noteSessionSnapshot(current)
      if (last !== null) {
        const diff = diffSessionIds(last, current)
        if (diff.changed === true) {
          eventHub.broadcast('sessions-changed', { at: new Date().toISOString() })
        }
      }
      last = current
    }

    void tick()
    const timer = setInterval(() => { void tick() }, 3000)
    if (timer && typeof timer.unref === 'function') timer.unref()
    return () => {
      disposed = true
      clearInterval(timer)
    }
  }, 'gui-dispatch: session snapshot')

  // 回合统计：独立监听 session/event，收集「时长」与「工具调用数」。
  // 必须在落盘守卫【之前】注册，这样守卫收到 turn/end 时统计已就绪。
  ctx.effect(() => {
    if (typeof ctx.on !== 'function') return () => {}
    const releaseEvents = ctx.on('session/event', (session, event) => {
      const sessionId = session?.id
      if (typeof sessionId !== 'string') return
      approved?.observe(sessionId, event)
      service.noteTurnEvent(sessionId, event, Date.now())
    })
    const releaseDisposal = approved && ctx.on('agent/disposed', ({ agent }) => {
      if (typeof agent?.id === 'string') approved.forgetOrigin(agent.id)
    })
    return () => { releaseEvents?.(); releaseDisposal?.() }
  }, 'gui-dispatch: turn stats')

  // 落盘守卫：事件驱动（session/event → turn/end），不轮询。
  ctx.effect(() => installOutbox({
    ctx,
    getConfig: () => service.getConfig(),
    root: join(resolveHome(), 'gui-dispatch', 'outbox'),
    readFinalText: (session) => lastAssistantText(session),
    // Preserve the local archive, but no legacy auto-forward alongside A-mode.
    notify: approved ? undefined : (payload) => notifyOutboxReport(service, payload),
    log: (message, detail) => console.log('gui-dispatch:', message, detail ?? ''),
  }), 'gui-dispatch: outbox')

  // 检测器兜底：UI 保存会立即重编译（见 mutate），这个定时器只负责发现
  // 「配置文件被 UI 之外的东西改了」的情况（决断 4）。
  ctx.effect(() => {
    const timer = setInterval(() => {
      try {
        const diff = service.getCommDiff()
        if (!diff.inSync) {
          console.warn('gui-dispatch: comm rules out of sync with config', diff)
        }
      } catch {
        // Detector must never crash the host.
      }
    }, 15000)
    if (timer && typeof timer.unref === 'function') timer.unref()
    return () => clearInterval(timer)
  }, 'gui-dispatch: comm detector')

  // 汇报缓冲消费者：每 2 秒排空一次队列。A 模式保留队列数据、暂停旧投递。
  if (!approved) ctx.effect(() => {
    let disposed = false
    const timer = setInterval(async () => {
      if (disposed) return
      try {
        await service.drainReports()
      } catch (error) {
        console.warn('gui-dispatch: report buffer drain failed', String(error?.message ?? error))
      }
    }, 2000)
    // unref：定时器不应独占进程生命周期（宿主内无差别，测试与本进程退出不被拖住）
    if (timer && typeof timer.unref === 'function') timer.unref()
    return () => {
      disposed = true
      clearInterval(timer)
    }
  }, 'gui-dispatch: report buffer')
}

/** 仅测试用：暴露内部纯函数，生产代码不依赖。 */
export const __test = { sleep, describeWakeFailure }
