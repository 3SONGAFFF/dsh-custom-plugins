// dsh-gui-dispatch — browser half.
// Settings page follows the user's hand-drawn table:
//
//   ┌─────────────── X X X 工作区 ───────────────┐   ← header = 工作区 selector
//   ├───────────────┬────────────────────────────┤
//   │ xx 会话        │ ID                          │
//   │ xx 会话        │ ID                          │
//   ├───────────────┼────────────────────────────┤
//   │       ＋       │            ＋               │   ← add session / add workspace
//   └───────────────┴────────────────────────────┘
//
// Bilingual (zh/en) and dark-mode aware through theme tokens.
function registerDispatchClient(createCanvasClient = null) {
window.__ModuleLoader__.load({
  id: 'dsh-gui-dispatch',
  factory: (require) => {
    'use strict'
    const module = { exports: {} }
    const exports = module.exports
    const React = require('react')
    const h = React.createElement

    const API = '/api/gui-dispatch'

    const DICT = {
      zh: {
        title: 'GUI 会话投递',
        desc: '把任务从一个 GUI 会话投递到另一个会话，使用与 GUI 相同的发送通道。',
        workspaceHeader: '工作区',
        addWorkspace: '新增工作区',
        renameWorkspace: '重命名工作区',
        deleteWorkspace: '删除工作区',
        workspaceName: '工作区名称',
        colSession: '会话',
        colId: 'ID',
        colRole: '职责',
        addSession: '新增会话',
        save: '保存',
        cancel: '取消',
        edit: '编辑',
        remove: '删除',
        online: '在线',
        offline: '离线',
        emptyWorkspaces: '还没有工作区，点表格底部的 ＋ 新建。',
        emptySessions: '这个工作区还没有会话，点表格底部的 ＋ 新增。',
        placeholderId: 'session-xxxxxxxx-xxxx-...',
        placeholderName: '例如：审查官',
        placeholderRole: '例如：代码审查',
        confirmDeleteWorkspace: '删除工作区「{name}」及其会话？',
        confirmDeleteSession: '删除会话「{name}」？',
        duplicate: '该工作区已有相同会话 ID',
        invalidId: '会话 ID 需形如 session-xxxxxxxx 或 im:weixin_...',
        count: '共 {n} 个',
        switchWorkspace: '切换工作区',
        commInSync: '通讯口规则已同步',
        commStale: 'UI 配置与运行时规则不一致，请点同步',
        commSync: '同步',
        commSyncing: '同步中…',
        commWildcard: '通配',
        commWildcardHint: '该会话拥有 peers:["*"] 通配授权，可呼叫所有已登记会话',
        commExpand: '通讯口',
        commCollapse: '收起',
        commEnabled: '通讯口启用',
        commLineCount: '对话线条数',
        commLineUsage: '条线',
        commLineBusy: '条忙',
        commLineHint: '排队位，非并行。每条线同时只承载一个任务，需要更多并发请把线数调大。',
        commLineSaturated: '条线已满，近期被拒 N 次，可考虑调大线数',
        commPeers: '可呼叫（peers）',
        commAcceptFrom: '接受来自（acceptFrom）',
        commWildcardToggle: '通配授权：可呼叫所有已登记会话',
        commKeepAlive: '派活时自动唤醒',
        commArchive: '落盘归档',
        commArchiveHint: '开启后，该会话每轮结束的最终回复会写到本地 outbox 目录，聊天丢了内容还在。关闭则只靠聊天记录。',
        commReportTo: '汇报给',
        commReportToHint: '落盘后向该会话发送一条摘要+路径，不带全文。填 session- 或 im: 开头的会话 id，例如 im:feishu_xxx:dm:xxx。留空表示只落盘不汇报。',
        commDirectSend: '直发到飞书（不走注入）',
        commDirectSendHint: '绕过会话注入，直接调用飞书消息接口。默认关闭；凭据不可用时自动回退到注入路径。',
        commKeepAliveHint: '只在派单且目标离线时才唤醒，空闲不消耗。已取消定时唤醒。每 5 分钟最多一次，每天最多 20 次，连续失败 2 次会自动关闭。',
        commWakeNow: '立即唤醒',
        commWakeOk: '已唤醒',
        commWakeFail: '唤醒失败',
        commWakeToday: '今日已唤醒',
        commWakeTimes: '次',
        commWakeLimit: '已达每日上限 20 次，明天自动恢复',
        commWakeDisabled: '因连续失败已自动关闭',
        commWakeRestore: '恢复自动唤醒',
        cockpitTitle: '总管面板',
        consoleTitle: '大总管控制台',
        consoleDesc: '会话、通讯、汇报、待确认与诊断工具集中在这里，按分类折叠查看。',
        consoleChipAll: '全部',
        consoleCatOverview: '总览',
        consoleCatSessions: '会话与通讯',
        consoleCatReports: '汇报与审计',
        consoleCatPending: '待确认',
        consoleCatTools: '诊断与工具',
        consoleFilterAllSessions: '全部会话',
        consoleFilterAllActions: '全部动作',
        consoleActionSend: '发送',
        consoleActionSuppressed: '被抑制',
        consoleActionFallback: '回退',
        consoleSumOnline: '在线',
        consoleSumEdges: '绿/灰',
        consoleWorkspaceEmpty: '该工作区没有可用会话',
        cockpitDesc: '看清楚谁在跟谁通、通没通、卡在哪。只读为主，动作为辅。',
        cockpitOverview: '总览',
        cockpitSessions: '会话',
        cockpitOnline: '在线',
        cockpitEdges: '边',
        cockpitQueue: '队列',
        cockpitLastFailure: '最近失败',
        cockpitNever: '从未',
        cockpitReportFlow: '汇报流',
        cockpitColSession: '会话',
        cockpitColArchive: '归档',
        cockpitColReportTo: '汇报对象',
        cockpitColReported: '近10分钟已报',
        cockpitColSuppressed: '被抑制',
        cockpitOn: '开',
        cockpitOff: '关',
        cockpitNoReportTo: '未配置',
        cockpitNone: '—',
        cockpitFilterAll: '全部会话',
        cockpitUnknownSession: '未知会话',
        cockpitAudit: '审计尾',
        cockpitAuditEmpty: '暂无审计记录',
        cockpitWakeRestore: '恢复自动唤醒',
        cockpitMatrix: '通讯矩阵',
        cockpitMatrixEmpty: '暂无通讯配置',
        cockpitMatrixLegend: '绿=可呼叫　灰=不可达　空=无授权',
        cockpitMatrixOmitted: '已省略无通讯配置的会话数：',
        cockpitMatrixNoEdge: '双方未配置通讯口',
        cockpitColWake: '唤醒',
        cockpitWake: '唤醒',
        cockpitWakeOk: '已唤醒',
        cockpitWakeFail: '唤醒失败',
        cockpitWakeLimit: '今日已达上限',
        cockpitWakeClosed: '连续失败已自动关闭',
        cockpitUnconfirmed: '待确认',
        cockpitNoUnconfirmed: '没有待确认',
        cockpitConfirm: '确认已处理',
        cockpitDiscard: '丢弃',
        cockpitDiscardAsk: '丢弃后该汇报不会再投递，确定？',
        cockpitDiscardYes: '确认丢弃',
        cockpitDiscardNo: '取消',
        cockpitAutoRefresh: '自动刷新',
        cockpitRefreshedAt: '刷新于',
        cockpitRefreshFailed: '刷新失败',
        cockpitActions: '动作',
        cockpitSync: '同步规则',
        cockpitProbe: '探活',
        cockpitTestEdge: '测试连通',
        cockpitPickSource: '源会话',
        cockpitPickTarget: '目标会话',
        cockpitNeedSource: '先选源会话',
        cockpitNeedTarget: '再选目标会话',
        cockpitBusy: '进行中…',
        cockpitSyncOk: '已同步',
        cockpitSyncFail: '同步失败',
        cockpitProbeOk: '已探活',
        cockpitProbeFail: '探活失败',
        cockpitTestOk: '连通正常',
        cockpitTestFail: '连通失败',
        cockpitLoading: '加载中…',
        cockpitBlockError: '此区块加载失败',
        cockpitNoSession: '暂无会话',
        commWildcardWarning: '⚠ 通配权限极大，仅总管类会话应开启；开启后该会话可向任意已登记会话发起通讯。',
        commNoPeers: '簿内还没有其他会话',
        reasonCrossWorkspace: '该会话在另一个工作区（仍可呼叫，请确认对象正确）',
        reasonNotOnline: '该会话当前不在线，呼叫会失败',
        reasonNoComm: '该会话的通讯口已关闭，无法接收',
        buildInfo: '运行版本',
        buildInfoHint: '若显示的不是最新 commit，说明宿主加载的是旧构建，需重启宿主',
        commEdges: '在线边',
        commEdgesUnit: '条边',
        commMetricsHint: '口径说明：顶部「在线边 N/M」按【边】计数（一次有方向的授权 = 一条边），列表里的「已授权」按【会话】显示——一个会话可同时拥有多条边，所以数字看起来会不同。灰边 = 目标离线或已移除。',
        commEnabledHint: '关闭后该会话既不发出也不接收任何通讯，等于整条电话线停用；已配置的授权会保留，重新开启后恢复。',
        badgeRegistered: '在册',
        badgeSectionLabel: '状态：',
        commStateGreen: '通讯可用（至少一条线连通）',
        commStateAmber: '通讯口开启，但目标均不可达',
        commStateGrey: '通讯口已关闭',
        commStateNone: '未配置通讯口',
        badgeRegisteredHint: '已在会话簿登记，可被授权与投递',
        badgeOnline: '在线',
        badgeOnlineHint: '宿主内存在活跃 agent，可即时接收',
        badgeRuleHit: '已授权',
        commLegendGreen: '绿 = 配置一致 + 双方在册 + 目标在线',
        commLegendGrey: '灰 = 目标离线或已移除（配置仍在，恢复在线后自动变绿）',
        commLegendProbe: '点「测试连通」可实测一次，结果含原因与最近成功时间',
        badgeRuleHitHint: '配置与运行时规则一致（点「测试连通」可实测）',
        commEdgeHint: '绿=配置一致且目标在线；灰=目标离线或会话已移除',
        boardTitle: '显式派单授权',
        boardApproval: '工单须在发起会话的 DSH 原生审批卡放行；这里仅查看工单和结果。',
        boardStrict: '严格模式下，旧直发、旧自动汇报和会触发唤醒的探活暂停；旧配置和落盘保留。主管身份不等于派单授权。',
        boardDisabled: '宿主未启用显式派单。',
        boardRefresh: '刷新显式派单',
        boardLoading: '正在读取宿主会话目录与工单…',
        boardLoadError: '读取显式派单失败，已暂停变更',
        boardInvalidResponse: '宿主返回的数据不完整。',
        boardDirectoryUnavailable: '宿主会话目录暂不可用。仍可撤销已有授权；暂不能指定主管或新增授权。',
        boardWriteError: '显式派单设置未能保存',
        boardLeads: '主管配置',
        boardGlobal: '大总管',
        boardWorkspace: '工作区主管',
        boardUnassigned: '未指定',
        boardNoWorkspace: '未归属工作区',
        boardArchived: '已归档',
        boardPick: '请选择会话',
        boardAssign: '指定主管',
        boardGrants: '定向授权（仅发起方 → 接收方）',
        boardFrom: '发起会话',
        boardTo: '接收会话',
        boardGrant: '新增定向授权',
        boardRevoke: '撤销授权',
        boardNoGrants: '暂无显式授权。',
        boardLegacy: '旧授权预览（只读，不会自动应用）',
        boardNoLegacy: '无旧授权可预览。',
        boardOrders: '工单（只读）',
        boardNoOrders: '暂无工单。',
        boardOrderId: '工单 ID：{id}',
        boardResult: '结果：',
        boardStatusDraft: '待原生审批',
        boardStatusApproved: '已放行',
        boardStatusRevoked: '已撤销',
        boardStatusRejected: '已拒绝',
        boardStatusSending: '投递中',
        boardStatusDone: '已完成',
        boardStatusFailed: '失败',
        boardStatusUncertain: '投递结果不确定',
      },
      en: {
        title: 'GUI Dispatch',
        desc: 'Deliver a task from one GUI session to another through the same channel the GUI uses.',
        workspaceHeader: 'Workspace',
        addWorkspace: 'New workspace',
        renameWorkspace: 'Rename workspace',
        deleteWorkspace: 'Delete workspace',
        workspaceName: 'Workspace name',
        colSession: 'Session',
        colId: 'ID',
        colRole: 'Role',
        addSession: 'Add session',
        save: 'Save',
        cancel: 'Cancel',
        edit: 'Edit',
        remove: 'Remove',
        online: 'online',
        offline: 'offline',
        emptyWorkspaces: 'No workspaces yet — press ＋ at the bottom of the table.',
        emptySessions: 'No sessions in this workspace — press ＋ at the bottom.',
        placeholderId: 'session-xxxxxxxx-xxxx-...',
        placeholderName: 'e.g. Reviewer',
        placeholderRole: 'e.g. code review',
        confirmDeleteWorkspace: 'Delete workspace "{name}" and its sessions?',
        confirmDeleteSession: 'Delete session "{name}"?',
        duplicate: 'This workspace already has that session ID',
        invalidId: 'Session ID must look like session-xxxxxxxx or im:weixin_...',
        count: '{n} total',
        switchWorkspace: 'Switch workspace',
        commInSync: 'Comm rules in sync',
        commStale: 'UI config differs from runtime rules — press Sync',
        commSync: 'Sync',
        commSyncing: 'Syncing…',
        commWildcard: 'wildcard',
        commWildcardHint: 'This session holds peers:["*"] and may call any registered session',
        commExpand: 'Comm',
        commCollapse: 'Collapse',
        commEnabled: 'Comm enabled',
        commLineCount: 'Phone lines',
        commLineUsage: 'lines',
        commLineBusy: 'busy',
        commLineHint: 'Queue slots, not parallelism. One task per line at a time; raise the count for more concurrency.',
        commLineSaturated: 'lines saturated, rejected N times recently — consider raising the count',
        commPeers: 'Can call (peers)',
        commAcceptFrom: 'Accepts from (acceptFrom)',
        commWildcardToggle: 'Wildcard: may call any registered session',
        commKeepAlive: 'Auto-wake on dispatch',
        commArchive: 'Archive to disk',
        commArchiveHint: 'When on, the final reply of every turn is written to the local outbox directory, so a lost chat message does not lose the content.',
        commReportTo: 'Report to',
        commReportToHint: 'After archiving, send a summary + file path to this session (no full text). Use a session- or im: prefixed id. Leave empty to archive without reporting.',
        commDirectSend: 'Send directly to Feishu',
        commDirectSendHint: 'Bypass prompt injection and call the Feishu message API. Off by default; falls back to injection when credentials are unavailable.',
        commKeepAliveHint: 'Wakes the target only when dispatching to an offline session; idle sessions cost nothing. Timer-based waking is gone. At most once per 5 minutes, 20 per day, auto-disabled after 2 consecutive failures.',
        commWakeNow: 'Wake now',
        commWakeOk: 'Woken',
        commWakeFail: 'Wake failed',
        commWakeToday: 'Woken today',
        commWakeTimes: '',
        commWakeLimit: 'Daily limit of 20 reached; resets tomorrow',
        commWakeDisabled: 'Auto-disabled after consecutive failures',
        commWakeRestore: 'Restore auto-wake',
        cockpitTitle: 'Supervisor panel',
        consoleTitle: 'Supervisor console',
        consoleDesc: 'Sessions, comm, reports, pending and diagnostics, grouped and collapsible.',
        consoleChipAll: 'All',
        consoleCatOverview: 'Overview',
        consoleCatSessions: 'Sessions & comm',
        consoleCatReports: 'Reports & audit',
        consoleCatPending: 'Pending',
        consoleCatTools: 'Diagnostics',
        consoleFilterAllSessions: 'All sessions',
        consoleFilterAllActions: 'All actions',
        consoleActionSend: 'sent',
        consoleActionSuppressed: 'suppressed',
        consoleActionFallback: 'fallback',
        consoleSumOnline: 'online',
        consoleSumEdges: 'green/grey',
        consoleWorkspaceEmpty: 'No usable sessions in this workspace',
        cockpitDesc: 'See who can reach whom, whether it works, and where it is stuck.',
        cockpitOverview: 'Overview',
        cockpitSessions: 'sessions',
        cockpitOnline: 'online',
        cockpitEdges: 'edges',
        cockpitQueue: 'queue',
        cockpitLastFailure: 'last failure',
        cockpitNever: 'never',
        cockpitReportFlow: 'Report flow',
        cockpitColSession: 'Session',
        cockpitColArchive: 'Archive',
        cockpitColReportTo: 'Reports to',
        cockpitColReported: 'Reported (10m)',
        cockpitColSuppressed: 'Suppressed',
        cockpitOn: 'on',
        cockpitOff: 'off',
        cockpitNoReportTo: 'not set',
        cockpitNone: '—',
        cockpitFilterAll: 'All sessions',
        cockpitUnknownSession: 'Unknown session',
        cockpitAudit: 'Audit tail',
        cockpitAuditEmpty: 'No audit records yet',
        cockpitWakeRestore: 'Restore auto-wake',
        cockpitMatrix: 'Comm matrix',
        cockpitMatrixEmpty: 'No comm config yet',
        cockpitMatrixLegend: 'green=callable  grey=unreachable  empty=no grant',
        cockpitMatrixOmitted: 'Sessions without comm config omitted:',
        cockpitMatrixNoEdge: 'No comm port configured either way',
        cockpitColWake: 'Wake',
        cockpitWake: 'Wake',
        cockpitWakeOk: 'woken',
        cockpitWakeFail: 'wake failed',
        cockpitWakeLimit: 'daily cap reached',
        cockpitWakeClosed: 'auto-closed after failures',
        cockpitUnconfirmed: 'Pending confirmation',
        cockpitNoUnconfirmed: 'Nothing pending',
        cockpitConfirm: 'Mark handled',
        cockpitDiscard: 'Discard',
        cockpitDiscardAsk: 'Discarding drops this report for good. Sure?',
        cockpitDiscardYes: 'Discard it',
        cockpitDiscardNo: 'Cancel',
        cockpitAutoRefresh: 'Auto refresh',
        cockpitRefreshedAt: 'refreshed',
        cockpitRefreshFailed: 'refresh failed',
        cockpitActions: 'Actions',
        cockpitSync: 'Sync rules',
        cockpitProbe: 'Probe',
        cockpitTestEdge: 'Test edge',
        cockpitPickSource: 'Source',
        cockpitPickTarget: 'Target',
        cockpitNeedSource: 'Pick a source session first',
        cockpitNeedTarget: 'Pick a target session',
        cockpitBusy: 'working…',
        cockpitSyncOk: 'synced',
        cockpitSyncFail: 'sync failed',
        cockpitProbeOk: 'probed',
        cockpitProbeFail: 'probe failed',
        cockpitTestOk: 'edge ok',
        cockpitTestFail: 'edge failed',
        cockpitLoading: 'loading…',
        cockpitBlockError: 'This block failed to load',
        cockpitNoSession: 'No sessions yet',
        commWildcardWarning: 'Warning: wildcard grants every registered session as a target. Supervisors only.',
        commNoPeers: 'No other sessions in the book',
        reasonCrossWorkspace: 'Lives in another workspace (still callable — confirm the target)',
        reasonNotOnline: 'Offline right now; the call would fail',
        reasonNoComm: 'This session has its comm line disabled',
        buildInfo: 'Running build',
        buildInfoHint: 'If this is not the newest commit, the host is serving a stale build — restart it',
        commEdges: 'Live edges',
        commEdgesUnit: 'edges',
        commMetricsHint: 'Counting rule: the top badge counts EDGES (one directional grant = one edge); the per-row "granted" badge is per SESSION. One session can hold several edges, so the numbers legitimately differ. Grey edge = target offline or removed.',
        commEnabledHint: 'When off, this session neither sends nor receives anything — the whole line is disabled. Configured grants are kept and resume when re-enabled.',
        badgeRegistered: 'listed',
        badgeSectionLabel: 'Status: ',
        commStateGreen: 'Reachable (at least one line is up)',
        commStateAmber: 'Comm enabled, but no target is reachable',
        commStateGrey: 'Comm line disabled',
        commStateNone: 'Comm not configured',
        badgeRegisteredHint: 'Registered in the session book; can be granted and dispatched to',
        badgeOnline: 'online',
        badgeOnlineHint: 'A live agent exists in the host; can receive immediately',
        badgeRuleHit: 'granted',
        commLegendGreen: 'Green = config ok + both listed + target online',
        commLegendGrey: 'Grey = target offline or removed (grants kept; turns green when back)',
        commLegendProbe: 'Press Test to probe once; result includes the reason and last success time',
        badgeRuleHitHint: 'Config matches the runtime rules (use "Test" to probe for real)',
        commEdgeHint: 'Green = config ok and target online; grey = target offline or removed',
        boardTitle: 'Explicit dispatch authorization',
        boardApproval: 'Release an order on the native DSH approval card in the originating session. This section only shows orders and results.',
        boardStrict: 'Strict mode pauses legacy direct sends, automatic reports, and probes that wake sessions. Legacy configuration and disk archives are kept. A lead role does not grant dispatch rights.',
        boardDisabled: 'Explicit dispatch is not enabled on this host.',
        boardRefresh: 'Refresh explicit dispatch',
        boardLoading: 'Loading the host session directory and orders…',
        boardLoadError: 'Could not load explicit dispatch; changes are paused',
        boardInvalidResponse: 'The host returned an incomplete response.',
        boardDirectoryUnavailable: 'The host session directory is unavailable. You can revoke existing grants, but cannot assign leads or add grants.',
        boardWriteError: 'Could not save explicit dispatch settings',
        boardLeads: 'Lead assignments',
        boardGlobal: 'Global lead',
        boardWorkspace: 'Workspace lead',
        boardUnassigned: 'Unassigned',
        boardNoWorkspace: 'No workspace',
        boardArchived: 'Archived',
        boardPick: 'Select a session',
        boardAssign: 'Assign lead',
        boardGrants: 'Directional grants (sender → receiver only)',
        boardFrom: 'Sender session',
        boardTo: 'Receiver session',
        boardGrant: 'Add directional grant',
        boardRevoke: 'Revoke grant',
        boardNoGrants: 'No explicit grants yet.',
        boardLegacy: 'Legacy grants (read-only preview; never applied automatically)',
        boardNoLegacy: 'No legacy grants to preview.',
        boardOrders: 'Orders (read-only)',
        boardNoOrders: 'No orders yet.',
        boardOrderId: 'Order ID: {id}',
        boardResult: 'Result:',
        boardStatusDraft: 'Awaiting native approval',
        boardStatusApproved: 'Approved',
        boardStatusRevoked: 'Revoked',
        boardStatusRejected: 'Rejected',
        boardStatusSending: 'Sending',
        boardStatusDone: 'Done',
        boardStatusFailed: 'Failed',
        boardStatusUncertain: 'Delivery result uncertain',
      },
    }

    /**
     * Self-drawn checkbox indicator.
     *
     * The native control is hidden with appearance:none (a bare input renders a
     * white system block and reads as "unstyled"), and this 14px circle carries
     * the state instead: hollow when off, brand-filled with a check when on.
     */
    /**
     * Self-drawn checkbox.
     *
     * A native <input type="checkbox"> always rendered as an unstyled white
     * block, and hiding it with clip/pointer-events made it unclickable — the
     * marker then looked permanently unchecked. This behaves like a checkbox
     * (role, aria-checked, keyboard) without owning any native appearance.
     */
    function CheckMark({ checked, onChange, label, disabled }) {
      return h('button', {
        type: 'button',
        role: 'checkbox',
        'aria-checked': checked ? 'true' : 'false',
        'aria-label': label || undefined,
        'data-checked': checked ? 'true' : 'false',
        disabled: disabled ? 'true' : undefined,
        onClick: disabled ? undefined : (e) => { e.preventDefault(); e.stopPropagation(); onChange(!checked) },
        style: {
          display: 'inline-flex',
          alignItems: 'center',
          justifyContent: 'center',
          width: 16,
          height: 16,
          padding: 0,
          margin: 0,
          boxSizing: 'border-box',
          // 圆角 4px：比圆形更容易看清对勾，也比原生方块柔和。
          borderRadius: '4px',
          flex: 'none',
          cursor: disabled ? 'not-allowed' : 'pointer',
          // 未选中：低对比描边 + 中性半透明填充。浅色主题下透明会透出白底，看着像白块。
          // 选中：反转配色（前景色实心 + 页面色对勾），任何主题下都有对比度。
          border: '1.5px solid ' + (checked ? T.label : T.checkOff),
          background: checked ? T.label : 'rgba(127,127,127,0.18)',
          // 显式重置，防止 UA 给 button 兜底白底。
          backgroundColor: checked ? T.label : 'rgba(127,127,127,0.18)',
          appearance: 'none',
          WebkitAppearance: 'none',
          transition: 'background 120ms ease, border-color 120ms ease',
          outlineOffset: 2,
        },
      },
        checked
          ? h('svg', { width: 10, height: 10, viewBox: '0 0 12 12', style: { display: 'block' } },
            h('polyline', {
              points: '1.5,6.5 4.5,9.5 10.5,2.5',
              fill: 'none',
              stroke: T.page,
              strokeWidth: 2,
              strokeLinecap: 'round',
              strokeLinejoin: 'round',
            }))
          : null)
    }

    /**
     * Inline style tokens.
     *
     * The host forbids injecting a <style> element, so every visual rule is an
     * inline style object built from the theme's --dsw-alias-* custom
     * properties. Keeping them in one table makes the palette auditable.
     */
    const T = {
      text: 'var(--dsw-alias-label-primary,#e7e9ee)',
      textDim: 'var(--dsw-alias-label-tertiary,#9aa3b2)',
      textSec: 'var(--dsw-alias-label-secondary,#b8bfcc)',
      border: 'var(--dsw-alias-border-l1,rgba(148,163,184,.2))',
      borderStrong: 'var(--dsw-alias-border-l2,rgba(148,163,184,.32))',
      // 未选中复选框的描边：最低对比度那一档 + 半透明兜底，
      // 避免在深色主题下看起来像原生白块。
      checkOff: 'var(--dsw-alias-label-tertiary,rgba(154,163,178,.45))',
      bg1: 'var(--dsw-alias-bg-layer-1,rgba(148,163,184,.04))',
      bg2: 'var(--dsw-alias-bg-layer-2,rgba(148,163,184,.08))',
      hover: 'var(--dsw-alias-interactive-bg-hover,rgba(148,163,184,.1))',
      brand: 'var(--dsw-alias-brand-primary,#2f6bff)',
      // 反转对用色：前景(label) ↔ 页面(page)。两者在深浅主题下互换，
      // 用它们做「底/字」对可以保证任何主题下都有对比度。
      label: 'var(--dsw-alias-label-primary,#e7e9ee)',
      // 页面底色：本版 DSH 只定义 --dsw-alias-bg-base（body 浅色 / [data-ds-dark-theme] 深色）。
      // 之前误用了不存在的 --dsw-alias-bg-page，兜底值 #16181d 又写死深色，
      // 于是浅色主题下「深底 + 深字」——看起来就是一块黑的。
      page: 'var(--dsw-alias-bg-base,#16181d)',
      ok: 'var(--dsw-alias-state-success-primary,#4ade80)',
      warn: 'var(--dsw-alias-state-warning-primary,#f0b429)',
      danger: 'var(--dsw-alias-state-error-primary,#ff7a7a)',
      mono: 'ui-monospace,SFMono-Regular,Menlo,Consolas,monospace',
    }

    /** Base button style; callers spread overrides on top. */
    const btnStyle = (accent) => ({
      display: 'inline-flex',
      alignItems: 'center',
      gap: 6,
      padding: '5px 11px',
      borderRadius: 8,
      border: '1px solid ' + (accent ? T.brand : T.borderStrong),
      // 选中态不再用实心块：品牌色描边 + 品牌色文字 + 品牌色淡淡底。
      // 原因：实心块必须自己保证「底/字」对比，而品牌色在深浅主题里可能是白色、
      // 也可能是近黑，任何写死的搭配都会在某个主题下变成白块或黑块。
      // 半透明淡底 + 同色文字天然跟随主题，不存在对比度翻车。
      background: accent ? 'color-mix(in srgb, ' + T.brand + ' 16%, transparent)' : 'transparent',
      color: accent ? T.brand : T.text,
      cursor: 'pointer',
      fontFamily: 'inherit',
      fontSize: 12,
      fontWeight: accent ? 600 : 400,
      // Buttons must never wrap or shrink: a narrow column used to break
      // 「收起」 onto two lines and knock the row out of alignment.
      whiteSpace: 'nowrap',
      flexShrink: 0,
    })

    /** Small pill used for source/flag badges. */
    const pillStyle = (color) => ({
      fontSize: 10.5,
      padding: '1px 7px',
      borderRadius: 999,
      background: T.bg2,
      color: color || T.textSec,
      whiteSpace: 'nowrap',
    })

    const fmt = (template, vars) => String(template).replace(/\{(\w+)\}/g, (_, k) => (vars && k in vars ? String(vars[k]) : `{${k}}`))
    const tr = (locale, key, vars) => {
      const dict = DICT[String(locale || '').toLowerCase().startsWith('zh') ? 'zh' : 'en']
      return fmt(dict[key] ?? key, vars)
    }

    async function call(path, init) {
      const response = await fetch(API + path, Object.assign({ headers: { 'content-type': 'application/json' } }, init))
      const data = await response.json().catch(() => ({}))
      if (!response.ok || data?.ok === false) throw new Error(data?.error || `HTTP ${response.status}`)
      return data
    }

    /* ---------------- session rows ---------------- */

    /** One session row: name/role on the left, id + comm controls on the right. */
    /** One session row: summary line plus a collapsible 通讯口 editor. */
    function SessionRow({ t, session, onEdit, onRemove, onCommChange, candidates, commEdges, fieldErrors, lineUsage, wakeStatus, wakeResult, onWakeNow }) {
      // 宿主里已消失的会话不再渲染：留着它只会让用户以为还能派单。
      // exists 缺失表示「未知」（服务不可用或首轮快照未建立），此时照常显示。
      if (session.exists === false) return null

      // 字段级错误：{ reportTo?: '原因', archive?: '原因' }
      const errors = fieldErrors || {}
      // 派活时自动唤醒：未显式关闭即视为开启（默认开）
      const wakeOn = session.keepAlive !== false
      // 达到每日上限时禁用「立即唤醒」
      const atLimit = Boolean(wakeStatus && wakeStatus.dayCount >= wakeStatus.dailyLimit)
      // reportTo 用本地草稿：键入不提交，失焦/回车才提交。
      // 否则逐字符触发校验，打字打到一半就弹「目标不存在」。
      const [reportToDraft, setReportToDraft] = React.useState(session.reportTo || '')
      const [open, setOpen] = React.useState(false)
      const lines = session.lines || { count: 1, enabled: true }
      const peers = Array.isArray(session.peers) ? session.peers : []
      const acceptFrom = Array.isArray(session.acceptFrom) ? session.acceptFrom : []
      const wildcard = peers.includes('*')
      // 「规则命中」＝该会话的通讯口处于启用态（已配置且在册）。
      // ---- 通讯状态（替代原三个徽标，单一语义）----
      // green : 通讯口开启且至少有 1 条可用边
      // amber : 通讯口开启但所有边都不可用（目标离线/缺失）
      // grey  : 通讯口关闭
      // none  : 未配置通讯口
      const hasLines = session.lines !== undefined && session.lines !== null
      const enabled = hasLines && lines.enabled !== false
      // P0-8: 「自己的边」= 自己作为发起方【或】接收方参与的边。
      // 之前只算 from，导致「别人能呼我」这种合法授权不被承认。
      const myEdges = (commEdges || []).filter((e) => e.from === session.id || e.to === session.id)
      const greenEdges = myEdges.filter((e) => e.state === 'green')
      /** @type {'green'|'amber'|'grey'|'none'} */
      const commState = !hasLines ? 'none' : !enabled ? 'grey' : greenEdges.length > 0 ? 'green' : 'amber'
      const commStateColor = commState === 'green' ? T.ok
        : commState === 'amber' ? T.warn
        : commState === 'grey' ? T.textDim
        : 'transparent'
      const commStateHint = commState === 'green' ? t('commStateGreen')
        : commState === 'amber' ? t('commStateAmber')
        : commState === 'grey' ? t('commStateGrey')
        : t('commStateNone')
      // 会话是否已在簿内（用于展开区标识）
      // P0-8: 「已授权」必须由真实边集合推导（至少一条 green 边），
      // 而不是「通讯口开着」这个恒真条件。
      const ruleHit = greenEdges.length > 0
      const others = candidates

      function toggleLine(key, value) {
        onCommChange(session.id, { lines: { ...lines, [key]: value } })
      }

      function togglePeer(targetId, checked) {
        const base = peers.filter((x) => x !== '*')
        const next = checked ? [...base, targetId] : base.filter((x) => x !== targetId)
        onCommChange(session.id, { peers: next })
      }

      function toggleAccept(targetId, checked) {
        const next = checked ? [...acceptFrom, targetId] : acceptFrom.filter((x) => x !== targetId)
        onCommChange(session.id, { acceptFrom: next })
      }

      const cellBase = { padding: '11px 14px', display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }

      const summary = h('div', {
        'data-role': 'session-summary',
        style: { display: 'grid', gridTemplateColumns: 'minmax(120px,1fr) minmax(180px,1.2fr) auto' },
      },
        // 默认态只有三样：状态色点(左) + 会话名 + 右侧按钮组。
        // 状态点放在名字左侧（用户指定的目标形态）；在线与否已体现在状态色里，
        // 不再单独放一个在线点，避免两个点互相打架。
        h('div', { style: cellBase },
          h('span', {
            title: commStateHint,
            'data-role': 'comm-state',
            'data-state': commState,
            'data-online': session.online ? 'true' : 'false',
            style: {
              width: 8,
              height: 8,
              borderRadius: '50%',
              flex: 'none',
              flexShrink: 0,
              background: commStateColor,
            },
          }),
          h('div', { style: { minWidth: 0, flex: '1 1 auto', display: 'flex', alignItems: 'center', gap: 6 } },
            // 头像：没配就不渲染（不占位、不留空框）。
            typeof session.avatarDataUri === 'string' && session.avatarDataUri !== ''
              ? h('img', {
                'data-role': 'session-avatar',
                src: session.avatarDataUri,
                alt: '',
                width: 20,
                height: 20,
                style: { width: 20, height: 20, borderRadius: '50%', flex: 'none', objectFit: 'cover' },
              })
              : null,
            h('span', {
              title: session.name,
              'data-role': 'session-name',
              style: {
                fontWeight: 550,
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                whiteSpace: 'nowrap',
                // 占满剩余空间，且绝不被压成 0 宽
                flex: '1 1 auto',
                minWidth: 0,
              },
            }, session.name))),

        h('div', { style: { ...cellBase, borderLeft: '1px solid ' + T.border } },
          h('span', { title: session.id, style: { fontFamily: T.mono, fontSize: 11, color: T.textSec, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', flex: 1, minWidth: 0 } }, session.id)),
        h('div', {
          style: {
            ...cellBase,
            borderLeft: '1px solid ' + T.border,
            gap: 4,
            flex: 'none',
            flexWrap: 'nowrap',
            whiteSpace: 'nowrap',
          },
        },
          (() => {
            const dayCount = Number(wakeStatus && wakeStatus.dayCount) || 0
            const limit = Number(wakeStatus && wakeStatus.dailyLimit) || 20
            const atLimit = dayCount >= limit
            const autoClosed = Boolean(wakeStatus && wakeStatus.disabled)
            const blocked = atLimit || autoClosed
            // 禁用必须带原因：没有 title 的灰按钮和坏按钮看不出区别。
            const why = autoClosed
              ? t('cockpitWakeClosed')
              : atLimit ? t('cockpitWakeLimit') + ' ' + dayCount + '/' + limit : ''
            return h('button', {
              type: 'button',
              'data-role': 'row-wake',
              'aria-disabled': blocked ? 'true' : 'false',
              disabled: blocked,
              title: why || t('cockpitWake'),
              onClick: (e) => {
                e.preventDefault()
                e.stopPropagation()
                if (blocked) return
                if (typeof onWakeNow === 'function') onWakeNow(session.id, session.id)
              },
              style: { ...btnStyle(false), padding: '3px 9px', fontSize: 11, opacity: blocked ? 0.55 : 1, cursor: blocked ? 'not-allowed' : 'pointer' },
            }, t('cockpitWake'))
          })(),
          h('button', { type: 'button', 'data-role': 'btn-edit', style: { ...btnStyle(false), padding: '3px 9px', fontSize: 11 }, onClick: () => onEdit(session) }, t('edit')),
          h('button', { type: 'button', 'data-role': 'btn-remove', style: { ...btnStyle(false), padding: '3px 9px', fontSize: 11, color: T.danger }, onClick: () => onRemove(session) }, t('remove')),
          h('button', { type: 'button', 'data-role': 'btn-comm', style: { ...btnStyle(false), padding: '3px 9px', fontSize: 11 }, onClick: () => setOpen(!open) }, open ? t('commCollapse') : t('commExpand'))))

      const labelStyle = { display: 'flex', flexDirection: 'column', gap: 5, fontSize: 11.5, color: T.textSec }
      /**
       * Chip styling. Active = brand ring; an unavailable option stays visible
       * but dimmed, and its title says WHY instead of leaving a mystery dot.
       */
      const chipStyle = (/** @type {boolean} */ activeChip, /** @type {string|null} */ hint, /** @type {boolean} */ disabled) => ({
        position: 'relative',
        display: 'inline-flex',
        alignItems: 'center',
        gap: 5,
        fontSize: 11.5,
        padding: '3px 9px',
        borderRadius: 999,
        border: '1px solid ' + (activeChip ? T.brand : disabled ? T.border : T.border),
        color: activeChip ? T.text : disabled ? T.textDim : T.textSec,
        opacity: disabled ? 0.55 : 1,
        cursor: disabled ? 'not-allowed' : 'pointer',
        ...(hint ? { borderStyle: disabled ? 'dashed' : 'solid' } : {}),
      })

      const peerChips = others.map((other) => {
        const on = peers.includes(other.id)
        const hint = other.hint || null
        return h('label', {
          key: other.id,
          title: hint ? hint : t('commPeers'),
          'data-chip': 'peer',
          'data-id': other.id,
          style: chipStyle(on, hint, false),
        },
          h(CheckMark, { checked: on, label: other.label || other.name, onChange: (v) => togglePeer(other.id, v) }),
          other.label || other.name,
          hint ? h('span', { style: { fontSize: 10, color: T.warn } }, 'ⓘ') : null)
      })

      const acceptChips = others.map((other) => {
        const on = acceptFrom.includes(other.id)
        const hint = other.hint || null
        return h('label', {
          key: other.id,
          title: hint ? hint : t('commAcceptFrom'),
          'data-chip': 'accept',
          'data-id': other.id,
          style: chipStyle(on, hint, false),
        },
          h(CheckMark, { checked: on, label: other.label || other.name, onChange: (v) => toggleAccept(other.id, v) }),
          other.label || other.name,
          hint ? h('span', { style: { fontSize: 10, color: T.warn } }, 'ⓘ') : null)
      })

      const wildcardBox = h('div', {
        style: {
          gridColumn: '1 / -1',
          padding: '9px 12px',
          borderRadius: 9,
          border: '1px solid ' + (wildcard ? T.warn : T.border),
          background: wildcard ? 'rgba(240,180,41,.1)' : 'transparent',
        },
      },
        h('label', {
          'data-role': 'wildcard',
          style: { display: 'flex', alignItems: 'center', gap: 8, fontSize: 12, color: wildcard ? T.warn : T.textSec, fontWeight: wildcard ? 600 : 400, cursor: 'pointer' },
        },
          h(CheckMark, {
            checked: wildcard,
            label: t('commWildcardToggle'),
            onChange: (v) => onCommChange(session.id, { peers: v ? ['*'] : [] }),
          }),
          h('span', null, t('commWildcardToggle'))),
        h('div', { style: { fontSize: 11, color: T.warn, marginTop: 4 } }, t('commWildcardWarning')))

      // 从摘要行折叠下来的三项状态：在册 / 在线 / 已授权
      const foldedBadges = h('div', {
        'data-role': 'folded-badges',
        style: {
          gridColumn: '1 / -1',
          display: 'flex',
          flexWrap: 'wrap',
          alignItems: 'center',
          gap: 6,
          paddingBottom: 8,
          marginBottom: 4,
          borderBottom: '1px solid ' + T.border,
        },
      },
        h('span', { style: { fontSize: 10.5, color: T.textDim } }, t('badgeSectionLabel')),
        h('span', { title: t('badgeRegisteredHint'), style: pillStyle(T.textSec) }, t('badgeRegistered')),
        h('span', { title: t('badgeOnlineHint'), style: pillStyle(session.online ? T.ok : T.textDim) }, t('badgeOnline')),
        h('span', { title: t('badgeRuleHitHint'), style: pillStyle(ruleHit ? T.brand : T.warn) }, t('badgeRuleHit')))

      const editor = h('div', {
        'data-role': 'comm-editor',
        style: {
          padding: '12px 14px',
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit,minmax(200px,1fr))',
          gap: 12,
          background: T.bg1,
          borderTop: '1px solid ' + T.border,
        },
      },
        foldedBadges,
        // widget 1: lines.enabled
        h('label', {
          title: t('commEnabledHint'),
          'data-role': 'lines-enabled',
          style: { display: 'flex', alignItems: 'center', gap: 8, fontSize: 12, color: T.textSec, cursor: 'pointer' },
        },
          h(CheckMark, {
            checked: lines.enabled !== false,
            label: t('commEnabled'),
            onChange: (v) => toggleLine('enabled', v),
          }),
          h('span', { style: { borderBottom: '1px dotted ' + T.textDim } }, t('commEnabled'))),
        // widget 2: lines.count
        h('label', { style: labelStyle },
          h('span', null, t('commLineCount')),
          h('select', {
            value: String(lines.count || 1),
            onChange: (e) => toggleLine('count', Number(e.target.value)),
            style: { padding: '4px 8px', borderRadius: 7, border: '1px solid ' + T.border, background: T.bg2, color: T.text, fontSize: 12 },
          }, Array.from({ length: 10 }, (_, i) => i + 1).map((n) => h('option', { key: n, value: String(n) }, String(n)))),
          lineUsage
            ? h('div', { 'data-role': 'line-usage', style: { fontSize: 10.5, color: T.textDim, marginTop: 2 } },
              lineUsage.total + ' ' + t('commLineUsage') + '，' + lineUsage.busy + ' ' + t('commLineBusy'))
            : null,
          lineUsage && lineUsage.saturatedLast5m > 0
            ? h('div', { 'data-role': 'line-saturated', style: { fontSize: 10.5, color: T.warn, marginTop: 2 } },
              String(lineUsage.saturatedLast5m) + ' ' + t('commLineSaturated').replace('N', String(lineUsage.saturatedLast5m)))
            : null,
          h('div', { 'data-role': 'line-usage-hint', style: { fontSize: 10, color: T.textDim, marginTop: 2, lineHeight: 1.4 } }, t('commLineHint'))),
        // widget 3: peers
        h('div', { style: { gridColumn: '1 / -1' } },
          h('div', { style: { fontSize: 11.5, color: T.textDim, marginBottom: 4 } }, t('commPeers')),
          h('div', { style: { display: 'flex', flexWrap: 'wrap', gap: 6 } }, peerChips.length > 0 ? peerChips : h('span', { style: { fontSize: 11.5, color: T.textDim } }, t('commNoPeers')))),
        // widget 4: acceptFrom
        h('div', { style: { gridColumn: '1 / -1' } },
          h('div', { style: { fontSize: 11.5, color: T.textDim, marginBottom: 4 } }, t('commAcceptFrom')),
          h('div', { style: { display: 'flex', flexWrap: 'wrap', gap: 6 } }, acceptChips.length > 0 ? acceptChips : h('span', { style: { fontSize: 11.5, color: T.textDim } }, t('commNoPeers')))),
        // widget 5: 派活时自动唤醒（默认开）+ 立即唤醒 + 状态
        h('div', { style: { gridColumn: '1 / -1', display: 'flex', flexDirection: 'column', gap: 6 } },
          h('label', {
            title: t('commKeepAliveHint'),
            'data-role': 'keepalive',
            style: { display: 'flex', alignItems: 'center', gap: 8, fontSize: 12, color: wakeOn ? T.brand : T.textSec, cursor: 'pointer', fontWeight: wakeOn ? 600 : 400 },
          },
            h(CheckMark, {
              checked: wakeOn,
              label: t('commKeepAlive'),
              onChange: (v) => onCommChange(session.id, { keepAlive: v }),
            }),
            h('span', { style: { borderBottom: '1px dotted ' + T.textDim } }, t('commKeepAlive'))),
          h('div', { 'data-role': 'keepalive-hint', style: { fontSize: 10.5, color: T.textDim, lineHeight: 1.5 } }, t('commKeepAliveHint')),

          // 状态行：今日次数 / 上限 / 是否被自动关闭
          wakeStatus
            ? h('div', { 'data-role': 'wake-status', style: { display: 'flex', alignItems: 'center', gap: 10, fontSize: 10.5, color: T.textDim, flexWrap: 'wrap' } },
              h('span', null, t('commWakeToday') + ' ' + String(wakeStatus.dayCount) + ' / ' + String(wakeStatus.dailyLimit) + ' ' + t('commWakeTimes')),
              wakeStatus.disabled
                ? h('span', { style: { color: T.danger } }, t('commWakeDisabled'))
                : null)
            : null,

          // 按钮行：立即唤醒 / 恢复正常 / 结果
          h('div', { style: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' } },
            h('button', {
              type: 'button',
              'data-role': 'wake-now',
              disabled: atLimit === true,
              onClick: (e) => {
                e.preventDefault()
                e.stopPropagation()
                if (atLimit === true) return
                onWakeNow(session.id, session.id)
              },
              style: { padding: '4px 10px', borderRadius: 7, border: '1px solid ' + T.border, background: T.bg2, color: atLimit ? T.textDim : T.text, fontSize: 11.5, cursor: atLimit ? 'not-allowed' : 'pointer', opacity: atLimit ? 0.55 : 1 },
            }, t('commWakeNow')),
            wakeStatus && wakeStatus.disabled
              ? h('button', {
                type: 'button',
                'data-role': 'wake-restore',
                onClick: (e) => {
                  e.preventDefault()
                  e.stopPropagation()
                  onCommChange(session.id, { keepAlive: true })
                },
                style: { padding: '4px 10px', borderRadius: 7, border: '1px solid ' + T.brand, background: 'transparent', color: T.brand, fontSize: 11.5, cursor: 'pointer' },
              }, t('commWakeRestore'))
              : null,
            wakeResult
              ? h('span', {
                'data-role': 'wake-result',
                style: { fontSize: 10.5, color: wakeResult.ok ? T.brand : T.danger },
              }, wakeResult.text)
              : null),
          atLimit === true
            ? h('div', { 'data-role': 'wake-limit-reason', style: { fontSize: 10.5, color: T.warn } }, t('commWakeLimit'))
            : null),

        // widget 6: 落盘归档开关
        h('div', { style: { gridColumn: '1 / -1' } },
          h('label', {
            title: t('commArchiveHint'),
            'data-role': 'archive',
            style: { display: 'flex', alignItems: 'center', gap: 8, fontSize: 12, color: session.archive ? T.brand : T.textSec, cursor: 'pointer', fontWeight: session.archive ? 600 : 400 },
          },
            h(CheckMark, {
              checked: session.archive === true,
              label: t('commArchive'),
              onChange: (v) => onCommChange(session.id, { archive: v }),
            }),
            h('span', { style: { borderBottom: '1px dotted ' + T.textDim } }, t('commArchive')),
            h('span', { style: { fontSize: 10.5, color: T.textDim } }, t('commArchiveHint'))),
          errors.archive
            ? h('div', { 'data-role': 'archive-error', style: { fontSize: 10.5, color: T.danger, marginTop: 4 } }, errors.archive)
            : null),
        // widget 7: 汇报对象输入框
        h('div', { style: { gridColumn: '1 / -1', display: 'flex', flexDirection: 'column', gap: 5 } },
          h('label', { style: { fontSize: 11.5, color: T.textSec } }, t('commReportTo')),
          h('input', {
            type: 'text',
            'data-role': 'report-to',
            value: reportToDraft,
            placeholder: 'session-xxxxxxxx 或 im:feishu_xxx:dm:xxx',
            // 键入只更新草稿，不触发保存（避免边打字边报错）
            onChange: (e) => setReportToDraft(e.target.value),
            onBlur: (e) => {
              const next = e.target.value
              if (next === (session.reportTo || '')) return
              onCommChange(session.id, { reportTo: next })
            },
            onKeyDown: (e) => {
              if (e.key !== 'Enter') return
              e.preventDefault()
              const next = e.target.value
              if (next === (session.reportTo || '')) return
              onCommChange(session.id, { reportTo: next })
            },
            style: { padding: '7px 10px', borderRadius: 8, border: '1px solid ' + (errors.reportTo ? T.danger : T.border), background: T.bg2, color: T.text, fontSize: 12, fontFamily: T.mono },
          }),
          errors.reportTo
            ? h('div', { 'data-role': 'report-to-error', style: { fontSize: 10.5, color: T.danger, lineHeight: 1.5 } }, errors.reportTo)
            : null,
          h('div', { 'data-role': 'report-to-hint', style: { fontSize: 10.5, color: T.textDim, lineHeight: 1.5 } }, t('commReportToHint')),
          // 直发开关：只有开了才绕过网关直接调飞书发送接口。
          h('label', { title: t('commDirectSendHint'), 'data-role': 'direct-send', style: { display: 'flex', alignItems: 'center', gap: 8, fontSize: 11, color: session.directSend ? T.brand : T.textSec, cursor: 'pointer', marginTop: 4 } },
            h(CheckMark, {
              checked: session.directSend === true,
              label: t('commDirectSend'),
              onChange: (v) => onCommChange(session.id, { directSend: v }),
            }),
            h('span', { style: { borderBottom: '1px dotted ' + T.textDim } }, t('commDirectSend')),
            h('span', { style: { fontSize: 10, color: T.textDim } }, t('commDirectSendHint')))),

        // widget 8: wildcard (supervisors only)
        session.isSupervisor === true ? wildcardBox : null)

      return h('div', { style: { borderBottom: '1px solid ' + T.border, display: 'flex', flexDirection: 'column' } },
        summary,
        open ? editor : null)
    }


    /* ---------------- workspace / session table ---------------- */

    function WorkspaceTable({ t, data, activeId, setActiveId, reload, setError, onCommChange, commEdges, fieldErrorsBySession, lineUsageBySession, wakeStatusBySession, wakeResultBySession, onWakeNow }) {
      const [mode, setMode] = React.useState(null) // 'session' | 'workspace' | 'edit' | null
      const [form, setForm] = React.useState({ id: '', name: '', role: '' })
      const [busy, setBusy] = React.useState(false)
      const [editingId, setEditingId] = React.useState(null)
      const [renaming, setRenaming] = React.useState(false)
      const [renameValue, setRenameValue] = React.useState('')
      const active = data.workspaces.find((w) => w.id === activeId) || null

      // Labels are computed by the host (single source of truth), so the client
      // only filters out self and renders `label` verbatim.
      const candidatesFor = (selfId) => {
        const self = (data.workspaces || [])
          .flatMap((w) => w.sessions || [])
          .find((x) => x.id === selfId)
        const selfWorkspaceId = self ? self.workspaceId : null
        const out = []
        for (const ws of data.workspaces || []) {
          for (const s of ws.sessions || []) {
            if (!s || s.id === selfId) continue
            // The host already decided label/dedupe; only the advisory hint is
            // derived here so a dimmed option can explain itself.
            let hint = null
            if (s.lines && s.lines.enabled === false) hint = t('reasonNoComm')
            else if (selfWorkspaceId && s.workspaceId && s.workspaceId !== selfWorkspaceId) hint = t('reasonCrossWorkspace')
            else if (s.online === false) hint = t('reasonNotOnline')
            out.push({ id: s.id, label: s.label || s.name || s.id, hint })
          }
        }
        return out
      }

      const reset = () => { setMode(null); setEditingId(null); setForm({ id: '', name: '', role: '' }) }

      function openNewSession() {
        setMode('session')
        setEditingId(null)
        setForm({ id: '', name: '', role: '' })
      }
      function openNewWorkspace() {
        setMode('workspace')
        setEditingId(null)
        setForm({ id: '', name: '', role: '' })
      }
      function openEdit(session) {
        setMode('edit')
        setEditingId(session.id)
        setForm({ id: session.id, name: session.name, role: session.role || '' })
      }

      async function submit() {
        setBusy(true); setError('')
        try {
          if (mode === 'workspace') {
            if (!form.name.trim()) return
            await call('/workspaces', { method: 'POST', body: JSON.stringify({ name: form.name.trim() }) })
            await reload()
          } else {
            const id = form.id.trim()
            if (!/^session-[A-Za-z0-9-]{6,}$/.test(id)) { setError(t('invalidId')); return }
            const exists = active.sessions.some((s) => s.id === id && s.id !== editingId)
            if (exists) { setError(t('duplicate')); return }
            if (mode === 'edit') {
              await call(`/sessions/${encodeURIComponent(editingId)}`, {
                method: 'PUT',
                body: JSON.stringify({ workspaceId: active.id, id, name: form.name, role: form.role }),
              })
            } else {
              await call('/sessions', {
                method: 'POST',
                body: JSON.stringify({ workspaceId: active.id, id, name: form.name, role: form.role }),
              })
            }
            await reload()
          }
          reset()
        } catch (err) {
          setError(String(err.message || err))
        } finally {
          setBusy(false)
        }
      }

      async function removeSession(session) {
        if (!window.confirm(fmt(t('confirmDeleteSession'), { name: session.name }))) return
        try {
          await call(`/sessions/${encodeURIComponent(session.id)}?workspaceId=${encodeURIComponent(active.id)}`, { method: 'DELETE' })
          await reload()
        } catch (err) { setError(String(err.message || err)) }
      }

      async function deleteWorkspace() {
        if (!active) return
        if (!window.confirm(fmt(t('confirmDeleteWorkspace'), { name: active.name }))) return
        try {
          await call(`/workspaces/${encodeURIComponent(active.id)}`, { method: 'DELETE' })
          await reload()
        } catch (err) { setError(String(err.message || err)) }
      }

      function startRename() {
        if (!active) return
        setRenaming(true)
        setRenameValue(active.name)
      }

      async function commitRename() {
        const name = renameValue.trim()
        setRenaming(false)
        if (!active || !name || name === active.name) return
        try {
          await call(`/workspaces/${encodeURIComponent(active.id)}`, { method: 'PUT', body: JSON.stringify({ name }) })
          await reload()
        } catch (err) { setError(String(err.message || err)) }
      }

      const sessions = active ? active.sessions : []

      return h('div', {
        style: { border: '1.5px solid ' + T.borderStrong, borderRadius: 14, overflow: 'hidden', background: T.bg1 },
      },
        // header
        h('div', {
          style: {
            display: 'flex',
            alignItems: 'center',
            gap: 10,
            padding: '12px 14px',
            background: T.bg2,
            borderBottom: '1.5px solid ' + T.borderStrong,
          },
        },
          h('span', { style: { fontSize: 11.5, fontWeight: 700, letterSpacing: '.06em', color: T.textDim, whiteSpace: 'nowrap' } }, t('workspaceHeader')),
          h('div', { style: { flex: 1, minWidth: 0, display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' } },
            renaming && active
              ? h('input', {
                autoFocus: true,
                value: renameValue,
                placeholder: t('workspaceName'),
                onChange: (e) => setRenameValue(e.target.value),
                onBlur: commitRename,
                onKeyDown: (e) => {
                  if (e.key === 'Enter') { e.preventDefault(); commitRename() }
                  if (e.key === 'Escape') { e.preventDefault(); setRenaming(false) }
                },
                style: { maxWidth: 240, padding: '6px 9px', borderRadius: 8, border: '1px solid ' + T.brand, background: T.bg1, color: T.text, fontSize: 12 },
              })
              : data.workspaces.length === 0
                ? h('span', { style: { fontSize: 12, color: T.textDim } }, t('emptyWorkspaces'))
                : data.workspaces.map((workspace) => h('button', {
                  key: workspace.id,
                  type: 'button',
                  onClick: () => setActiveId(workspace.id),
                  onDoubleClick: () => { setActiveId(workspace.id); setRenaming(true); setRenameValue(workspace.name) },
                  title: `${t('switchWorkspace')}: ${workspace.name}`,
                  style: {
                    ...btnStyle(workspace.id === activeId),
                    padding: '5px 11px',
                    borderRadius: 999,
                    maxWidth: 220,
                  },
                },
                  h('span', { style: { overflow: 'hidden', textOverflow: 'ellipsis' } }, workspace.name),
                  ))),
          active
            ? h('div', { style: { display: 'flex', gap: 6, flex: 'none' } },
              h('button', { type: 'button', style: btnStyle(false), onClick: startRename }, t('renameWorkspace')),
              h('button', { type: 'button', style: { ...btnStyle(false), color: T.danger }, onClick: deleteWorkspace }, t('deleteWorkspace')))
            : null),

        // rows
        h('div', null,
          sessions.length === 0
            ? h('div', { style: { padding: '26px 16px', textAlign: 'center', fontSize: 12, color: T.textDim } }, t('emptySessions'))
            : sessions.filter((x) => x.exists !== false).length === 0
              ? h('div', { 'data-role': 'workspace-empty', style: { padding: '12px 14px', fontSize: 11.5, color: T.textDim } }, t('consoleWorkspaceEmpty'))
              : sessions.map((session) => h(SessionRow, {
              key: session.id,
              t,
              session,
              candidates: candidatesFor(session.id),
              commEdges,
              fieldErrors: fieldErrorsBySession ? fieldErrorsBySession[session.id] : undefined,
              lineUsage: lineUsageBySession ? lineUsageBySession[session.id] : undefined,
              wakeStatus: wakeStatusBySession ? wakeStatusBySession[session.id] : undefined,
              wakeResult: wakeResultBySession ? wakeResultBySession[session.id] : undefined,
              onWakeNow,
              onEdit: openEdit,
              onRemove: removeSession,
              onCommChange,
            }))),

        // inline editor
        mode
          ? h('div', {
            style: {
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit,minmax(160px,1fr))',
              gap: 10,
              padding: 14,
              background: T.bg2,
              borderTop: '1px solid ' + T.border,
            },
          },
            mode === 'workspace'
              ? h('label', { style: { gridColumn: '1 / -1', display: 'flex', flexDirection: 'column', gap: 5, fontSize: 11.5, color: T.textSec } }, t('workspaceName'),
                h('input', {
                  autoFocus: true,
                  value: form.name,
                  placeholder: t('workspaceName'),
                  onChange: (e) => setForm({ ...form, name: e.target.value }),
                  onKeyDown: (e) => { if (e.key === 'Enter') submit(); if (e.key === 'Escape') reset() },
                  style: { padding: '8px 10px', borderRadius: 9, border: '1px solid ' + T.border, background: T.bg1, color: T.text, fontSize: 12 },
                }))
              : h(React.Fragment, null,
                h('label', { style: { display: 'flex', flexDirection: 'column', gap: 5, fontSize: 11.5, color: T.textSec } }, t('colId'),
                  h('input', {
                    autoFocus: true,
                    value: form.id,
                    placeholder: t('placeholderId'),
                    onChange: (e) => setForm({ ...form, id: e.target.value }),
                    onKeyDown: (e) => { if (e.key === 'Enter') submit(); if (e.key === 'Escape') reset() },
                    style: { padding: '8px 10px', borderRadius: 9, border: '1px solid ' + T.border, background: T.bg1, color: T.text, fontSize: 12 },
                  })),
                h('label', { style: { display: 'flex', flexDirection: 'column', gap: 5, fontSize: 11.5, color: T.textSec } }, t('colSession'),
                  h('input', {
                    value: form.name,
                    placeholder: t('placeholderName'),
                    onChange: (e) => setForm({ ...form, name: e.target.value }),
                    onKeyDown: (e) => { if (e.key === 'Enter') submit(); if (e.key === 'Escape') reset() },
                    style: { padding: '8px 10px', borderRadius: 9, border: '1px solid ' + T.border, background: T.bg1, color: T.text, fontSize: 12 },
                  })),
                h('label', { style: { display: 'flex', flexDirection: 'column', gap: 5, fontSize: 11.5, color: T.textSec } }, t('colRole'),
                  h('input', {
                    value: form.role,
                    placeholder: t('placeholderRole'),
                    onChange: (e) => setForm({ ...form, role: e.target.value }),
                    onKeyDown: (e) => { if (e.key === 'Enter') submit(); if (e.key === 'Escape') reset() },
                    style: { padding: '8px 10px', borderRadius: 9, border: '1px solid ' + T.border, background: T.bg1, color: T.text, fontSize: 12 },
                  }))),
            h('div', { style: { gridColumn: '1 / -1', display: 'flex', gap: 8 } },
              h('button', { type: 'button', style: btnStyle(true), disabled: busy, onClick: submit },
                mode === 'edit' ? t('save') : t('addSession')),
              h('button', { type: 'button', style: btnStyle(false), onClick: reset }, t('cancel'))))
          : null,

        // footer: two plus buttons
        h('div', {
          style: {
            display: 'grid',
            gridTemplateColumns: 'minmax(150px,1fr) minmax(220px,1.5fr) auto',
            background: T.bg2,
            borderTop: '1.5px solid ' + T.borderStrong,
          },
        },
          h('button', {
            type: 'button',
            disabled: !active,
            onClick: openNewSession,
            style: { display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 8, padding: '13px 14px', border: 'none', background: 'transparent', color: T.textSec, cursor: active ? 'pointer' : 'not-allowed', fontFamily: 'inherit', fontSize: 13 },
          }, h('span', { style: { fontSize: 17, lineHeight: 1, fontWeight: 600 } }, '＋'), h('span', null, t('addSession'))),
          h('button', {
            type: 'button',
            onClick: openNewWorkspace,
            style: { display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 8, padding: '13px 14px', border: 'none', borderLeft: '1px solid ' + T.border, background: 'transparent', color: T.textSec, cursor: 'pointer', fontFamily: 'inherit', fontSize: 13 },
          }, h('span', { style: { fontSize: 17, lineHeight: 1, fontWeight: 700 } }, '＋'), h('span', null, t('addWorkspace')))))
    }

    /* ---------------- explicit dispatch (settings) ---------------- */

    const BOARD_STATUS = new Map([
      ['draft', 'boardStatusDraft'], ['approved', 'boardStatusApproved'], ['revoked', 'boardStatusRevoked'],
      ['rejected', 'boardStatusRejected'], ['sending', 'boardStatusSending'], ['done', 'boardStatusDone'],
      ['failed', 'boardStatusFailed'], ['uncertain', 'boardStatusUncertain'],
    ])
    const boardControlRow = { display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'end' }
    const boardListStyle = { margin: '5px 0 0', paddingInlineStart: 20, overflowWrap: 'anywhere' }
    const boardTextStyle = { whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', margin: '4px 0' }

    class InvalidBoardResponse extends Error {}

    function isBoardSnapshot({ state, roster, legacyEdges }) {
      const hasDirection = (entry) => typeof entry?.from === 'string' && typeof entry.to === 'string'
      if (!state || (state.global !== null && typeof state.global !== 'string')) return false
      const validLedger = Array.isArray(state.workspaceLeads) && state.workspaceLeads.every((entry) =>
        typeof entry?.workspaceId === 'string' && typeof entry.sessionId === 'string')
        && Array.isArray(state.edges) && state.edges.every((edge) => hasDirection(edge) && typeof edge.id === 'string')
        && Array.isArray(state.orders) && state.orders.every((order) => hasDirection(order)
          && typeof order.id === 'string' && typeof order.text === 'string' && typeof order.status === 'string')
        && Array.isArray(legacyEdges) && legacyEdges.every(hasDirection)
      if (!validLedger) return false
      // The host can still serve its own ledger when the native directory is down.
      if (roster?.available === false) return true
      return Array.isArray(roster?.groups) && roster.groups.every((group) =>
        typeof group?.id === 'string' && typeof group.title === 'string')
        && Array.isArray(roster?.rows) && roster.rows.every((row) => typeof row?.id === 'string'
          && (row.workspaceId === null || typeof row.workspaceId === 'string') && typeof row.archived === 'boolean')
    }

    function ApprovedDispatchSection({ t, api, reloadKey }) {
      const [view, setView] = React.useState({ data: null, loading: true, error: null })
      const [writeError, setWriteError] = React.useState(null)
      const [busy, setBusy] = React.useState(false)
      const [scope, setScope] = React.useState('global')
      const [leadId, setLeadId] = React.useState('')
      const [fromId, setFromId] = React.useState('')
      const [toId, setToId] = React.useState('')
      const lifetime = React.useRef({ active: false, version: 0, data: null, writing: false })
      const boardCall = (path, init) => (api ? api.call(path, init) : call(path, init))
      const errorText = (err) => (err instanceof InvalidBoardResponse ? t('boardInvalidResponse') : String(err?.message || err))

      // Keep the last readable snapshot on error, but never use it for writes.
      // A slow earlier fetch must not overwrite a newer directory or work order.
      async function refresh() {
        const request = lifetime.current
        if (!request.active) return
        const version = ++request.version
        request.data = null
        setView((prev) => ({ ...prev, loading: true, error: null }))
        try {
          const data = await boardCall('/board')
          if (data?.ok !== true || (data.enabled !== false && (data.enabled !== true || !isBoardSnapshot(data)))) {
            throw new InvalidBoardResponse()
          }
          if (request.active && version === request.version) {
            request.data = data
            setView({ loading: false, data, error: null })
          }
        } catch (err) {
          if (request.active && version === request.version) setView((prev) => ({ ...prev, loading: false, error: err }))
        }
      }

      React.useEffect(() => {
        const request = lifetime.current
        request.active = true
        return () => { request.active = false; request.version += 1 }
      }, [])
      // Use the existing settings console's SSE/auto-refresh clock. No extra
      // socket, identity header, or copy of the host session directory.
      React.useEffect(() => { void refresh() }, [api, reloadKey])

      const boardReady = view.data?.enabled === true && !view.loading && !view.error && !busy
      const directoryReady = boardReady && view.data.roster.available !== false
      async function mutate(path, body) {
        const request = lifetime.current
        if (!boardReady || !request.active || request.data?.enabled !== true || request.writing) return
        if (path !== '/board/revoke' && request.data.roster.available === false) return
        request.writing = true
        setBusy(true)
        setWriteError(null)
        try {
          const ack = await boardCall(path, { method: 'POST', body: JSON.stringify(body) })
          if (ack?.ok !== true) throw new InvalidBoardResponse()
          await refresh()
        } catch (err) {
          if (request.active) setWriteError(err)
        } finally {
          request.writing = false
          if (request.active) setBusy(false)
        }
      }

      const heading = (label) => h('h4', { style: { margin: '0 0 5px', fontSize: 13 } }, t(label))
      const hint = (label) => h('div', { style: { color: T.textSec } }, t(label))
      const alert = (label, err) => h('div', { role: 'alert', style: { color: T.danger, overflowWrap: 'anywhere' } },
        t(label) + ': ' + errorText(err))
      const button = (label, disabled, onClick, extra = {}) => h('button', {
        type: 'button', disabled, onClick,
        style: { ...btnStyle(false), opacity: disabled ? 0.55 : 1, cursor: disabled ? 'not-allowed' : 'pointer' }, ...extra,
      }, t(label))

      function renderSnapshot({ state, roster, legacyEdges }) {
        const rows = roster.available === false ? [] : roster.rows
        const groups = roster.available === false ? [] : roster.groups
        const byId = new Map(rows.map((row) => [row.id, row]))
        const byWorkspace = new Map(groups.map((group) => [group.id, group.title]))
        const workspaceLabel = (id) => (id === null ? t('boardNoWorkspace') : byWorkspace.get(id) || id)
        const sessionLabel = (id) => {
          const row = byId.get(id)
          if (!row) return id
          const title = row.title && row.title !== row.id ? `${row.title} (${row.id})` : row.id
          return `${workspaceLabel(row.workspaceId)} · ${title}` + (row.archived ? ` · ${t('boardArchived')}` : '')
        }
        const eligible = rows.filter((row) => row.archived === false)
        const leadRows = scope === 'workspace' ? eligible.filter((row) => row.workspaceId !== null) : eligible
        const validLead = leadRows.some((row) => row.id === leadId)
        const validFrom = eligible.some((row) => row.id === fromId)
        const targets = eligible.filter((row) => row.id !== fromId)
        const validTo = targets.some((row) => row.id === toId)
        const existingGrant = state.edges.some((edge) => edge.from === fromId && edge.to === toId)
        const direction = (from, to) => `${sessionLabel(from)} → ${sessionLabel(to)}`
        const selector = (label, value, onChange, options) => h('label', {
          style: { display: 'flex', flexDirection: 'column', gap: 4, minWidth: 0, maxWidth: '100%', color: T.textSec },
        }, t(label), h('select', {
          value, disabled: !directoryReady, onChange: (event) => onChange(event.target.value),
          style: { padding: '4px 8px', borderRadius: 7, border: '1px solid ' + T.border, background: T.bg2, color: T.text, maxWidth: '100%' },
        }, options))
        const sessionOptions = (rows) => [h('option', { key: '', value: '' }, t('boardPick')), ...rows.map((row) =>
          h('option', { key: row.id, value: row.id }, sessionLabel(row.id)))]

        return h(React.Fragment, null,
          h('div', null,
            heading('boardLeads'),
            h('ul', { style: boardListStyle },
              h('li', null, t('boardGlobal') + '：' + (state.global ? sessionLabel(state.global) : t('boardUnassigned'))),
              state.workspaceLeads.map((entry) => h('li', { key: entry.workspaceId },
                `${t('boardWorkspace')} · ${workspaceLabel(entry.workspaceId)}：${sessionLabel(entry.sessionId)}`))),
            h('div', { style: { ...boardControlRow, marginTop: 6 } },
              selector('boardLeads', scope, (value) => { setScope(value); setLeadId('') }, [
                h('option', { key: 'global', value: 'global' }, t('boardGlobal')),
                h('option', { key: 'workspace', value: 'workspace' }, t('boardWorkspace')),
              ]),
              selector('colSession', validLead ? leadId : '', setLeadId, sessionOptions(leadRows)),
              button('boardAssign', !directoryReady || !validLead, () => {
                if (validLead) return mutate('/board/assign', { scope, sessionId: leadId })
              }))),
          h('div', null,
            heading('boardGrants'),
            h('div', { style: boardControlRow },
              selector('boardFrom', validFrom ? fromId : '', setFromId, sessionOptions(eligible)),
              selector('boardTo', validTo ? toId : '', setToId, sessionOptions(targets)),
              button('boardGrant', !directoryReady || !validFrom || !validTo || existingGrant, () => {
                if (validFrom && validTo && !existingGrant) return mutate('/board/grant', { from: fromId, to: toId })
              })),
            state.edges.length === 0 ? hint('boardNoGrants') : h('ul', { style: boardListStyle },
              state.edges.map((edge) => h('li', { key: edge.id, style: { marginTop: 4 } },
                direction(edge.from, edge.to), ' ', button('boardRevoke', !boardReady,
                  () => mutate('/board/revoke', { edgeId: edge.id }), { 'aria-label': `${t('boardRevoke')}: ${direction(edge.from, edge.to)}` }))))),
          h('details', null,
            h('summary', { style: { cursor: 'pointer', fontWeight: 600 } }, t('boardLegacy')),
            legacyEdges.length === 0 ? hint('boardNoLegacy') : h('ul', { style: boardListStyle },
              legacyEdges.map((edge, index) => h('li', { key: index }, direction(edge.from, edge.to))))),
          h('div', null,
            heading('boardOrders'),
            state.orders.length === 0 ? hint('boardNoOrders') : h('ul', { style: boardListStyle },
              state.orders.slice().reverse().map((order) => h('li', { key: order.id, style: { padding: '6px 0' } },
                h('div', { style: { display: 'flex', alignItems: 'baseline', gap: 6, flexWrap: 'wrap' } },
                  h('strong', null, direction(order.from, order.to)),
                  h('span', { style: pillStyle(), 'data-status': order.status },
                    BOARD_STATUS.has(order.status) ? t(BOARD_STATUS.get(order.status)) : order.status)),
                h('code', { style: { color: T.textSec, fontFamily: T.mono, fontSize: 11, overflowWrap: 'anywhere' } }, t('boardOrderId', { id: order.id })),
                h('p', { style: boardTextStyle }, order.text),
                typeof order.result === 'string' ? h('p', { style: { ...boardTextStyle, color: T.textSec } }, t('boardResult'), ' ', order.result) : null)))))
      }

      return h('section', { 'data-role': 'approved-dispatch', 'aria-label': t('boardTitle'), style: {
        display: 'flex', flexDirection: 'column', gap: 10, padding: 14, border: '1px solid ' + T.border,
        borderRadius: 12, background: T.bg1, minWidth: 0,
      } },
        h('div', { style: boardControlRow },
          h('h3', { style: { flex: 1, margin: 0, fontSize: 15 } }, t('boardTitle')),
          button('boardRefresh', view.loading || busy, refresh)),
        hint('boardApproval'),
        view.loading ? h('div', { role: 'status', style: { color: T.textSec } }, t('boardLoading')) : null,
        view.error ? alert('boardLoadError', view.error) : null,
        writeError ? alert('boardWriteError', writeError) : null,
        view.data?.enabled === true ? h(React.Fragment, null,
          hint('boardStrict'),
          view.data.roster.available === false ? h('div', { role: 'status', style: { color: T.warn } }, t('boardDirectoryUnavailable')) : null,
          renderSnapshot(view.data)) : null,
        !view.loading && !view.error && view.data?.enabled === false ? hint('boardDisabled') : null)
    }

    /* ---------------- settings page ---------------- */

    function SettingsPage({ ctx: _ctx, embedded }) {
      // 界面语言固定中文：用户明确要求总管界面用中文，宿主语言不再覆盖。
      // 若要恢复跟随宿主语言，只需把这里改回读取 ctx.get('locale')。
      const [locale] = React.useState('zh')
      const [data, setData] = React.useState({ workspaces: [] })
      void _ctx
      const [activeId, setActiveId] = React.useState(null)
      const [error, setError] = React.useState('')
      const [commState, setCommState] = React.useState(null)
      const [syncBusy, setSyncBusy] = React.useState(false)
      const [build, setBuild] = React.useState(null)
      void setBuild
      // 字段级错误：{ [sessionId]: { reportTo?: string, archive?: string } }
      const [fieldErrors, setFieldErrors] = React.useState({})
      // 立即唤醒的逐会话结果：{ [sessionId]: { ok, text } }
      const [wakeResults, setWakeResults] = React.useState({})
      // 唤醒状态（今日次数/上限/是否停用）：{ [sessionId]: {...} }
      const [wakeStatus, setWakeStatus] = React.useState({})

      const t = (key, vars) => tr(locale, key, vars)

      // 固定中文：不再订阅宿主 locale，避免宿主为英文时把界面切回英文。

      const load = React.useCallback(async () => {
        try {
          const next = await call('/workspaces')
          setData(next)
          setActiveId((current) => (current && next.workspaces.some((w) => w.id === current)
            ? current
            : next.workspaces[0]?.id ?? null))
        } catch (err) {
          setError(String(err.message || err))
        }
      }, [])

      /** 立即唤醒：发一次心跳，结果就近显示；审计由服务端写。 */
      const wakeNow = React.useCallback(async (sessionId) => {
        setWakeResults((prev) => ({ ...prev, [sessionId]: { ok: true, text: '…' } }))
        try {
          const res = await call('/keepalive/wake', {
            method: 'POST',
            body: JSON.stringify({ sessionId }),
          })
          const okWake = res && res.ok === true
          setWakeResults((prev) => ({
            ...prev,
            [sessionId]: {
              ok: okWake,
              text: okWake
                ? '已唤醒'
                : '唤醒失败：' + String((res && res.error) || '未知原因'),
            },
          }))
          if (res && res.status) setWakeStatus((prev) => ({ ...prev, [sessionId]: res.status }))
        } catch (err) {
          setWakeResults((prev) => ({
            ...prev,
            [sessionId]: { ok: false, text: '唤醒失败：' + String(err.message || err) },
          }))
        }
      }, [])

      /** Detector view: runtime rules vs. what config would compile to. */
      const loadComm = React.useCallback(async () => {
        try {
          const next = await call('/comm/state', { method: 'GET' })
          setCommState(next)
        } catch (err) {
          setCommState({ ok: false, inSync: false, error: String(err.message || err) })
        }
      }, [])

      React.useEffect(() => {
        load()
        loadComm()
        // Which build is actually serving this page (stale bundle detector).
        call('/version', { method: 'GET' }).then(setBuild).catch(() => setBuild(null))
      }, [])

      /**
       * Persist one session's comm settings.
       *
       * POSTs to /sessions/:id which recompiles the rules inside the host
       * (mutate -> recompileComm), so the detector refreshes immediately —
       * no 15s wait, no manual sync.
       */
      const saveComm = React.useCallback(async (sessionId, patch) => {
        const owner = data.workspaces.find((w) => (w.sessions || []).some((s) => s.id === sessionId))
        if (!owner) return
        try {
          await call('/sessions/' + encodeURIComponent(sessionId) + '/comm', {
            method: 'PUT',
            body: JSON.stringify({ workspaceId: owner.id, ...patch }),
          })
          // 保存成功：清掉该行的字段错误
          setFieldErrors((prev) => {
            if (!prev[sessionId]) return prev
            const next = { ...prev }
            delete next[sessionId]
            return next
          })
          await load()
          await loadComm()
        } catch (err) {
          const message = String(err.message || err)
          // 汇报对象相关的错误就近显示在该行控件旁，顶部通用错误保留作为兜底。
          if (patch && 'reportTo' in patch) {
            setFieldErrors((prev) => ({ ...prev, [sessionId]: { ...(prev[sessionId] || {}), reportTo: message } }))
          } else if (patch && 'archive' in patch) {
            setFieldErrors((prev) => ({ ...prev, [sessionId]: { ...(prev[sessionId] || {}), archive: message } }))
          } else {
            setError(message)
          }
        }
      }, [data])

      async function syncComm() {
        setSyncBusy(true); setError('')
        try {
          await call('/comm/sync', { method: 'POST', body: JSON.stringify({}) })
          await loadComm()
        } catch (err) {
          setError(String(err.message || err))
        } finally {
          setSyncBusy(false)
        }
      }

      const inSync = commState ? commState.inSync !== false : true
      const wildcards = (commState && commState.wildcardSessions) || []

      return h('div', { style: { display: 'flex', flexDirection: 'column', gap: 16, padding: embedded ? 0 : 20, fontSize: 13, color: T.text } },
        // 嵌进控制台分区时不再重复页面级标题。
        embedded ? null : h('div', { style: { display: 'flex', flexDirection: 'column', gap: 4 } },
          h('div', { style: { fontSize: 17, fontWeight: 700 } }, t('title')),
          h('div', { style: { fontSize: 12, lineHeight: 1.55, color: T.textDim } }, t('desc'))),
        error ? h('div', { style: { color: T.danger, fontSize: 11.5 } }, error) : null,

        // detector bar + sync button
        h('div', {
          style: {
            display: 'flex',
            alignItems: 'center',
            gap: 10,
            padding: '10px 14px',
            border: '1px solid ' + (inSync ? T.border : T.warn),
            borderRadius: 12,
            fontSize: 12,
            background: inSync ? T.bg1 : 'rgba(240,180,41,.08)',
          },
        },
          h('span', { style: { width: 8, height: 8, borderRadius: '50%', flex: 'none', background: inSync ? T.ok : T.warn } }),
          h('span', { style: { flex: 1, minWidth: 0 } }, inSync ? t('commInSync') : t('commStale')),
          commState && commState.error
            ? h('span', { style: { color: T.danger, fontSize: 11 } }, commState.error)
            : null,
          wildcards.length > 0
            ? h('span', { style: pillStyle(T.warn), title: t('commWildcardHint') }, t('commWildcard') + ' ' + wildcards.length)
            : null,
          // 真实边状态：绿/灰计数（A2）
          commState && typeof commState.greyCount === 'number'
            ? h('span', {
              style: pillStyle(commState.greyCount > 0 ? T.warn : T.ok),
              title: t('commEdgeHint'),
            }, t('commEdges') + ' ' + (commState.greenCount || 0) + '/' + ((commState.greenCount || 0) + commState.greyCount) + ' ' + t('commEdgesUnit'))
            : null,
          h('button', {
            type: 'button',
            style: btnStyle(!inSync),
            disabled: syncBusy,
            onClick: syncComm,
          }, syncBusy ? t('commSyncing') : t('commSync'))),

        // Legend: spell out exactly what green/grey mean so nobody has to guess.
        h('div', { style: { display: 'flex', flexDirection: 'column', gap: 3, padding: '0 14px', fontSize: 11, color: T.textDim } },
          h('div', null, h('span', { style: { color: T.ok } }, '● '), t('commLegendGreen')),
          h('div', null, h('span', { style: { color: T.warn } }, '● '), t('commLegendGrey')),
          h('div', null, t('commLegendProbe')),
          h('div', { style: { marginTop: 2, opacity: 0.85 } }, t('commMetricsHint'))),

        h(WorkspaceTable, {
          t,
          data,
          activeId,
          setActiveId,
          reload: load,
          setError,
          onCommChange: saveComm,
          commEdges: (commState && commState.edges) || [],
          fieldErrorsBySession: fieldErrors,
          lineUsageBySession: (commState && commState.lineUsage) || {},
          wakeStatusBySession: wakeStatus,
          wakeResultBySession: wakeResults,
          onWakeNow: wakeNow,
        }),

        // Build stamp: makes "am I running the latest code?" answerable at a glance.
        build
          ? h('div', {
            title: t('buildInfoHint'),
            style: {
              display: 'flex',
              flexWrap: 'wrap',
              gap: 10,
              paddingTop: 4,
              fontFamily: T.mono,
              fontSize: 10.5,
              color: T.textDim,
            },
          },
            h('span', null, t('buildInfo') + ': v' + build.version),
            h('span', null, '@' + build.commit),
            build.builtAt ? h('span', null, build.builtAt.replace('T', ' ').slice(0, 19)) : null)
          : null)
    }

    /* ---------------- 总管面板（cockpit, phase 1） ---------------- */

    /* ---------------- 通讯矩阵（B 区块） ---------------- */

    /** How many sessions the matrix shows before it starts collapsing. */
    const MATRIX_MAX_SESSIONS = 8

    /**
     * B 通讯矩阵 —— 行=源，列=目标。
     *
     * Cell states come straight from evaluateEdges: an edge that exists is
     * green (callable) or grey (unreachable, with the evaluator's reason); no
     * edge at all means no authorisation and renders as empty.
     *
     * Past MATRIX_MAX_SESSIONS the table drops sessions that have neither an
     * edge nor peers/acceptFrom config — an N×N grid of empties is noise — and
     * says how many it dropped.
     */
    function CommMatrix({ t, loading, error, sessions, edges }) {
      const all = Array.isArray(sessions) ? sessions : []
      const edgeList = Array.isArray(edges) ? edges : []

      if (!loading && !error && edgeList.length === 0) {
        return h(BlockShell, { t, title: t('cockpitMatrix'), role: 'matrix', loading, error },
          h('div', { 'data-role': 'matrix-empty', style: { fontSize: 11.5, color: T.textDim } }, t('cockpitMatrixEmpty')))
      }

      const withEdges = new Set()
      for (const e of edgeList) { withEdges.add(e.from); withEdges.add(e.to) }
      const configured = (x) => withEdges.has(x.id)
        || (Array.isArray(x.peers) && x.peers.length > 0)
        || (Array.isArray(x.acceptFrom) && x.acceptFrom.length > 0)

      let shown = all
      let omitted = 0
      if (all.length > MATRIX_MAX_SESSIONS) {
        const kept = all.filter(configured)
        omitted = all.length - kept.length
        shown = kept.length > 0 ? kept : all.slice(0, MATRIX_MAX_SESSIONS)
      }

      const stateOf = (from, to) => {
        const hit = edgeList.find((e) => e.from === from && e.to === to)
        if (!hit) return { state: 'empty', reason: null }
        return { state: hit.state === 'green' ? 'green' : 'grey', reason: hit.reason || null }
      }

      const colorOf = (state) => (state === 'green' ? T.ok : state === 'grey' ? T.warn : 'transparent')

      return h(BlockShell, { t, title: t('cockpitMatrix'), role: 'matrix', loading, error },
        h('div', { style: { overflowX: 'auto' } },
          h('table', { style: { borderCollapse: 'collapse', fontSize: 10.5 } },
            h('thead', null,
              h('tr', null,
                h('th', { style: { padding: '3px 6px', color: T.textDim, fontWeight: 500 } }, ''),
                shown.map((col) => h('th', {
                  key: col.id,
                  style: { padding: '3px 6px', color: T.textDim, fontWeight: 500, maxWidth: 64, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
                }, col.label || col.name || col.id)))),
            h('tbody', null, shown.map((row) => h('tr', { key: row.id },
              h('th', {
                style: { padding: '3px 6px', color: T.textSec, fontWeight: 500, textAlign: 'left', maxWidth: 78, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
              }, row.label || row.name || row.id),
              shown.map((col) => {
                const { state, reason } = row.id === col.id ? { state: 'self', reason: null } : stateOf(row.id, col.id)
                return h('td', {
                  key: col.id,
                  'data-role': 'matrix-cell',
                  'data-from': row.id,
                  'data-to': col.id,
                  'data-state': state,
                  title: reason || (state === 'empty' ? t('cockpitMatrixNoEdge') : state === 'self' ? '' : ''),
                  style: { padding: '3px 6px', textAlign: 'center' },
                }, h('span', {
                  style: { display: 'inline-block', width: 10, height: 10, borderRadius: 3, background: state === 'self' ? T.border : colorOf(state) },
                }))
              })))))),
        h('div', { 'data-role': 'matrix-legend', style: { fontSize: 10, color: T.textDim } }, t('cockpitMatrixLegend')),
        omitted > 0
          ? h('div', { 'data-role': 'matrix-omitted', style: { fontSize: 10, color: T.textDim } }, t('cockpitMatrixOmitted') + ' ' + omitted)
          : null)
    }

    /**
     * 面板内唤醒按钮。
     *
     * Feedback sits next to the button, and the day cap comes from the server
     * (wakeStatusBySession) rather than being guessed locally. A disabled button
     * always carries a visible reason — a dead button with no explanation is
     * indistinguishable from a broken one.
     */
    function WakeButton({ t, sessionId, status, onWake }) {
      const [busy, setBusy] = React.useState(false)
      const [result, setResult] = React.useState(null)
      const dayCount = Number(status && status.dayCount) || 0
      const limit = Number(status && status.dailyLimit) || 20
      const atLimit = dayCount >= limit
      const autoClosed = Boolean(status && status.disabled)
      const blocked = atLimit || autoClosed

      const run = React.useCallback(async (event) => {
        if (event && event.preventDefault) event.preventDefault()
        if (busy || blocked) return
        setBusy(true)
        setResult(null)
        try {
          const text = await onWake(sessionId)
          setResult({ ok: true, text: String(text ?? t('cockpitWakeOk')) })
        } catch (err) {
          setResult({ ok: false, text: t('cockpitWakeFail') + '：' + String(err && err.message ? err.message : err) })
        }
        setBusy(false)
      }, [busy, blocked, onWake, sessionId])

      return h('div', { style: { display: 'flex', alignItems: 'center', gap: 6 } },
        h('button', {
          type: 'button',
          'data-role': 'wake-btn',
          'data-session': sessionId,
          disabled: busy || blocked,
          onClick: run,
          style: { padding: '2px 8px', borderRadius: 7, border: '1px solid ' + T.border, background: T.bg2, color: blocked ? T.textDim : T.text, fontSize: 10.5, cursor: blocked ? 'not-allowed' : 'pointer', opacity: blocked ? 0.55 : 1 },
        }, busy ? t('cockpitBusy') : t('cockpitWake')),
        result
          ? h('span', {
            'data-role': 'wake-result',
            'data-session': sessionId,
            style: { fontSize: 10, color: result.ok ? T.ok : T.danger },
          }, result.text)
          : null,
        blocked
          ? h('span', {
            'data-role': 'wake-limit',
            'data-session': sessionId,
            style: { fontSize: 10, color: T.warn },
          }, autoClosed ? t('cockpitWakeClosed') : t('cockpitWakeLimit') + ' ' + dayCount + '/' + limit)
          : null)
    }


    /**
     * One panel block: own title, own loading, own error.
     *
     * The whole point of the shell is that a failing endpoint blanks THIS block
     * only — never the page. The error is rendered inside the block so the
     * reader knows which part is unavailable.
     */
    function BlockShell({ t, title, role, loading, error, extra, refreshedAt, refreshError, children }) {
      return h('div', {
        'data-role': role,
        style: { border: '1px solid ' + (error ? T.danger : refreshError ? T.warn : T.border), borderRadius: 12, padding: '12px 14px', display: 'flex', flexDirection: 'column', gap: 8 },
      },
        h('div', { style: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' } },
          h('div', { style: { fontSize: 12.5, fontWeight: 600, color: T.textSec } }, title),
          extra || null,
          // 上次刷新时间与失败标记。失败不清空数据，只在这里标出来。
          refreshedAt
            ? h('span', { 'data-role': 'refreshed-at', style: { fontSize: 10, color: T.textDim } }, t('cockpitRefreshedAt') + ' ' + String(refreshedAt).slice(11, 19))
            : null,
          refreshError
            ? h('span', { 'data-role': 'refresh-error', style: { fontSize: 10, color: T.warn } }, t('cockpitRefreshFailed') + '：' + refreshError)
            : null),
        loading
          ? h('div', { style: { fontSize: 11.5, color: T.textDim } }, t('cockpitLoading'))
          : error
            ? h('div', {
              'data-role': 'block-error',
              'data-block': role,
              style: { fontSize: 11.5, color: T.danger, lineHeight: 1.5 },
            }, t('cockpitBlockError') + '：' + error)
            : children)
    }

    /**
     * Unwrap the /workspaces payload into a flat session list.
     *
     * The endpoint answers { ok, workspaces: [...] }, so the array is one level
     * down. Kept in one place because three blocks need it and a wrong unwrap
     * fails as 'flatMap is not a function' rather than anything readable.
     */
    function sessionsOf(data) {
      const list = data && data.workspaces && Array.isArray(data.workspaces.workspaces)
        ? data.workspaces.workspaces
        : []
      return list.flatMap((w) => (Array.isArray(w.sessions) ? w.sessions : []))
    }

    /** A metric chip: number on its own line so scanning is fast. */
    function Metric({ label, value, tone }) {
      return h('div', { style: { display: 'flex', flexDirection: 'column', gap: 1, minWidth: 64 } },
        h('div', { style: { fontSize: 10.5, color: T.textDim } }, label),
        h('div', { style: { fontSize: 15, fontWeight: 700, color: tone || T.text } }, String(value)))
    }

    /**
     * A 总览条 — pure renderer.
     *
     * Takes already-fetched data so tests can feed fixed numbers without a
     * network stub.
     */
    function OverviewBar({ t, loading, error, data, refreshedAt, refreshError }) {
      const sessions = sessionsOf(data)
      const online = sessions.filter((x) => x.online === true).length
      const comm = (data && data.comm) || {}
      const buf = (data && data.buffer) || {}
      const green = Number(comm.greenCount) || 0
      const grey = Number(comm.greyCount) || 0
      const lastFailure = buf.lastFailureAt ? String(buf.lastFailureAt).replace('T', ' ').slice(0, 19) : t('cockpitNever')

      return h(BlockShell, { t, title: t('cockpitOverview'), role: 'overview', loading, error, refreshedAt, refreshError },
        h('div', { 'data-role': 'overview-metrics', style: { display: 'flex', flexWrap: 'wrap', gap: 18 } },
          h(Metric, { label: t('cockpitSessions'), value: sessions.length }),
          h(Metric, { label: t('cockpitOnline'), value: online, tone: online > 0 ? T.ok : T.textSec }),
          h(Metric, { label: t('cockpitEdges'), value: green + ' / ' + grey, tone: grey > 0 ? T.warn : T.ok }),
          h(Metric, { label: t('cockpitQueue'), value: (Number(buf.pending) || 0) + ' · ' + (Number(buf.sent) || 0) + ' · ' + (Number(buf.failed) || 0) + ' · ' + (Number(buf.unconfirmed) || 0) + ' · ' + (Number(buf.dropped) || 0) }),
          h(Metric, { label: t('cockpitLastFailure'), value: lastFailure, tone: buf.lastFailureAt ? T.danger : T.textDim })))
    }

    /**
     * C 汇报流 — who reports to whom, archive flag, 10-minute count, and the
     * reason a report was suppressed. Pure renderer.
     */
    function ReportFlow({ t, loading, error, data, suppressed, refreshedAt, refreshError, wakeStatusBySession, onWake }) {
      // 与「会话与通讯」保持一致：宿主里已消失的会话不在此表出现。
      const rows = sessionsOf(data).filter((x) => x.exists !== false)
      const suppressedBy = new Map()
      for (const item of (suppressed && suppressed.items) || []) {
        const list = suppressedBy.get(item.sessionId) || []
        list.push(item.reason)
        suppressedBy.set(item.sessionId, list)
      }

      if (rows.length === 0) {
        return h(BlockShell, { t, title: t('cockpitReportFlow'), role: 'report-flow', loading, error, refreshedAt, refreshError },
          h('div', { style: { fontSize: 11.5, color: T.textDim } }, t('cockpitNoSession')))
      }

      return h(BlockShell, { t, title: t('cockpitReportFlow'), role: 'report-flow', loading, error, refreshedAt, refreshError },
        h('table', { style: { width: '100%', borderCollapse: 'collapse', fontSize: 11.5 } },
          h('thead', null,
            h('tr', null,
              ['cockpitColSession', 'cockpitColArchive', 'cockpitColReportTo', 'cockpitColReported', 'cockpitColSuppressed', 'cockpitColWake'].map((key) => h('th', {
                key,
                style: { textAlign: 'left', padding: '4px 8px', color: T.textDim, fontWeight: 500, borderBottom: '1px solid ' + T.border },
              }, t(key))))),
          h('tbody', null, rows.map((session) => {
            const reasons = suppressedBy.get(session.id) || []
            return h('tr', { key: session.id, 'data-role': 'flow-row', 'data-session': session.id },
              h('td', { style: { padding: '4px 8px' } }, session.label || session.name || session.id),
              h('td', { style: { padding: '4px 8px', color: session.archive === true ? T.ok : T.textDim } },
                session.archive === true ? t('cockpitOn') : t('cockpitOff')),
              h('td', { style: { padding: '4px 8px', color: T.textSec } },
                session.reportTo ? String(session.reportTo) : t('cockpitNoReportTo')),
              h('td', { style: { padding: '4px 8px', color: T.textSec } }, String(session.reportedLast10m ?? 0)),
              h('td', { style: { padding: '4px 8px', color: reasons.length > 0 ? T.warn : T.textDim } },
                reasons.length > 0 ? reasons.join(', ') : t('cockpitNone')),
              h('td', { style: { padding: '4px 8px' } },
                onWake
                  ? h(WakeButton, {
                    t,
                    sessionId: session.id,
                    status: wakeStatusBySession ? wakeStatusBySession[session.id] : undefined,
                    onWake,
                  })
                  : null))
          }))))
    }

    /**
     * E 审计尾 — last N records, newest last.
     *
     * Carries its own session filter. Filtering happens HERE, not on the server:
     * the endpoint already returns a bounded tail, and re-fetching on every
     * filter change would cost a round trip for data we already hold.
     *
     * Candidates come from the caller's session list when given; otherwise they
     * are derived from the records themselves (a session that never appears in
     * the tail cannot be filtered to anyway).
     */
    function AuditTail({ t, loading, error, data, limit, sessions, refreshedAt, refreshError, sessionFilter, onSessionFilterChange, actionFilter }) {
      // 可控/非可控两用：控制台传筛选状态进来，独立使用时自己管。
      const [own, setOwn] = React.useState('')
      const filter = sessionFilter !== undefined ? sessionFilter : own
      const setFilter = typeof onSessionFilterChange === 'function' ? onSessionFilterChange : setOwn
      const all = (data && data.items) || []

      /** @type {Array<{id: string, label: string}>} */
      const candidates = Array.isArray(sessions) && sessions.length > 0
        ? sessions.map((x) => ({ id: String(x.id), label: String(x.label || x.name || x.id) }))
        : [...new Set(all.map((x) => String(x.target || '')).filter(Boolean))]
          // 审计里出现、但会话表里查不到的来源：不再直接显示原始 id，
          // 统一标成「未知会话 · 短 id」，让人知道是对不上号的来源。
          .map((id) => ({ id, label: t('cockpitUnknownSession') + ' · ' + id.slice(-8) }))

      const bySession = filter === '' ? all : all.filter((x) => String(x.target || '') === filter)
      // 动作筛选：控制台二级筛选器用；空表示全部动作。
      const filtered = !actionFilter ? bySession : bySession.filter((x) => String(x.action || '') === actionFilter)
      /** 审计行里的来源名称：能对上会话表就用名字，对不上就标未知会话。 */
      const labelOfTarget = (id) => {
        const hit = candidates.find((c) => c.id === id)
        return hit ? hit.label : t('cockpitUnknownSession')
      }
      const items = filtered.slice(-(limit || 20))

      const selector = h('select', {
        'data-role': 'audit-filter',
        value: filter,
        onChange: (e) => setFilter(e.target.value),
        style: { padding: '3px 8px', borderRadius: 7, border: '1px solid ' + T.border, background: T.bg2, color: T.text, fontSize: 11 },
      }, [h('option', { key: '', value: '' }, t('cockpitFilterAll'))].concat(
        candidates.map((c) => h('option', { key: c.id, value: c.id }, c.label)),
      ))

      return h(BlockShell, { t, title: t('cockpitAudit'), role: 'audit-tail', loading, error, extra: selector, refreshedAt, refreshError },
        items.length === 0
          ? h('div', { 'data-role': 'audit-empty', style: { fontSize: 11.5, color: T.textDim } }, t('cockpitAuditEmpty'))
          : h('div', { style: { display: 'flex', flexDirection: 'column', gap: 2, maxHeight: 220, overflowY: 'auto' } },
            items.map((item, index) => h('div', {
              key: String(item.ts || '') + '-' + index,
              'data-role': 'audit-row',
              style: { fontSize: 11, fontFamily: T.mono, color: item.action === 'report-suppressed' ? T.warn : T.textSec, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' },
            }, [item.ts ? String(item.ts).slice(11, 19) : '', item.action || '', item.status || '', item.target ? labelOfTarget(String(item.target)) : ''].filter(Boolean).join('  ')))))
    }

    /**
     * 待确认队列 —— 结果未知、可能需要人工处理的汇报。
     *
     * Discard is destructive: the report is gone and will never be delivered.
     * It therefore takes a second click. Confirm is not destructive (it only
     * records that the operator handled it) so it acts immediately.
     *
     * Rows are removed locally on success rather than re-fetched: the data is
     * already here, and a re-fetch would make the row flicker back in if the
     * list endpoint lagged behind the write.
     */
    function UnconfirmedQueue({ t, api, data, loading, error, summaryChars, sessionFilter }) {
      const client = api
      const [items, setItems] = React.useState((data && data.items) || [])
      /** @type {[string, Function]} */
      const [pendingDiscard, setPendingDiscard] = React.useState('')
      /** @type {[Record<string, {busy?: boolean, error?: string}>, Function]} */
      const [rowState, setRowState] = React.useState({})

      // The parent re-fetches; mirror whatever it last handed down.
      React.useEffect(() => {
        setItems((data && data.items) || [])
      }, [data])

      // 二级筛选：控制台按会话过滤；未传则显示全部。
      const visible = sessionFilter ? items.filter((x) => String(x.sessionId || '') === sessionFilter) : items

      const setRow = React.useCallback((id, patch) => {
        setRowState((prev) => ({ ...prev, [id]: { ...(prev[id] || {}), ...patch } }))
      }, [])

      /** Run one queue action for a row. */
      const act = React.useCallback(async (id, kind) => {
        setPendingDiscard('')
        setRow(id, { busy: true, error: null })
        try {
          await client.call('/report-buffer/unconfirmed/' + encodeURIComponent(id) + '/' + kind, {
            method: 'POST',
            body: JSON.stringify({}),
          })
          setItems((prev) => prev.filter((x) => x.id !== id))
        } catch (err) {
          // Failure keeps the row: silently dropping it would tell the operator
          // the report was handled when nothing happened.
          setRow(id, { busy: false, error: String(err && err.message ? err.message : err) })
        }
      }, [client, setRow])

      if (!loading && !error && visible.length === 0) {
        return h(BlockShell, { t, title: t('cockpitUnconfirmed'), role: 'unconfirmed', loading, error },
          h('div', { 'data-role': 'unconfirmed-empty', style: { fontSize: 11.5, color: T.textDim } }, t('cockpitNoUnconfirmed')))
      }

      return h(BlockShell, { t, title: t('cockpitUnconfirmed'), role: 'unconfirmed', loading, error },
        h('div', { style: { display: 'flex', flexDirection: 'column', gap: 6 } },
          visible.map((item) => {
            const state = rowState[item.id] || {}
            const summary = String(item.summary || '')
            const limit = Number.isFinite(summaryChars) ? summaryChars : 40
            const shown = summary.length > limit ? summary.slice(0, limit) + '…' : summary
            const when = item.movedAt ? new Date(item.movedAt).toISOString().replace('T', ' ').slice(5, 19) : '—'

            return h('div', {
              key: item.id,
              'data-role': 'unconfirmed-row',
              'data-id': item.id,
              style: { border: '1px solid ' + (state.error ? T.danger : T.border), borderRadius: 9, padding: '8px 10px', display: 'flex', flexDirection: 'column', gap: 4 },
            },
              h('div', { style: { fontSize: 11, fontFamily: T.mono, color: T.textDim } },
                [when, String(item.sessionId || ''), 'turn=' + String(item.turn ?? 0)].join('  ')),
              h('div', { style: { fontSize: 11.5, color: T.text } }, shown),
              h('div', { style: { fontSize: 10.5, color: T.warn } }, String(item.reason || '')),
              state.error
                ? h('div', { 'data-role': 'unconfirmed-row-error', style: { fontSize: 10.5, color: T.danger } }, state.error)
                : null,
              pendingDiscard === item.id
                ? h('div', { 'data-role': 'discard-confirm', style: { display: 'flex', alignItems: 'center', gap: 8, fontSize: 10.5, color: T.danger, flexWrap: 'wrap' } },
                  h('span', null, t('cockpitDiscardAsk')),
                  h('button', {
                    type: 'button',
                    'data-role': 'discard-yes',
                    onClick: (e) => { e.preventDefault(); e.stopPropagation(); act(item.id, 'discard') },
                    style: { padding: '3px 9px', borderRadius: 7, border: '1px solid ' + T.danger, background: 'transparent', color: T.danger, fontSize: 10.5, cursor: 'pointer' },
                  }, t('cockpitDiscardYes')),
                  h('button', {
                    type: 'button',
                    'data-role': 'discard-no',
                    onClick: (e) => { e.preventDefault(); e.stopPropagation(); setPendingDiscard('') },
                    style: { padding: '3px 9px', borderRadius: 7, border: '1px solid ' + T.border, background: 'transparent', color: T.textSec, fontSize: 10.5, cursor: 'pointer' },
                  }, t('cockpitDiscardNo')))
                : h('div', { style: { display: 'flex', gap: 8, alignItems: 'center' } },
                  h('button', {
                    type: 'button',
                    'data-role': 'confirm-btn',
                    disabled: state.busy === true,
                    onClick: (e) => { e.preventDefault(); e.stopPropagation(); act(item.id, 'confirm') },
                    style: { padding: '3px 9px', borderRadius: 7, border: '1px solid ' + T.border, background: T.bg2, color: state.busy ? T.textDim : T.text, fontSize: 10.5, cursor: state.busy ? 'not-allowed' : 'pointer' },
                  }, state.busy ? t('cockpitBusy') : t('cockpitConfirm')),
                  h('button', {
                    type: 'button',
                    'data-role': 'discard-btn',
                    disabled: state.busy === true,
                    onClick: (e) => { e.preventDefault(); e.stopPropagation(); setPendingDiscard(item.id) },
                    style: { padding: '3px 9px', borderRadius: 7, border: '1px solid ' + T.border, background: 'transparent', color: state.busy ? T.textDim : T.warn, fontSize: 10.5, cursor: state.busy ? 'not-allowed' : 'pointer' },
                  }, t('cockpitDiscard'))))
          })))
    }

    /**
     * Action button with its own busy state and inline result.
     *
     * Feedback lives NEXT TO the button, never in a page-level banner — the
     * reader must not have to hunt for what happened.
     */
    function ActionButton({ t, label, onClick, disableMs }) {
      const [busy, setBusy] = React.useState(false)
      const [result, setResult] = React.useState(null)

      const run = React.useCallback(async (event) => {
        if (event && event.preventDefault) event.preventDefault()
        if (busy) return
        setBusy(true)
        setResult(null)
        try {
          const text = await onClick()
          setResult({ ok: true, text: String(text ?? 'ok') })
        } catch (err) {
          setResult({ ok: false, text: String(err && err.message ? err.message : err) })
        }
        // 防连点：成功后固定禁用 disableMs 毫秒。
        const wait = Number.isFinite(disableMs) ? disableMs : 3000
        setTimeout(() => setBusy(false), wait)
      }, [busy, onClick, disableMs])

      return h('div', { style: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' } },
        h('button', {
          type: 'button',
          'data-role': 'action-btn',
          'data-action': label,
          disabled: busy,
          onClick: run,
          style: { padding: '5px 12px', borderRadius: 8, border: '1px solid ' + T.border, background: T.bg2, color: busy ? T.textDim : T.text, fontSize: 11.5, cursor: busy ? 'not-allowed' : 'pointer', opacity: busy ? 0.6 : 1 },
        }, busy ? t('cockpitBusy') : label),
        result
          ? h('span', {
            'data-role': 'action-result',
            'data-action': label,
            style: { fontSize: 10.5, color: result.ok ? T.ok : T.danger },
          }, result.text)
          : null)
    }

    /**
     * Peer targets offered for one source session.
     *
     * Only the source's declared peers are offered: a probe against a session the
     * source is not authorised to call would always fail and teach nothing.
     *
     * @param {Array<{id: string, peers?: string[]}>} sessions all sessions
     * @param {string} sourceId selected source
     * @returns {string[]} peer ids
     */
    function peerIdsOf(sessions, sourceId) {
      if (!sourceId) return []
      const source = sessions.find((x) => x.id === sourceId)
      if (!source || !Array.isArray(source.peers)) return []
      return source.peers.filter((id) => typeof id === 'string' && id !== '')
    }

    /**
     * 控制台分区卡片（可折叠）。
     *
     * Header 是真正的 <button>，所以 Tab 可达、Enter/Space 可切换；
     * aria-expanded 跟着状态走，读屏器能播报展开与否。
     *
     * @param {object} props component props
     * @returns {any} element
     */
    function ConsoleSection({ id, title, summary, expanded, onToggle, children }) {
      return h('div', {
        'data-role': 'console-section',
        'data-category': id,
        style: { border: '1px solid ' + T.border, borderRadius: 12, overflow: 'hidden' },
      },
        h('button', {
          type: 'button',
          'data-role': 'console-section-header',
          'data-category': id,
          'aria-expanded': expanded ? 'true' : 'false',
          onClick: (e) => { e.preventDefault(); onToggle(id) },
          style: { width: '100%', display: 'flex', alignItems: 'center', gap: 8, padding: '10px 14px', background: T.bg2, border: 'none', cursor: 'pointer', textAlign: 'left', color: T.text, fontSize: 12.5, fontWeight: 600 },
        },
          h('span', { style: { flex: 'none', width: 12, color: T.textDim } }, expanded ? '▾' : '▸'),
          h('span', null, title),
          summary
            ? h('span', { style: { marginLeft: 'auto', fontSize: 10.5, fontWeight: 400, color: T.textDim } }, summary)
            : null),
        expanded ? h('div', { style: { display: 'flex', flexDirection: 'column', gap: 10, padding: 12 } }, children) : null)
    }

    /**
     * 总管面板容器.
     *
     * Three blocks fetch INDEPENDENTLY: each has its own loading/error state and
     * its own effect, so one rejecting endpoint cannot blank the page. The api
     * object is injectable so tests can fail one call in isolation.
     */
    function ConsolePage({ t, ctx, api, disableMs, auditLimit, timers, refreshMs, autoRefreshDefault, flat, eventSourceFactory }) {
      const client = api || { call }
      // 定时器可注入：测试用假时钟推进，不真等 30 秒。
      const timerApi = timers || {
        setInterval: (fn, ms) => setInterval(fn, ms),
        clearInterval: (id) => clearInterval(id),
      }
      const intervalMs = Number.isFinite(refreshMs) ? refreshMs : 30000
      const [autoRefresh, setAutoRefresh] = React.useState(autoRefreshDefault !== false)
      const [reloadKey, setReloadKey] = React.useState(0)
      const [overview, setOverview] = React.useState({ loading: true, error: null, data: null, refreshedAt: null, refreshError: null })
      const [flow, setFlow] = React.useState({ loading: true, error: null, data: null, refreshedAt: null, refreshError: null })
      const [audit, setAudit] = React.useState({ loading: true, error: null, data: null, refreshedAt: null, refreshError: null })
      const [unconfirmed, setUnconfirmed] = React.useState({ loading: true, error: null, data: null, refreshedAt: null, refreshError: null })
      const [wakeStatus, setWakeStatus] = React.useState({})
      const [suppressed, setSuppressed] = React.useState(null)
      // 测试连通的两级选择：先源会话，再从其 peers 里选目标。
      const [sourceId, setSourceId] = React.useState('')
      const [targetId, setTargetId] = React.useState('')
      // 一级筛选：'' = 全部
      const [filter, setFilter] = React.useState('')
      // 折叠状态：默认只展开总览
      const [expanded, setExpanded] = React.useState({ overview: true })
      // 汇报与审计的二级筛选
      const [reportSession, setReportSession] = React.useState('')
      const [reportAction, setReportAction] = React.useState('')
      // 待确认的二级筛选
      const [pendingSession, setPendingSession] = React.useState('')
      const [build, setBuild] = React.useState(null)

      const isExpanded = (id) => flat === true || expanded[id] === true
      const toggleSection = (id) => setExpanded((prev) => ({ ...prev, [id]: !prev[id] }))


      /**
       * Run one block's fetch.
       *
       * The crucial rule: an EXISTING dataset is never cleared on failure.
       * A transient network blip must not blank a block the user is reading —
       * it marks the block stale instead and keeps the last good data.
       */
      const loadBlock = React.useCallback(async (fetcher, setState) => {
        try {
          const data = await fetcher()
          setState({ loading: false, error: null, data, refreshedAt: new Date().toISOString(), refreshError: null })
        } catch (err) {
          const message = String(err && err.message ? err.message : err)
          setState((prev) => (prev && prev.data !== null && prev.data !== undefined
            ? { ...prev, loading: false, refreshError: message }
            : { loading: false, error: message, data: null, refreshedAt: null, refreshError: null }))
        }
      }, [])

      // Block A: three endpoints, one block-level error.
      React.useEffect(() => {
        loadBlock(async () => {
          const [workspaces, comm, buffer] = await Promise.all([
            client.call('/workspaces'), client.call('/comm/state'), client.call('/report-buffer'),
          ])
          return { workspaces, comm, buffer }
        }, setOverview)
      }, [reloadKey])

      // Block C: workspaces + suppressed report list.
      React.useEffect(() => {
        loadBlock(async () => {
          const [workspaces, sup] = await Promise.all([
            client.call('/workspaces'), client.call('/report-suppressed?minutes=10'),
          ])
          setSuppressed(sup)
          return { workspaces }
        }, setFlow)
      }, [reloadKey])

      // Block E: audit tail.
      React.useEffect(() => {
        loadBlock(() => client.call('/audit?limit=50'), setAudit)
      }, [reloadKey])

      // 唤醒状态：只影响按钮是否禁用，失败不影响其它区块。
      React.useEffect(() => {
        let alive = true
        client.call('/keepalive/state')
          .then((data) => { if (alive) setWakeStatus((data && data.status) || {}) })
          .catch(() => { /* 拿不到计数就不禁用，按钮仍可用 */ })
        return () => { alive = false }
      }, [reloadKey])

      /** Wake one session from the report flow row. */
      const wakeOne = React.useCallback(async (sessionId) => {
        const data = await client.call('/keepalive/wake', {
          method: 'POST',
          body: JSON.stringify({ sessionId }),
        })
        // 成功时把服务端返回的最新计数写回，按钮的禁用状态立刻跟上。
        if (data && data.status) setWakeStatus((prev) => ({ ...prev, [sessionId]: data.status }))
        return t('cockpitWakeOk')
      }, [client, t])

      // Block G: 版本与构建信息（诊断与工具区展示）。
      React.useEffect(() => {
        let alive = true
        client.call('/version')
          .then((data) => { if (alive) setBuild(data) })
          .catch(() => { /* 版本取不到不影响其它区块 */ })
        return () => { alive = false }
      }, [reloadKey])

      // Block F: 待确认队列.
      React.useEffect(() => {
        loadBlock(() => client.call('/report-buffer/unconfirmed'), setUnconfirmed)
      }, [reloadKey])

      // SSE 订阅：别的会话被归档/删除时立刻重拉，把残留行刷掉。
      //
      // EventSource 不可用（老宿主、测试环境）时静默跳过 —— 上面的 30 秒
      // 轮询仍然兜底，页面不会因为拿不到推送而白屏。
      React.useEffect(() => {
        const Factory = eventSourceFactory === undefined ? globalThis.EventSource : eventSourceFactory
        if (typeof Factory !== 'function') return undefined

        let source = null
        try {
          source = new Factory('/api/gui-dispatch/events')
        } catch {
          return undefined
        }

        const onChange = () => setReloadKey((n) => n + 1)
        try { source.addEventListener('sessions-changed', onChange) } catch { /* 不支持就不订阅 */ }

        return () => {
          try { source.close() } catch { /* 已关闭 */ }
        }
      }, [eventSourceFactory])

      // 自动刷新：开关开着才注册；关掉或卸载时清理，不留残留定时器。
      React.useEffect(() => {
        if (autoRefresh !== true) return undefined
        const id = timerApi.setInterval(() => setReloadKey((n) => n + 1), intervalMs)
        return () => timerApi.clearInterval(id)
      }, [autoRefresh, intervalMs])

      const sessions = sessionsOf(overview.data)

      // 五个一级分类。顺序即展示顺序。
      const categories = [
        { id: 'overview', title: t('consoleCatOverview') },
        { id: 'sessions', title: t('consoleCatSessions') },
        { id: 'reports', title: t('consoleCatReports') },
        { id: 'pending', title: t('consoleCatPending') },
        { id: 'tools', title: t('consoleCatTools') },
      ]

      const onlineCount = sessions.filter((x) => x.online === true).length
      const green = Number(overview.data && overview.data.comm && overview.data.comm.greenCount) || 0
      const grey = Number(overview.data && overview.data.comm && overview.data.comm.greyCount) || 0
      const pendingCount = (unconfirmed.data && Array.isArray(unconfirmed.data.items)) ? unconfirmed.data.items.length : 0

      /** Summary line shown on each section header. */
      const summaryOf = (id) => {
        if (id === 'overview') return t('consoleSumOnline') + ' ' + onlineCount + '/' + sessions.length
        if (id === 'sessions') return String((overview.data && overview.data.workspaces && overview.data.workspaces.workspaces ? overview.data.workspaces.workspaces.length : 0)) + ' · ' + sessions.length
        if (id === 'reports') return t('consoleSumEdges') + ' ' + green + '/' + grey
        if (id === 'pending') return String(pendingCount)
        return (build && build.commit) ? 'v' + String(build.version || '') : t('cockpitActions')
      }

      /** 汇报与审计的两个二级筛选器。 */
      const reportFilters = h('div', { style: { display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' } },
        h('select', {
          'data-role': 'report-filter-session',
          value: reportSession,
          onChange: (e) => setReportSession(e.target.value),
          style: { padding: '3px 8px', borderRadius: 7, border: '1px solid ' + T.border, background: T.bg2, color: T.text, fontSize: 11 },
        }, [h('option', { key: '', value: '' }, t('consoleFilterAllSessions'))].concat(
          sessions.map((x) => h('option', { key: x.id, value: x.id }, x.label || x.name || x.id)),
        )),
        h('select', {
          'data-role': 'report-filter-action',
          value: reportAction,
          onChange: (e) => setReportAction(e.target.value),
          style: { padding: '3px 8px', borderRadius: 7, border: '1px solid ' + T.border, background: T.bg2, color: T.text, fontSize: 11 },
        }, [
          h('option', { key: '', value: '' }, t('consoleFilterAllActions')),
          h('option', { key: 'send', value: 'send' }, t('consoleActionSend')),
          h('option', { key: 'report-suppressed', value: 'report-suppressed' }, t('consoleActionSuppressed')),
          h('option', { key: 'direct-send-fallback', value: 'direct-send-fallback' }, t('consoleActionFallback')),
        ]))

      /** 待确认的二级筛选器。 */
      const pendingFilters = h('div', { style: { display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' } },
        h('select', {
          'data-role': 'pending-filter-session',
          value: pendingSession,
          onChange: (e) => setPendingSession(e.target.value),
          style: { padding: '3px 8px', borderRadius: 7, border: '1px solid ' + T.border, background: T.bg2, color: T.text, fontSize: 11 },
        }, [h('option', { key: '', value: '' }, t('consoleFilterAllSessions'))].concat(
          sessions.map((x) => h('option', { key: x.id, value: x.id }, x.label || x.name || x.id)),
        )))

      /** Body of one section. */
      const bodyOf = (id) => {
        if (id === 'overview') {
          return h(OverviewBar, { t, loading: overview.loading, error: overview.error, data: overview.data, refreshedAt: overview.refreshedAt, refreshError: overview.refreshError })
        }
        if (id === 'sessions') {
          return ctx ? h('div', { 'data-role': 'console-sessions', style: { display: 'flex', flexDirection: 'column', gap: 16 } },
            h(SettingsPage, { ctx, embedded: true }),
            h(ApprovedDispatchSection, { t, api, reloadKey })) : null
        }
        if (id === 'reports') {
          return h('div', { style: { display: 'flex', flexDirection: 'column', gap: 10 } },
            reportFilters,
            h(CommMatrix, {
              t,
              loading: overview.loading,
              error: overview.error,
              sessions: sessions.map((x) => ({ id: x.id, label: x.label || x.name || x.id, peers: x.peers, acceptFrom: x.acceptFrom })),
              edges: (overview.data && overview.data.comm && overview.data.comm.edges) || [],
            }),
            h(ReportFlow, { t, loading: flow.loading, error: flow.error, data: flow.data, suppressed, refreshedAt: flow.refreshedAt, refreshError: flow.refreshError, wakeStatusBySession: wakeStatus, onWake: wakeOne }),
            h(AuditTail, {
              t,
              loading: audit.loading,
              error: audit.error,
              data: audit.data,
              limit: auditLimit,
              sessions,
              refreshedAt: audit.refreshedAt,
              refreshError: audit.refreshError,
              sessionFilter: reportSession,
              onSessionFilterChange: setReportSession,
              actionFilter: reportAction,
            }))
        }
        if (id === 'pending') {
          return h('div', { style: { display: 'flex', flexDirection: 'column', gap: 10 } },
            pendingFilters,
            h(UnconfirmedQueue, { t, api: client, data: unconfirmed.data, loading: unconfirmed.loading, error: unconfirmed.error, sessionFilter: pendingSession }))
        }
        // tools
        return h('div', { style: { display: 'flex', flexDirection: 'column', gap: 10 } },
          h(BlockShell, { t, title: t('cockpitActions'), role: 'actions', loading: false, error: null },
            h('div', { style: { display: 'flex', flexWrap: 'wrap', gap: 10, alignItems: 'center' } },
              h(ActionButton, {
                t,
                label: t('cockpitSync'),
                disableMs,
                onClick: async () => {
                  await client.call('/comm/sync', { method: 'POST', body: JSON.stringify({}) })
                  return t('cockpitSyncOk')
                },
              }),
              h(ActionButton, {
                t,
                label: t('cockpitProbe'),
                disableMs,
                onClick: async () => {
                  const data = await client.call('/probe', { method: 'POST', body: JSON.stringify({}) })
                  setReloadKey((n) => n + 1)
                  return t('cockpitProbeOk') + ' ' + String((data && data.online) ?? 0)
                },
              }),
              h('span', { style: { fontSize: 11, color: T.textDim } }, t('cockpitPickSource')),
              h('select', {
                'data-role': 'edge-source',
                value: sourceId,
                onChange: (e) => {
                  setSourceId(e.target.value)
                  setTargetId('')
                },
                style: { padding: '4px 8px', borderRadius: 7, border: '1px solid ' + T.border, background: T.bg2, color: T.text, fontSize: 11.5 },
              }, [h('option', { key: '', value: '' }, t('cockpitNone'))].concat(
                sessions.map((x) => h('option', { key: x.id, value: x.id }, x.label || x.name || x.id)),
              )),
              h('span', { style: { fontSize: 11, color: T.textDim } }, t('cockpitPickTarget')),
              h('select', {
                'data-role': 'edge-target',
                value: targetId,
                onChange: (e) => setTargetId(e.target.value),
                style: { padding: '4px 8px', borderRadius: 7, border: '1px solid ' + T.border, background: T.bg2, color: T.text, fontSize: 11.5 },
              }, [h('option', { key: '', value: '' }, t('cockpitNone'))].concat(
                peerIdsOf(sessions, sourceId).map((id) => {
                  const peer = sessions.find((x) => x.id === id)
                  return h('option', { key: id, value: id }, peer ? (peer.label || peer.name || id) : id)
                }),
              )),
              h(ActionButton, {
                t,
                label: t('cockpitTestEdge'),
                disableMs,
                onClick: async () => {
                  if (sourceId === '') throw new Error(t('cockpitNeedSource'))
                  if (targetId === '') throw new Error(t('cockpitNeedTarget'))
                  const startedAt = Date.now()
                  const data = await client.call('/comm/probe', {
                    method: 'POST',
                    body: JSON.stringify({ from: sourceId, to: targetId }),
                  })
                  const elapsed = Date.now() - startedAt
                  return data && data.ok === false
                    ? t('cockpitTestFail') + ' ' + String(data.reason || '') + ' · ' + elapsed + 'ms'
                    : t('cockpitTestOk') + ' · ' + elapsed + 'ms'
                },
              }))),
          build
            ? h('div', { 'data-role': 'console-version', style: { fontSize: 10.5, color: T.textDim, fontFamily: T.mono } },
              'v' + String(build.version || '?') + ' @' + String(build.commit || '?') + (build.builtAt ? ' · ' + String(build.builtAt).replace('T', ' ').slice(0, 19) : ''))
            : null)
      }

      return h('div', { style: { display: 'flex', flexDirection: 'column', gap: 12, padding: 20, fontSize: 13, color: T.text } },
        h('div', { style: { display: 'flex', flexDirection: 'column', gap: 3 } },
          h('div', { style: { fontSize: 17, fontWeight: 700 } }, t('consoleTitle')),
          h('div', { style: { fontSize: 12, lineHeight: 1.55, color: T.textDim } }, t('consoleDesc')),
          h('label', { 'data-role': 'auto-refresh', style: { display: 'flex', alignItems: 'center', gap: 6, fontSize: 11, color: T.textDim, cursor: 'pointer' } },
            h(CheckMark, {
              checked: autoRefresh,
              label: t('cockpitAutoRefresh'),
              onChange: (v) => setAutoRefresh(v),
            }),
            h('span', null, t('cockpitAutoRefresh') + '（' + Math.round(intervalMs / 1000) + 's）'))),

        // 一级筛选 chips
        flat === true
          ? null
          : h('div', { 'data-role': 'console-chips', style: { display: 'flex', flexWrap: 'wrap', gap: 6 } },
            [{ id: '', label: t('consoleChipAll') }].concat(categories.map((c) => ({ id: c.id, label: c.title }))).map((chip) => h('button', {
              key: chip.id === '' ? 'all' : chip.id,
              type: 'button',
              'data-role': 'console-chip',
              'data-category': chip.id,
              'aria-pressed': filter === chip.id ? 'true' : 'false',
              onClick: (e) => { e.preventDefault(); setFilter(chip.id) },
              style: {
                padding: '4px 12px',
                borderRadius: 999,
                border: '1px solid ' + (filter === chip.id ? T.brand : T.border),
                // 选中态沿用与按钮一致的品牌淡底 + 品牌文字：
                // 不能写死「品牌实心 + 白字」，品牌色在部分主题下接近白色，
                // 会变成白底白字的空白药丸（用户截图里那个空白 chip 就是它）。
                background: filter === chip.id ? 'color-mix(in srgb, ' + T.brand + ' 18%, transparent)' : 'transparent',
                color: filter === chip.id ? T.brand : T.textSec,
                fontSize: 11.5,
                cursor: 'pointer',
              },
            }, chip.label))),

        categories
          .filter((c) => flat === true || filter === '' || filter === c.id)
          .map((c) => (flat === true
            ? h('div', { key: c.id, 'data-role': 'console-body', 'data-category': c.id }, bodyOf(c.id))
            : h(ConsoleSection, {
              key: c.id,
              id: c.id,
              title: c.title,
              summary: summaryOf(c.id),
              expanded: isExpanded(c.id),
              onToggle: toggleSection,
            }, bodyOf(c.id)))))
    }

    /**
     * 兼容旧调用：扁平渲染全部区块（无 chips、全部展开）。
     *
     * 保留它是因为若干测试直接挂载这个组件；新入口只用 ConsolePage。
     */
    function SupervisorPanel(props) {
      return h(ConsolePage, { ...props, flat: true })
    }
    // 兼容入口只供测试与旧调用方；显式引用，避免被当成死代码。
    void SupervisorPanel

    function apply(ctx) {
      if (createCanvasClient) {
        createCanvasClient(require).installCanvasClient(ctx, call)
        return
      }
      // Unbundled source remains available to the legacy component regression fixtures.
      ctx.slots.inject('settings.section', () => ctx.slots.register({
        name: 'settings.section',
        id: 'gui-dispatch-console',
        order: 60,
        label: '大总管控制台',
      }, () => h(ConsolePage, { t: (key, vars) => tr('zh', key, vars), ctx })))
    }

    exports.name = 'gui-dispatch'
    exports.apply = apply
    exports.inject = ['slots', 'locale']
    if (createCanvasClient) exports.inject.push('sidebarRightTabs')
    return module.exports
  },
})
}
registerDispatchClient()
