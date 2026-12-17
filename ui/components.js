/* 国际化与本地化格式化模块：零外部依赖，支持简体中文、English、日本語。
 * 默认按本机系统语言（宿主注入的 systemLocale）自动匹配，独立预览时回退浏览器语言。
 * 同时兼容浏览器全局挂载（window.summonI18n）与 Node 单元测试导入。 */
(() => {
  'use strict';

  const SUPPORTED_LOCALES = Object.freeze(['zh-CN', 'en', 'ja']);

  /** 将任意 BCP-47 / 系统区域字符串归一化为受支持的语言代码。 */
  function normalizeLocale(raw) {
    if (typeof raw !== 'string') return null;
    const tag = raw.trim().split(/[.@]/, 1)[0].replaceAll('_', '-').toLowerCase();
    if (!tag || tag === 'auto' || tag === 'c' || tag === 'posix') return null;
    if (tag === 'zh' || tag.startsWith('zh-')) return 'zh-CN';
    if (tag === 'ja' || tag.startsWith('ja-')) return 'ja';
    if (tag === 'en' || tag.startsWith('en-')) return 'en';
    return null;
  }

  /** 根据用户偏好与宿主/浏览器环境解析最终语言；默认严格跟随本机系统语言。 */
  function detectLocale({ pref, systemLocale, navLanguages, navLanguage } = {}) {
    const explicit = normalizeLocale(pref);
    if (explicit) return explicit;
    const osMatch = normalizeLocale(systemLocale);
    if (osMatch) return osMatch;
    if (Array.isArray(navLanguages)) {
      for (const candidate of navLanguages) {
        const matched = normalizeLocale(candidate);
        if (matched) return matched;
      }
    }
    const singleNav = normalizeLocale(navLanguage);
    if (singleNav) return singleNav;
    return 'en';
  }

  // ==================== 三语词典（由主脑统筹审定） ====================
  const messages = {
    'zh-CN': {
      'iface.position': '进入会话时显示',
      'iface.position.latest': '最新消息（底部）',
      'iface.position.top': '最早内容（顶部）',
      'iface.taskList': '任务列表显示',
      'iface.modelName': '模型名称',
      'nav.top': '回到顶部',
      'nav.latest': '回到最新',
      'nav.unread': '有新消息，回到最新',
      'nav.scrollRail': '在这里滚动，可直接浏览整页时间线',
      'stage.full': '完全展开',
      'stage.restore': '恢复高度',
      'stage.context': '上下文',
      'stage.used': '上下文窗口已用 {used} tokens',
      'stage.previous': '上次上报',
      'stage.total': '累计 {total} tokens',
      'scope.sandbox': '只读 · 沙箱',
      'scope.agreed': '只读 · 约定',
      'scope.workspace': '整个工作目录',
      'scope.paths': '写入 {count} 处',
      'scope.depends': '依赖 {count}',
      'scope.from': '引用结论 {count}',
      'scope.notes': '引用资料 {count}',
      'scope.board': '资料板 {count}',
      'scope.boardTip': '父会话资料总数：{count}',
      'scope.key': '发布键',
      'scope.reports': '报告 {count}',
      'scope.blocked': '正在等待：{tasks}',
      'composer.routed': '本轮实际：{actual} · 下轮沿用：{next}',
      'composer.empty': '请输入文字或添加附件。',
      'file.add': '添加附件',
      'file.drop': '松开添加附件',
      'file.remove': '移除 {name}',
      'file.large': '{name} 超过 20 MiB。',
      'file.limit': '无法添加 {name}，每次最多 10 个附件。',
      'file.uploading': '上传中…',
      'file.error': '上传失败',
      'file.wait': '请等待上传完成，或重试、移除失败的附件。',
      'file.ready': '已上传',
      'media.images': '查看图片 · {count}',
      'media.preview': '预览 {name}',
      'media.unavailable': '源文件不可用',
      'media.failed': '无法读取图片，文件可能已更改或移走',
      'media.prev': '上一张',
      'media.next': '下一张',
      'media.in': '放大',
      'media.out': '缩小',
      'media.fit': '适应窗口',
      'media.actual': '原始尺寸（100%）',
      'media.path': '复制路径',
      'kind.report': '分析报告',
      'report.view': '查看报告',
      'report.failed': '报告不可用，文件可能已更改或移走。',
      'work.start': '正在启动 Codex…',
      'work.think': '正在思考…',
      'work.command': '正在执行命令…',
      'work.image': '正在查看图片…',
      'work.reply': '正在生成回复…',
      'work.compact': '正在整理上下文…',
      'work.busy': 'Codex 正在工作中…',
      'work.quiet': '运行中 · {minutes} 分钟无新进展',
      'work.offline': '连接中断，正在重连',
      'app.title': 'agy召唤符 · Codex 调度台',
      'app.brand': 'agy召唤符',
      'app.tagline': '以此符召唤来自 Codex 的灵体们，为你而战',
      'common.close': '关闭',
      'common.back': '返回',
      'common.cancel': '取消',
      'common.retry': '重试',
      'common.refresh': '刷新',
      'common.clear': '清除',
      'common.copy': '复制',
      'common.edit': '编辑',
      'common.delete': '删除',
      'common.save': '保存',
      'common.submit': '提交',
      'common.submitting': '提交中…',
      'common.none': '无',
      'common.unknown': '—',
      'common.collapse': '收起',
      'common.expand': '展开',
      'common.optional': '（选填）',
      'common.loading': '正在读取…',
      'common.requestFailed': '请求失败',
      'common.noOutput': '暂无输出',
      'common.noProject': '无项目',
      'common.selectOption': '请选择',
      'common.noMatchOption': '没有匹配的选项',
      'common.searchOptions': '搜索选项…',
      'common.searchField': '搜索{label}',
      'common.actionMenu': '操作菜单',
      'common.copied': '{label}已复制',
      'common.copyFailed': '未能复制{label}',
      'common.copyLabel': '复制{label}',

      'topbar.quotaAria': '账户额度',
      'topbar.settingsAria': '调度设置',
      'topbar.reconnecting': '重连中',
      'topbar.connected': '已连接',
      'topbar.connecting': '连接中',
      'topbar.codexOffline': 'Codex 离线',
      'topbar.codexError': 'Codex 异常',
      'topbar.codexIdleTip': 'Codex 待命',
      'topbar.codexConnectedTip': 'Codex 已连接',
      'topbar.codexConnectingTip': '正在连接 Codex',
      'topbar.bridgeConnectedTip': '面板桥接已连接',
      'topbar.bridgeDisconnectedTip': '面板桥接已断开，正在重连',

      'quota.title': '账户额度',
      'quota.weeklyShort': '周',
      'quota.fiveHourShort': '5h',
      'quota.remainTag': ' 剩',
      'quota.weeklyFull': '7 天周额度',
      'quota.fiveHourFull': '5 小时额度',
      'quota.remainPrefix': '剩余 ',
      'quota.level.good': '充足',
      'quota.level.low': '偏低',
      'quota.level.critical': '紧张',
      'quota.level.unknown': '未提供',
      'quota.resetAfter': '{remaining}后重置 · {at}',
      'quota.unavailable': '额度暂不可用',
      'quota.empty': '暂无额度信息',
      'quota.loading': '额度获取中',
      'quota.weeklyOnlyFree': '仅返回 7 天周窗口，无 5 小时独立限额。',
      'quota.weeklyOnlyGeneral': '本次服务端仅返回周额度，未返回 5 小时窗口。',
      'quota.resetCredits': '含 {count} 次免费额度重置权益',
      'quota.refreshFailed': '刷新失败 · ',
      'quota.updatedAt': '更新于 {time}',
      'quota.manualRefreshFailed': '未能手动刷新：{error}',

      'current.label': '当前',
      'current.title': '当前对话',
      'current.taskCount': '{count} 个任务',
      'current.noTasks': '尚无任务',
      'current.dispatch': '派任务',
      'current.dispatchFirst': '派第一单',
      'current.dispatchTip': '在当前对话派发新任务',
      'current.status.no_conversation': '请先在当前对话发送消息，再派发任务。',
      'current.status.unverified': '正在等待反重力确认当前对话…',
      'current.status.workspace_pending': '正在读取当前对话的工作目录…',
      'current.status.subagent': '当前为子代理会话，请回到父会话派任务。',

      'overview.aria': '活跃任务总览',
      'overview.running': '{count} 进行中',
      'overview.queued': '{count} 排队',
      'overview.blocked': '{count} 等依赖',
      'overview.waiting': '{count} 待处理',
      'overview.quiet': '{count} 久无新动态',
      'overview.jumpWaiting': '处理待办',
      'overview.jumpWaitingTip': '跳转到下一个需要你回复或审批的任务',
      'overview.stopSession': '全部停止',
      'overview.stopSessionTip': '停止当前会话下所有活跃任务',

      'directory.aria': '会话目录',
      'directory.title': '历史目录',
      'directory.parentCount': '{count} 个会话',
      'directory.searchPlaceholder': '搜索项目、会话或任务',
      'directory.searchAria': '搜索项目、会话或任务',
      'directory.clearSearch': '清空搜索',
      'directory.foldAll': '全部折叠',
      'directory.expandAll': '全部展开',
      'directory.tabsAria': '视图筛选',
      'directory.tab.all': '全部',
      'directory.tab.active': '活跃',
      'directory.tab.waiting': '待处理',
      'directory.sortLabel': '排序',
      'directory.sort.lastActivity': '最近活跃',
      'directory.sort.createdAt': '创建时间',
      'directory.sort.status': '待处理优先',
      'directory.sort.oldestActivity': '最早活动',
      'directory.dateLabel': '日期',
      'directory.dateFilterAria': '日期筛选',
      'directory.date.all': '全部日期',
      'directory.date.today': '今天',
      'directory.date.7d': '近 7 天',
      'directory.date.30d': '近 30 天',
      'directory.date.custom': '自定义',
      'directory.dateFromAria': '开始日期',
      'directory.dateToAria': '结束日期',
      'directory.dateRangeTo': '至',
      'directory.dateRangeInvalid': '开始日期不能晚于结束日期',
      'directory.treeAria': '项目与会话',
      'directory.waitingBadge': '{count} 待办',
      'directory.showMoreParents': '显示更多（还有 {count} 个会话）',
      'directory.showMoreTasks': '显示更多任务（还有 {count} 个）',
      'directory.emptyFiltered': '没有匹配的会话',
      'directory.clearFilters': '清除筛选',
      'directory.emptyNoHistory': '已派任务或有协作资料的会话会出现在这里。',
      'directory.titleSource.antigravity': '反重力已同步',
      'directory.titleSource.user_input': '首条输入',
      'directory.titleSource.fallback': '会话 ID',
      'directory.titleSource.default': '会话名称',
      'directory.locateTip': '{title}\n{source} · 定位词：{locate}',

      'menu.dispatchNew': '派发新任务',
      'menu.copyLocate': '复制会话定位词',
      'menu.syncTitles': '同步会话标题',
      'menu.manageContext': '管理协作资料',
      'menu.foldTasks': '折叠子任务',
      'menu.expandTasks': '展开子任务',
      'menu.stopSessionTasks': '停止本会话活跃任务',
      'menu.viewTask': '查看任务详情',
      'menu.copyTaskId': '复制任务 ID',
      'menu.redispatchTask': '复制参数重派',
      'menu.stopTask': '停止任务',
      'menu.taskIdCopied': '任务 ID 已复制',
      'menu.taskIdCopyFailed': '未能复制任务 ID',

      'status.queued': '排队中',
      'status.waitingDeps': '等依赖',
      'status.running': '进行中',
      'status.waiting': '待回复',
      'status.approval': '待审批',
      'status.stopping': '正在停止',
      'status.completed': '已完成',
      'status.failed': '失败',
      'status.interrupted': '已中断',
      'status.cancelled': '已取消',
      'status.done': '已完成',
      'status.success': '成功',
      'status.declined': '已拒绝',
      'status.executing': '执行中',
      'status.ended': '已结束',

      'kind.user': '任务指令',
      'kind.message': 'Codex 回复',
      'kind.tool': '工具调用',
      'kind.plan': '执行计划',
      'kind.progress': '进度更新',
      'kind.commentary': '进展',
      'kind.reasoning': '思考摘要',
      'kind.compaction': '压缩上下文',
      'kind.question': '需要回复',
      'kind.error': '出错',

      'eventTitle.taskPlan': '任务计划',
      'eventTitle.retry': 'Codex 正在重试',
      'eventTitle.connectorInput': '连接器需要额外输入',
      'eventTitle.workPlan': '工作计划',
      'eventTitle.runCommand': '运行命令',
      'eventTitle.fileChange': '修改文件',
      'eventTitle.askHost': '询问反重力',
      'eventTitle.webSearch': '搜索网页',
      'eventTitle.toolResult': '工具结果',
      'eventTitle.subagentActivity': '子代理活动',
      'eventTitle.collabTool': '协作工具',
      'eventTitle.stopFailed': '停止失败',
      'eventTitle.publishFailed': '自动发布未完成',
      'eventTitle.execFailed': '执行失败',
      'eventTitle.taskStatus': '任务状态',
      'eventTitle.prompt': '任务说明',
      'eventTitle.promptWith': '任务说明 · {title}',
      'eventTitle.followup': '继续任务',
      'eventTitle.userReply': '你的答复',
      'eventTitle.hostReply': '反重力答复',
      'eventTitle.approvalResult': '审批结果',

      'permission.danger-full-access': '完整权限',
      'permission.workspace-write': '工作区可写',
      'permission.read-only': '只读',
      'permission.help.read-only': '只读取项目，适合分析和审阅。',
      'permission.help.workspace-write': '可修改工作区；超出范围的操作可能需要你确认。',
      'permission.help.danger-full-access': '可在本机读取、修改文件并执行命令。只对你信任的任务使用。',

      'effort.minimal': '最低',
      'effort.low': '低',
      'effort.medium': '中',
      'effort.high': '高',
      'effort.xhigh': '很高',
      'effort.max': '最高',
      'effort.ultra': '极高',

      // 按轮协作：协议值只用于索引，不把翻译后的文字回传给后端。
      'overview.review': '{count} 待验收',
      'status.review_pending': '待验收',
      'status.dependency_review': '等验收',
      'status.scope_conflict': '等范围',
      'status.concurrency': '等空位',
      'status.dependency': '等依赖',
      'waiting.dependency_review': '前置任务正在等待主脑验收。',
      'waiting.scope_conflict': '其他任务正在修改同一范围，释放后自动启动。',
      'waiting.concurrency': '并发已满，正在等待空位。',
      'waiting.dependency': '等待前置任务交付最新结果。',
      'review.banner': '等待主脑独立验收',
      'review.hint': '主脑核验本轮结果后，将批准交付或在原线程打回返工。',
      'review.approved': '验收通过',
      'review.changes_requested': '返工',
      'review.required': '需主脑验收',
      'eventTitle.steer': '实时纠偏',
      'eventTitle.review_approved': '主脑验收通过',
      'eventTitle.review_rejected': '主脑打回返工',
      'eventTitle.goal': '持久目标',
      'delivery.sending': '发送中',
      'delivery.accepted': '已接收',
      'delivery.unknown': '送达状态未知，未自动重发',
      'runtime.modelDefault': '默认模型',
      'runtime.turn': '第 {number} 轮',
      'runtime.scope': '写入范围',
      'runtime.effort': '推理 · {value}',
      'effort.persistent': '持久模式',
      'tier.default': '标准',
      'tier.fast': 'Fast',
      'tier.ultrafast': 'Ultra Fast',
      'settings.serviceTier': '速度档位',
      'dispatch.writePaths': '写入范围（可选）',
      'dispatch.scopeHint': '每行一个文件或目录。写任务留空时锁定整个工作目录。',
      'dispatch.requireReview': '交付前由主脑独立验收',
      'dispatch.reviewHint': '验收通过后才会发布结果并解锁下游任务。',
      'goal.active': '进行中',
      'goal.paused': '已暂停',
      'goal.blocked': '受阻',
      'goal.completed': '已达成',
      'goal.cleared': '已清除',
      'goal.failed': '未达成',
      'goal.cancelled': '已取消',
      'goal.budgetLimited': '预算已用尽',
      'goal.usageLimited': '用量已达上限',
      'goal.tokens': '已用 {value} Token',
      'goal.budget': '{value} / {budget} Token',
      'evidence.title': '本轮证据',
      'evidence.history': '历史证据',
      'evidence.turn': '查看轮次',
      'evidence.files': '文件变更',
      'evidence.commands': '执行命令',
      'evidence.fileCount': '文件 {count}',
      'evidence.declinedFileCount': '拒绝 {count}',
      'evidence.commandCount': '命令 {count}',
      'evidence.failedCommandCount': '失败 {count}',
      'evidence.scopeDeviationCount': '范围偏离 {count}',
      'evidence.diff': '统一 Diff',
      'evidence.truncated': 'Diff 已截断，仅保留前 {size}。',
      'evidence.coverage': '仅含 Codex 上报的记录。命令直接改盘可能没有 Diff，请同时核对文件与 Git。',
      'evidence.legacy': '旧版仅保留时间线。',
      'evidence.exitCode': '退出码 {value}',
      'evidence.loading': '正在读取证据…',
      'evidence.empty': '暂无记录',
      'evidence.changed': '本轮有更新，请刷新证据。',
      'evidence.add': '新增',
      'evidence.update': '修改',
      'evidence.delete': '删除',
      'evidence.move': '移动',
      'evidence.applied': '已应用',
      'evidence.declined': '已拒绝',
      'evidence.failed': '失败',
      'composer.steer': '实时纠偏',
      'composer.steerExtra': '补充实时纠偏',
      'composer.steerHint': '纠偏不会代替回答或人工审批。',
      'composer.steerSend': '发送纠偏',
      'composer.steerPlaceholder': '补充要求或纠偏…',
      'composer.steerStarting': '本轮正在启动，取得轮次 ID 后即可纠偏。',
      'composer.steerStopping': '任务正在停止，无法发送纠偏。',
      'composer.steerStale': '轮次已变更，请核对当前任务。',
      'composer.steerInactive': '仅运行中或等待答复的任务可实时纠偏。',
      'composer.next': '下次续聊',
      'composer.keep': '沿用当前',
      'composer.default': '默认',
      'composer.speed': '速度',
      'composer.effort': '推理',
      'error.noTurn': '该轮任务尚未启动或轮次不存在。',
      'error.noEvidence': '未找到该轮证据，记录可能缺失或损坏。',

      'stage.back': '返回目录',
      'stage.backShort': '返回',
      'stage.backAria': '返回会话目录',
      'stage.workbench': '工作台',
      'stage.sessionDetail': '会话详情',
      'stage.toBottom': '↓ 回到底部',
      'stage.selectTaskHint': '从目录选择一个子任务，或在会话下派发任务。',
      'stage.emptyDetailHint': '任务详情将在这里显示。',
      'stage.contextBoard': '协作资料',
      'stage.runtimeInfo': '运行信息',
      'stage.noRuntimeParams': '尚无运行参数',
      'stage.contextUsage': '上下文窗口占用 {used} / {limit} tokens',
      'stage.contextUsageAria': '上下文占用',
      'stage.taskSummary': '任务摘要',
      'stage.timeline': '执行时间线',
      'stage.stop': '停止',
      'stage.stopping': '正在停止…',
      'stage.copyLocate': '复制定位词',
      'stage.dispatchSibling': '+ 同会话派发',
      'stage.redispatch': '重派',
      'stage.redispatchTip': '复制本任务参数打开新派单弹窗',
      'stage.loadingTimeline': '正在读取执行记录…',
      'stage.queuedHint': '任务已进入队列，等待调度槽位。',
      'stage.waitingDepsHint': '正在等待前置依赖任务完成。',
      'stage.waitingTimeline': '等待执行记录。',
      'stage.loadOlder': '加载更早记录',
      'stage.promptBodyAria': '任务说明正文',
      'stage.promptLabel': '任务说明',
      'stage.replyLabel': '回复内容',
      'stage.fullCommand': '完整命令',
      'stage.outputResult': '输出结果',
      'stage.notFilled': '未填写',
      'stage.turnTotal': '本轮 {turn} · 累计 {total}',
      'stage.quietHint': '已静默 {duration}',
      'stage.quietTip': '该任务已有 {duration} 未产生新事件（仅提示，不会自动中断）',
      'stage.stepRunning': '正在执行：{caption}',
      'stage.stepDone': '已执行 {count} 项操作（{mix}）',
      'stage.stepTools': '{count} 次命令',
      'stage.stepThoughts': '{count} 次思考摘要',
      'stage.stepCompactions': '{count} 次压缩上下文',
      'stage.stepStatRunning': '（已完成 {completed} 项 · {elapsed}）',
      'stage.stepStatDone': ' · {elapsed}',
      'stage.tagDepends': '依赖：{title}',
      'stage.tagDependsCount': '依赖 {count} 项',
      'stage.tagContextCount': '引用 {count} 份资料',
      'stage.tagFromTask': '引用结论：{title}',
      'stage.tagFromTaskCount': '引用 {count} 项任务结论',
      'stage.tagPublish': '发布到 {key}',
      'stage.jumpTaskTip': '点击跳转到任务：{title}',

      'welcome.readyTitle': '从反重力派出第一个任务',
      'welcome.loadingTitle': '正在读取会话',
      'welcome.connectingTitle': '正在连接调度台',
      'welcome.readyBody': '在反重力的对话里说明要交给 Codex 的工作。派发后，这里会显示任务进度、工具调用和回复。',
      'welcome.loadingBody': '面板会显示当前会话及已保存的历史。',
      'welcome.connectingBody': '如果长时间未连接，在反重力的工具列表中检查 agy召唤符 是否已启用。',
      'welcome.copySample': '复制示例指令',
      'welcome.samplePrompt': '使用 agy召唤符 把这个任务派给 Codex：只读分析当前项目，并用三句话说明它的用途。',
      'welcome.sampleCopied': '已复制，可粘贴到反重力对话',
      'welcome.sampleDialogTitle': '示例指令',

      'md.plainText': '纯文本',
      'md.imageRef': '图片：{alt}',
      'md.unnamedImage': '未命名',
      'md.copyPathAria': '复制路径：{path}',
      'md.codeAria': '{lang} 代码',
      'md.copyCode': '复制代码',
      'md.tableAria': '数据表格',
      'md.taskDone': '已完成',
      'md.taskTodo': '未完成',
      'md.linkCopied': '链接已复制，可在浏览器中粘贴打开',
      'md.linkCopyFailed': '无法复制，请右键链接复制地址',
      'md.codeCopied': '代码已复制',
      'md.codeCopyFailed': '未能复制代码',
      'md.pathCopied': '路径已复制',
      'md.pathCopyFailed': '未能复制路径',

      'composer.submitReply': '提交回复',
      'composer.continueTask': '继续任务',
      'composer.approvalTitle': '需要你确认权限',
      'composer.questionTitle': 'Codex 正在等回复',
      'composer.approval.accept': '允许',
      'composer.approval.decline': '拒绝',
      'composer.approval.cancel': '取消',
      'composer.approval.acceptForSession': '在本会话允许',
      'composer.customAnswerAria': '自定义回答：{question}',
      'composer.otherAnswerPlaceholder': '或输入其他回答',
      'composer.inputAnswerPlaceholder': '输入回答',
      'composer.answerRequired': '请回答：{question}',
      'composer.replyPlaceholder': '写下给 Codex 的回答…',
      'composer.yourReply': '你的答复',
      'composer.followupPlaceholder': '下一条指令…',
      'composer.followupLabel': '续聊',
      'composer.ctrlEnterHint': 'Ctrl + Enter 发送',
      'composer.submitted': '已提交给 Codex',

      'dispatch.dialogTitle': '派发 Codex 任务',
      'dispatch.redispatchTitle': '复制参数重派任务',
      'dispatch.currentParent': '当前对话：{title}',
      'dispatch.parent': '父会话：{title}',
      'dispatch.titleLabel': '任务标题（选填）',
      'dispatch.titlePlaceholder': '留空时由任务说明生成',
      'dispatch.promptLabel': '任务说明',
      'dispatch.promptPlaceholder': '说明需要 Codex 完成的工作，以及你期望的结果…',
      'dispatch.workspaceLabel': '本次任务的工作目录',
      'dispatch.workspacePlaceholder': '请选择目录',
      'dispatch.taskSettings': '本次任务设置',
      'dispatch.collabSection': '协作与依赖（按需）',
      'dispatch.fromTasks': '引用已完成任务的结论',
      'dispatch.noCompletedTasks': '没有已完成的任务',
      'dispatch.dependsOn': '等待前置任务完成',
      'dispatch.noEligibleTasks': '没有可选的前置任务',
      'dispatch.publishKeyLabel': '完成后发布到资料键',
      'dispatch.publishKeyPlaceholder': '例如 api-spec',
      'dispatch.publishKeyHint': '成功后将最终回复发布到同会话资料板。',
      'dispatch.loadingContexts': '正在读取协作资料…',
      'dispatch.selectContexts': '引用协作资料',
      'dispatch.noContexts': '本会话还没有资料',
      'dispatch.retryContexts': '重试读取资料',
      'dispatch.submit': '派发给 Codex',
      'dispatch.parentSwitched': '当前对话已切换，请重新打开派发窗口。',
      'dispatch.success': '任务已派发',

      'context.boardTitle': '协作资料板',
      'context.create': '新建资料',
      'context.count': '{count} 条资料',
      'context.keyPrefix': '键：{key}',
      'context.bodyLabel': '资料正文',
      'context.deleteTitle': '删除这份资料？',
      'context.deleteConfirm': '确认删除',
      'context.deleted': '资料已删除',
      'context.notFound': '资料已不存在',
      'context.empty': '暂无资料。可把决定、说明或任务结论存到这里。',
      'context.editTitle': '编辑资料',
      'context.legacyHint': '这条旧资料没有键。另存为新资料可保留原条目和已有任务的引用。',
      'context.titleLabel': '资料标题',
      'context.kindLabel': '资料类型',
      'context.keyLabel': '资料键',
      'context.keyHintEdit': '编辑时保留原键和资料 ID。',
      'context.keyHintNew': '留空会自动分配一个键，之后可以原地更新。',
      'context.saveAsNew': '另存新资料',
      'context.save': '保存资料',
      'context.duplicateKey': '此资料键已存在，请修改对应资料或使用其他键。',
      'context.saved': '资料已保存',
      'context.loading': '正在读取资料…',
      'context.loadFailed': '读取失败',
      'context.sourceTask': '来源任务',
      'context.kind.note': '笔记',
      'context.kind.decision': '决策',
      'context.kind.artifact': '产物',
      'context.kind.task_summary': '任务结论',
      'context.kind.file_ref': '文件引用',

      'cancel.title': '停止「{title}」？',
      'cancel.fallbackTitle': '当前任务',
      'cancel.queuedDesc': '这条任务将从队列移除，历史仍会保留。',
      'cancel.liveDesc': '将停止本轮执行。已经完成的操作不会撤销，稍后可以继续这个会话。',
      'cancel.confirm': '停止任务',
      'cancel.submitted': '已提交停止请求',
      'cancel.batchTitle': '停止本会话全部 {count} 个活跃任务？',
      'cancel.batchDesc': '将逐项取消排队任务并停止正在运行的轮次。已完成的操作不会撤销。',
      'cancel.batchConfirm': '全部停止',
      'cancel.batchDone': '已提交 {count} 个停止请求',
      'cancel.batchPartial': '已提交 {ok} 个停止请求，{failed} 个失败',

      'settings.back': '返回工作台',
      'settings.title': '设置中心',
      'settings.tabsAria': '设置分类',
      'settings.tab.codex': 'Codex',
      'settings.tab.connection': '连接与诊断',
      'settings.tab.interface': '界面与目录',
      'settings.tab.collaboration': '协作与关于',
      'settings.sessionId': '会话 ID',
      'settings.defaultModel': '默认模型',
      'settings.model': '模型',
      'settings.effort': '推理强度',
      'settings.permission': '访问权限',
      'settings.effortDefault': '模型默认',
      'settings.modelDefault': 'Codex 默认模型',
      'settings.customSet': '{value}（已设置）',
      'settings.defaultsGroup': '派发默认值',
      'settings.defaultsHint': '新任务默认采用这些设置，派发时可单独调整。',
      'settings.limitsGroup': '调度与等待',
      'settings.limitsHint': '降低并发上限不会中断已运行的任务。',
      'settings.concurrency': '同时运行任务数',
      'settings.waitCap': '默认等待检查上限（秒）',
      'settings.waitPreset': '{minutes} 分',
      'settings.waitHint': '超过此时间会先返回检查结果，Codex 仍可继续执行。',
      'settings.save': '保存设置',
      'settings.noChanges': '没有需要保存的更改',
      'settings.saved': '已保存调度设置',
      'settings.capabilities': 'Codex 能力清单',
      'settings.cap.skills': '技能',
      'settings.cap.plugins': '插件',
      'settings.cap.tools': 'MCP 工具',
      'settings.cap.none': '尚未列出',

      'diag.result': '{label}：{error}',
      'diag.bridge': '面板桥接',
      'diag.state': '状态',
      'diag.hostMode': '宿主模式',
      'diag.notReported': '未上报',
      'diag.daemon': '本机调度器',
      'diag.pid': '进程 PID',
      'diag.uptime': '运行时长',
      'diag.version': '版本',
      'diag.normal': '正常',
      'diag.lastNormal': '上次正常',
      'diag.unavailable': '未取得状态',
      'diag.codex': 'Codex 服务',
      'diag.binary': '二进制路径',
      'diag.kind': '类型',
      'diag.kind.store': 'Windows 商店版',
      'diag.kind.standalone': '独立发行版',
      'diag.kind.custom': '自定义路径',
      'diag.retries': '重连次数',
      'diag.lastError': '最近错误',
      'diag.sandbox': '沙箱提示',
      'diag.sandboxStoreHint': 'Windows 商店版受应用沙箱限制；若本机访问受阻，可改用独立发行版。',
      'diag.titles': '反重力标题同步',
      'diag.endpoint': '端点发现',
      'diag.endpointFound': '已发现',
      'diag.endpointMissing': '未发现',
      'diag.endpointUnchecked': '未检查',
      'diag.syncState': '同步状态',
      'diag.syncNotTried': '尚未尝试',
      'diag.syncOk': '可用',
      'diag.syncFailed': '失败',
      'diag.lastSync': '最近同步',
      'diag.errorInfo': '错误信息',
      'diag.reconnectCodex': '立即重连 Codex',
      'diag.reconnectResult': '重连结果',
      'diag.healthCheck': '健康检测',
      'diag.healthOk': '健康检测：Codex 已连接',
      'diag.healthResult': '健康检测结果',
      'diag.refreshQuota': '刷新额度',
      'diag.quotaRefreshed': '额度已刷新',
      'diag.quotaRefreshFailed': '额度未刷新：{error}',
      'diag.quotaNotFetched': '未取得最新额度',
      'diag.reconnectBridge': '重新连接面板',
      'diag.bridgeReconnected': '面板已重新连接',
      'diag.bridgeStillOffline': '面板仍未连接，将继续自动重试',
      'diag.syncAllTitles': '同步全部标题',
      'diag.normalReconnectHint': '普通重连优先保留正在运行的任务。',
      'diag.forceRestart': '强制重启 Codex',
      'diag.forceRestartTitle': '强制重启 Codex？',
      'diag.forceRestartDesc': '这会中断正在运行或等待回复的轮次，不会自动重放。已排队的任务将在握手完成后继续调度。',
      'diag.forceRestartConfirm': '确认强制重启',
      'diag.restarted': '已重启 Codex',
      'diag.restartResult': '重启结果',
      'diag.codexStatusUnknown': '未取得 Codex 状态',
      'diag.titleSyncFailed': '未能同步会话标题',
      'diag.titleSyncUnchanged': '尚未取得已命名标题，保留当前名称',
      'diag.titleSyncDone': '标题同步检查已完成',

      'iface.directoryGroup': '目录与时间线',
      'iface.appearanceGroup': '阅读外观',
      'iface.appearanceHint': '更改会立即应用到整个面板。',
      'iface.language': '显示语言',
      'iface.language.auto': '跟随系统（{resolved}）',
      'iface.language.zh-CN': '简体中文',
      'iface.language.en': 'English',
      'iface.language.ja': '日本語',
      'iface.pageSize': '每项目默认显示会话数',
      'iface.pageSize.5': '5 个',
      'iface.pageSize.10': '10 个',
      'iface.pageSize.20': '20 个',
      'iface.pageSize.0': '全部',
      'iface.density': '界面密度',
      'iface.density.comfortable': '标准',
      'iface.density.compact': '紧凑',
      'iface.fontScale': '字号缩放',
      'iface.fontScale.sm': '小',
      'iface.fontScale.md': '标准',
      'iface.fontScale.lg': '大',
      'iface.collapseSteps': '默认折叠过程步骤',
      'iface.collapseStepsHint': '把连续命令和思考摘要合并成一行。',
      'iface.prefsSaveFailed': '界面偏好尚未保存：{error}',

      'about.aria': '关于 agy召唤符',
      'about.author': '朝禊ASOGI',
      'about.github': 'GitHub 仓库',
      'about.updateGroup': '版本与更新',
      'about.checkUpdate': '检查更新',
      'about.checking': '检查中…',
      'about.checkingRepo': '正在检查 Git 仓库…',
      'about.installUpdate': '立即增量更新',
      'about.installing': '更新中…',
      'about.lastChecked': '上次检查：',
      'about.neverChecked': '尚无记录',
      'about.checkFailed': '未能检查更新：{error}',
      'about.installFailed': '未能安装更新：{error}',
      'about.rewardTitle': '微信赞赏',
      'about.rewardDesc': '如果 agy召唤符 帮到了你，欢迎微信扫码赞赏支持作者。',
      'about.rewardAlt': '朝禊ASOGI 微信赞赏码',
      'about.collabGroup': '同会话协作',
      'about.sharedContext': '自动启用 Codex 协作工具',
      'about.sharedContextHint': '开启后，首个任务也能在同会话发布资料。关闭后，你仍可管理资料，派单时也可显式引用。',
      'about.sharedContextOn': '已开启同会话协作',
      'about.sharedContextOff': '已关闭自动启用协作工具',
      'about.shortcutsGroup': '快捷操作',
      'about.shortcut.menuKey': '右键 / Shift+F10',
      'about.shortcut.menuDesc': '打开会话或任务的操作菜单。',
      'about.shortcut.sendKey': 'Ctrl+Enter',
      'about.shortcut.sendDesc': '发送回复或续聊指令。',
      'about.shortcut.locateKey': 'Ctrl+K',
      'about.shortcut.locateDesc': '在反重力粘贴已复制的会话定位词。',

      'update.not_checked': '尚未检查更新',
      'update.up_to_date': '当前已是最新版本',
      'update.update_available': '发现可用更新',
      'update.updating': '正在安装更新…',
      'update.updated_pending_reload': '更新已安装，请重启或重载 Antigravity 生效',
      'update.access_required': '无法访问 Git 仓库，请确认当前 Git 身份有读取权限',
      'update.offline': '暂时离线，无法检查更新',
      'update.timeout': '连接 Git 仓库超时，请稍后重试',
      'update.git_unavailable': '未找到 Git，无法检查更新',
      'update.ref_missing': '更新来源中没有配置的 Git 引用',
      'update.busy': '正在检查或安装更新，请稍后再试',
      'update.error': '暂时无法获取更新，请稍后重试',
      'update.badgeAvailable': '有更新',
      'update.badgeAvailableTip': '有更新，查看版本与更新',
      'update.badgeReload': '待重启',
      'update.badgeReloadTip': '更新待重启，查看版本与更新',

      'time.justNow': '刚刚',
      'time.minutesAgo': '{count} 分钟前',
      'time.todayAt': '今天 {time}',
      'time.sec': '{s} 秒',
      'time.minSec': '{m} 分 {s} 秒',
      'time.hourMinSec': '{h} 小时 {m} 分 {s} 秒',
      'time.resetDayHour': '{d} 天 {h} 小时',
      'time.resetHourMin': '{h} 小时 {m} 分钟',
      'time.resetMin': '{m} 分钟',

      'toast.locateCopied': '定位词已复制，在反重力按 Ctrl+K 粘贴',
      'toast.locateCopyFailed': '未能复制定位词',
      'toast.bridgeMissing': '面板桥未加载，请从反重力重新打开 agy召唤符',
      'error.notReady': '无法确认当前对话，请从该对话重新打开右栏再派发。',
      'error.workspaceUnavailable': '原项目目录已不可用；请在反重力重新打开该项目。',
      'error.staleQuestion': '问题已变更，请查看最新问题再回复。',
      'error.questionHandled': '这个问题已经处理。',
      'error.localChanges': '当前安装含本地改动，请手动安装干净的发布版，避免覆盖改动。',
      'error.panelRequest': '面板请求参数无效。',
      'error.emptyContent': '请填写任务或回复内容。',
      'error.bridgeMissing': '宿主桥未加载，请从反重力重新打开调度台。',
      'error.disconnected': '面板已断开连接，请在重新连接后重试。',
      'error.daemonUnreachable': '本机调度服务未应答。',
    },

    en: {
      'iface.position': 'Open conversations at',
      'iface.position.latest': 'Latest message (bottom)',
      'iface.position.top': 'Beginning (top)',
      'iface.taskList': 'Task list details',
      'iface.modelName': 'Model name',
      'nav.top': 'Back to top',
      'nav.latest': 'Jump to latest',
      'nav.unread': 'New messages. Jump to latest',
      'nav.scrollRail': 'Scroll here to move through the whole timeline',
      'stage.full': 'Show in full',
      'stage.restore': 'Restore height',
      'stage.context': 'Context',
      'stage.used': 'Context window: {used} tokens used',
      'stage.previous': 'Last reported',
      'stage.total': '{total} tokens in total',
      'scope.sandbox': 'Read-only · Sandbox',
      'scope.agreed': 'Read-only · By agreement',
      'scope.workspace': 'Entire workspace',
      'scope.paths': 'Write targets: {count}',
      'scope.depends': 'Dependencies: {count}',
      'scope.from': 'Results: {count}',
      'scope.notes': 'Notes used: {count}',
      'scope.board': 'Board: {count}',
      'scope.boardTip': 'All notes in this chat: {count}',
      'scope.key': 'Publish key',
      'scope.reports': 'Reports: {count}',
      'scope.blocked': 'Waiting for: {tasks}',
      'composer.routed': 'This turn: {actual} · Next turn inherits: {next}',
      'composer.empty': 'Enter a message or add an attachment.',
      'file.add': 'Add attachments',
      'file.drop': 'Drop to attach',
      'file.remove': 'Remove {name}',
      'file.large': '{name} exceeds 20 MiB.',
      'file.limit': 'Cannot add {name}. Limit: 10 attachments.',
      'file.uploading': 'Uploading…',
      'file.error': 'Upload failed',
      'file.wait': 'Wait for uploads, or retry or remove failed files.',
      'file.ready': 'Uploaded',
      'media.images': 'Image preview · {count}',
      'media.preview': 'Preview {name}',
      'media.unavailable': 'Source unavailable',
      'media.failed': 'Cannot load image. It may have changed or moved.',
      'media.prev': 'Previous image',
      'media.next': 'Next image',
      'media.in': 'Zoom in',
      'media.out': 'Zoom out',
      'media.fit': 'Fit to window',
      'media.actual': 'Actual size (100%)',
      'media.path': 'Copy path',
      'kind.report': 'Analysis report',
      'report.view': 'View report',
      'report.failed': 'Report unavailable. It may have changed or moved.',
      'work.start': 'Starting Codex…',
      'work.think': 'Thinking…',
      'work.command': 'Running a command…',
      'work.image': 'Viewing images…',
      'work.reply': 'Writing a reply…',
      'work.compact': 'Compacting context…',
      'work.busy': 'Codex is working…',
      'work.quiet': 'Running · No updates for {minutes} min',
      'work.offline': 'Disconnected. Reconnecting…',
      'app.title': 'Antigravity Summon HUD · Codex Desk',
      'app.brand': 'Summon HUD',
      'app.tagline': 'Summon Codex spirits from this talisman to work alongside you.',
      'common.close': 'Close',
      'common.back': 'Back',
      'common.cancel': 'Cancel',
      'common.retry': 'Retry',
      'common.refresh': 'Refresh',
      'common.clear': 'Clear',
      'common.copy': 'Copy',
      'common.edit': 'Edit',
      'common.delete': 'Delete',
      'common.save': 'Save',
      'common.submit': 'Submit',
      'common.submitting': 'Submitting…',
      'common.none': 'None',
      'common.unknown': '—',
      'common.collapse': 'Collapse',
      'common.expand': 'Expand',
      'common.optional': ' (optional)',
      'common.loading': 'Loading…',
      'common.requestFailed': 'Request failed',
      'common.noOutput': 'No output',
      'common.noProject': 'No Project',
      'common.selectOption': 'Select…',
      'common.noMatchOption': 'No matching options',
      'common.searchOptions': 'Search options…',
      'common.searchField': 'Search {label}',
      'common.actionMenu': 'Actions',
      'common.copied': '{label} copied',
      'common.copyFailed': 'Failed to copy {label}',
      'common.copyLabel': 'Copy {label}',

      'topbar.quotaAria': 'Account quota',
      'topbar.settingsAria': 'Settings',
      'topbar.reconnecting': 'Reconnecting',
      'topbar.connected': 'Connected',
      'topbar.connecting': 'Connecting',
      'topbar.codexOffline': 'Codex Offline',
      'topbar.codexError': 'Codex Error',
      'topbar.codexIdleTip': 'Codex ready',
      'topbar.codexConnectedTip': 'Codex connected',
      'topbar.codexConnectingTip': 'Connecting to Codex',
      'topbar.bridgeConnectedTip': 'Panel bridge connected',
      'topbar.bridgeDisconnectedTip': 'Panel bridge disconnected, reconnecting',

      'quota.title': 'Account Quota',
      'quota.weeklyShort': '7d',
      'quota.fiveHourShort': '5h',
      'quota.remainTag': ' left',
      'quota.weeklyFull': '7-Day Quota',
      'quota.fiveHourFull': '5-Hour Quota',
      'quota.remainPrefix': 'Left ',
      'quota.level.good': 'Healthy',
      'quota.level.low': 'Low',
      'quota.level.critical': 'Critical',
      'quota.level.unknown': 'Unavailable',
      'quota.resetAfter': 'Resets in {remaining} · {at}',
      'quota.unavailable': 'Quota unavailable',
      'quota.empty': 'No quota info',
      'quota.loading': 'Loading quota',
      'quota.weeklyOnlyFree': 'Only the 7-day window is reported; no separate 5-hour limit.',
      'quota.weeklyOnlyGeneral': 'Server only reported the weekly window this time.',
      'quota.resetCredits': '{count} free quota reset credit(s) available',
      'quota.refreshFailed': 'Refresh failed · ',
      'quota.updatedAt': 'Updated {time}',
      'quota.manualRefreshFailed': 'Manual refresh failed: {error}',

      'current.label': 'Current',
      'current.title': 'Current Chat',
      'current.taskCount': '{count} tasks',
      'current.taskCount.one': '{count} task',
      'current.noTasks': 'No tasks yet',
      'current.dispatch': 'Dispatch',
      'current.dispatchFirst': 'First Task',
      'current.dispatchTip': 'Dispatch a Codex task in the current chat',
      'current.status.no_conversation': 'Send a message in this chat first to dispatch tasks.',
      'current.status.unverified': 'Waiting for Antigravity to verify this chat…',
      'current.status.workspace_pending': 'Reading workspace path for this chat…',
      'current.status.subagent': 'Subagent chat detected; switch to the parent chat to dispatch.',

      'overview.aria': 'Active tasks overview',
      'overview.running': '{count} running',
      'overview.queued': '{count} queued',
      'overview.blocked': '{count} waiting deps',
      'overview.waiting': '{count} needs you',
      'overview.quiet': '{count} quiet',
      'overview.jumpWaiting': 'Next Pending',
      'overview.jumpWaitingTip': 'Jump to the next task awaiting your reply or approval',
      'overview.stopSession': 'Stop All',
      'overview.stopSessionTip': 'Stop all active tasks in this conversation',

      'directory.aria': 'Conversations',
      'directory.title': 'History',
      'directory.parentCount': '{count} chats',
      'directory.parentCount.one': '{count} chat',
      'directory.searchPlaceholder': 'Search projects, chats, or tasks',
      'directory.searchAria': 'Search projects, chats, or tasks',
      'directory.clearSearch': 'Clear search',
      'directory.foldAll': 'Collapse All',
      'directory.expandAll': 'Expand All',
      'directory.tabsAria': 'Filter view',
      'directory.tab.all': 'All',
      'directory.tab.active': 'Active',
      'directory.tab.waiting': 'Pending',
      'directory.sortLabel': 'Sort',
      'directory.sort.lastActivity': 'Recent Activity',
      'directory.sort.createdAt': 'Created',
      'directory.sort.status': 'Pending First',
      'directory.sort.oldestActivity': 'Oldest Activity',
      'directory.dateLabel': 'Date',
      'directory.dateFilterAria': 'Date filter',
      'directory.date.all': 'All Dates',
      'directory.date.today': 'Today',
      'directory.date.7d': 'Last 7 Days',
      'directory.date.30d': 'Last 30 Days',
      'directory.date.custom': 'Custom',
      'directory.dateFromAria': 'Start date',
      'directory.dateToAria': 'End date',
      'directory.dateRangeTo': 'to',
      'directory.dateRangeInvalid': 'Start date cannot be later than end date',
      'directory.treeAria': 'Projects and conversations',
      'directory.waitingBadge': '{count} pending',
      'directory.showMoreParents': 'Show more ({count} more chats)',
      'directory.showMoreTasks': 'Show more tasks ({count} more)',
      'directory.emptyFiltered': 'No matching conversations',
      'directory.clearFilters': 'Clear Filters',
      'directory.emptyNoHistory': 'Chats with dispatched tasks or shared context notes appear here.',
      'directory.titleSource.antigravity': 'Synced from Antigravity',
      'directory.titleSource.user_input': 'First prompt',
      'directory.titleSource.fallback': 'Conversation ID',
      'directory.titleSource.default': 'Conversation title',
      'directory.locateTip': '{title}\n{source} · Locator: {locate}',

      'menu.dispatchNew': 'Dispatch New Task',
      'menu.copyLocate': 'Copy Chat Locator',
      'menu.syncTitles': 'Sync Chat Title',
      'menu.manageContext': 'Shared Context Board',
      'menu.foldTasks': 'Collapse Tasks',
      'menu.expandTasks': 'Expand Tasks',
      'menu.stopSessionTasks': 'Stop Active Tasks in Chat',
      'menu.viewTask': 'View Task Details',
      'menu.copyTaskId': 'Copy Task ID',
      'menu.redispatchTask': 'Duplicate & Re-dispatch',
      'menu.stopTask': 'Stop Task',
      'menu.taskIdCopied': 'Task ID copied',
      'menu.taskIdCopyFailed': 'Failed to copy Task ID',

      'status.queued': 'Queued',
      'status.waitingDeps': 'Waiting Deps',
      'status.running': 'Running',
      'status.waiting': 'Needs Reply',
      'status.approval': 'Approval',
      'status.stopping': 'Stopping',
      'status.completed': 'Completed',
      'status.failed': 'Failed',
      'status.interrupted': 'Interrupted',
      'status.cancelled': 'Cancelled',
      'status.done': 'Done',
      'status.success': 'Success',
      'status.declined': 'Declined',
      'status.executing': 'Running',
      'status.ended': 'Ended',

      'kind.user': 'Prompt',
      'kind.message': 'Codex Reply',
      'kind.tool': 'Tool Call',
      'kind.plan': 'Plan',
      'kind.progress': 'Progress',
      'kind.commentary': 'Progress',
      'kind.reasoning': 'Reasoning',
      'kind.compaction': 'Context Compacted',
      'kind.question': 'Question',
      'kind.error': 'Error',

      'eventTitle.taskPlan': 'Execution plan',
      'eventTitle.retry': 'Codex is retrying',
      'eventTitle.connectorInput': 'Connector needs more input',
      'eventTitle.workPlan': 'Work plan',
      'eventTitle.runCommand': 'Run command',
      'eventTitle.fileChange': 'File changes',
      'eventTitle.askHost': 'Ask Antigravity',
      'eventTitle.webSearch': 'Web search',
      'eventTitle.toolResult': 'Tool result',
      'eventTitle.subagentActivity': 'Subagent activity',
      'eventTitle.collabTool': 'Collaboration tool',
      'eventTitle.stopFailed': 'Could not stop task',
      'eventTitle.publishFailed': 'Automatic publishing failed',
      'eventTitle.execFailed': 'Execution Failed',
      'eventTitle.taskStatus': 'Task Status',
      'eventTitle.prompt': 'Task Prompt',
      'eventTitle.promptWith': 'Task Prompt · {title}',
      'eventTitle.followup': 'Follow-up',
      'eventTitle.userReply': 'Your Reply',
      'eventTitle.hostReply': 'Antigravity Reply',
      'eventTitle.approvalResult': 'Approval Decision',

      'permission.danger-full-access': 'Full Access',
      'permission.workspace-write': 'Workspace Write',
      'permission.read-only': 'Read-Only',
      'permission.help.read-only': 'Reads project files only. Ideal for audits and reviews.',
      'permission.help.workspace-write': 'Edits files in the workspace; out-of-scope actions may require approval.',
      'permission.help.danger-full-access': 'Can read/write local files and run commands freely. Use for trusted tasks only.',

      'effort.minimal': 'Minimal',
      'effort.low': 'Low',
      'effort.medium': 'Medium',
      'effort.high': 'High',
      'effort.xhigh': 'Extra High',
      'effort.max': 'Max',
      'effort.ultra': 'Ultra',

      // 按轮协作：协议值只用于索引，不把翻译后的文字回传给后端。
      'overview.review': '{count} in review',
      'status.review_pending': 'In review',
      'status.dependency_review': 'Awaiting review',
      'status.scope_conflict': 'Write lock',
      'status.concurrency': 'In queue',
      'status.dependency': 'Dependency',
      'waiting.dependency_review': 'Waiting for the lead agent to review a dependency.',
      'waiting.scope_conflict': 'Another task is writing to the same paths. This task will start when they are free.',
      'waiting.concurrency': 'All slots are busy. Waiting for a free slot.',
      'waiting.dependency': 'Waiting for the latest results from dependencies.',
      'review.banner': 'Awaiting independent review by the lead agent',
      'review.hint': 'The lead agent will approve delivery or request changes in this thread.',
      'review.approved': 'Approved',
      'review.changes_requested': 'Changes requested',
      'review.required': 'Review required',
      'eventTitle.steer': 'Live guidance',
      'eventTitle.review_approved': 'Approved by the lead agent',
      'eventTitle.review_rejected': 'Changes requested by the lead agent',
      'eventTitle.goal': 'Persistent goal',
      'delivery.sending': 'Sending',
      'delivery.accepted': 'Accepted',
      'delivery.unknown': 'Delivery unknown. Not resent automatically.',
      'runtime.modelDefault': 'Default model',
      'runtime.turn': 'Turn {number}',
      'runtime.scope': 'Write scope',
      'runtime.effort': 'Reasoning · {value}',
      'effort.persistent': 'Persistent',
      'tier.default': 'Standard',
      'tier.fast': 'Fast',
      'tier.ultrafast': 'Ultra Fast',
      'settings.serviceTier': 'Speed',
      'dispatch.writePaths': 'Write paths (optional)',
      'dispatch.scopeHint': 'One file or folder per line. Leave blank to lock the entire working directory for writes.',
      'dispatch.requireReview': 'Require lead agent review before delivery',
      'dispatch.reviewHint': 'Only approved results are published and released to dependent tasks.',
      'goal.active': 'Active',
      'goal.paused': 'Paused',
      'goal.blocked': 'Blocked',
      'goal.completed': 'Achieved',
      'goal.cleared': 'Cleared',
      'goal.failed': 'Failed',
      'goal.cancelled': 'Cancelled',
      'goal.budgetLimited': 'Budget exhausted',
      'goal.usageLimited': 'Usage limit reached',
      'goal.tokens': '{value} tokens used',
      'goal.budget': '{value} / {budget} tokens',
      'evidence.title': 'Turn evidence',
      'evidence.history': 'Past evidence',
      'evidence.turn': 'View turn',
      'evidence.files': 'File changes',
      'evidence.commands': 'Commands',
      'evidence.fileCount': 'Files {count}',
      'evidence.declinedFileCount': 'Declined {count}',
      'evidence.commandCount': 'Commands {count}',
      'evidence.failedCommandCount': 'Failed {count}',
      'evidence.scopeDeviationCount': 'Outside scope: {count}',
      'evidence.diff': 'Unified diff',
      'evidence.truncated': 'Diff truncated to the first {size}.',
      'evidence.coverage': 'Only changes reported by Codex are shown. Shell edits may not appear in the diff. Check files and Git too.',
      'evidence.legacy': 'Only the timeline is available for this older task.',
      'evidence.exitCode': 'Exit {value}',
      'evidence.loading': 'Loading evidence…',
      'evidence.empty': 'No records',
      'evidence.changed': 'This turn has changed. Refresh the evidence.',
      'evidence.add': 'Added',
      'evidence.update': 'Edited',
      'evidence.delete': 'Deleted',
      'evidence.move': 'Moved',
      'evidence.applied': 'Applied',
      'evidence.declined': 'Declined',
      'evidence.failed': 'Failed',
      'composer.steer': 'Live guidance',
      'composer.steerExtra': 'Add live guidance',
      'composer.steerHint': 'Guidance does not answer a question or grant approval.',
      'composer.steerSend': 'Send guidance',
      'composer.steerPlaceholder': 'Guide Codex…',
      'composer.steerStarting': 'Starting this turn. Guidance will be available once it has an ID.',
      'composer.steerStopping': 'This task is stopping. Guidance is disabled.',
      'composer.steerStale': 'The turn has changed. Check the current task.',
      'composer.steerInactive': 'Guidance is available only while running or awaiting input.',
      'composer.next': 'Next turn',
      'composer.keep': 'Keep current',
      'composer.default': 'Default',
      'composer.speed': 'Speed',
      'composer.effort': 'Reasoning',
      'error.noTurn': 'That turn has not started or does not exist.',
      'error.noEvidence': 'Evidence for this turn is missing or damaged.',

      'stage.back': 'History',
      'stage.backShort': 'Back',
      'stage.backAria': 'Back to conversations',
      'stage.workbench': 'Workbench',
      'stage.sessionDetail': 'Conversation',
      'stage.toBottom': '↓ Latest',
      'stage.selectTaskHint': 'Pick a task from the directory, or dispatch one in this chat.',
      'stage.emptyDetailHint': 'Task details will appear here.',
      'stage.contextBoard': 'Context',
      'stage.runtimeInfo': 'Runtime',
      'stage.noRuntimeParams': 'No runtime parameters yet',
      'stage.contextUsage': 'Context window usage: {used} / {limit} tokens',
      'stage.contextUsageAria': 'Context window usage',
      'stage.taskSummary': 'Summary',
      'stage.timeline': 'Timeline',
      'stage.stop': 'Stop',
      'stage.stopping': 'Stopping…',
      'stage.copyLocate': 'Copy Locator',
      'stage.dispatchSibling': '+ Dispatch Here',
      'stage.redispatch': 'Re-dispatch',
      'stage.redispatchTip': 'Open dispatch form prefilled with this task',
      'stage.loadingTimeline': 'Loading timeline…',
      'stage.queuedHint': 'Task is queued and waiting for a concurrency slot.',
      'stage.waitingDepsHint': 'Waiting for upstream dependency tasks to finish.',
      'stage.waitingTimeline': 'Waiting for execution events.',
      'stage.loadOlder': 'Load earlier events',
      'stage.promptBodyAria': 'Task prompt body',
      'stage.promptLabel': 'Prompt',
      'stage.replyLabel': 'Reply',
      'stage.fullCommand': 'Command',
      'stage.outputResult': 'Output',
      'stage.notFilled': 'Empty',
      'stage.turnTotal': 'Turn {turn} · Total {total}',
      'stage.quietHint': 'Quiet {duration}',
      'stage.quietTip': 'No new events for {duration} (informational only; task is not auto-cancelled)',
      'stage.stepRunning': 'Running: {caption}',
      'stage.stepDone': '{count} steps ({mix})',
      'stage.stepDone.one': '{count} step ({mix})',
      'stage.stepTools': '{count} cmd',
      'stage.stepThoughts': '{count} thought',
      'stage.stepCompactions': '{count} compact',
      'stage.stepStatRunning': ' ({completed} done · {elapsed})',
      'stage.stepStatDone': ' · {elapsed}',
      'stage.tagDepends': 'Dep: {title}',
      'stage.tagDependsCount': '{count} deps',
      'stage.tagContextCount': '{count} notes',
      'stage.tagFromTask': 'From: {title}',
      'stage.tagFromTaskCount': '{count} refs',
      'stage.tagPublish': 'Publishes → {key}',
      'stage.jumpTaskTip': 'Jump to task: {title}',

      'welcome.readyTitle': 'Dispatch Your First Task from Antigravity',
      'welcome.loadingTitle': 'Loading Conversations',
      'welcome.connectingTitle': 'Connecting to Desk',
      'welcome.readyBody': 'Describe what you want Codex to handle in your Antigravity chat. Progress, tool calls, and replies stream live here.',
      'welcome.loadingBody': 'This panel displays the active conversation and saved task history.',
      'welcome.connectingBody': 'If this takes too long, check that Summon HUD is enabled in Antigravity plugins.',
      'welcome.copySample': 'Copy Sample Prompt',
      'welcome.samplePrompt': 'Use Summon HUD to dispatch a read-only Codex task: analyze this project and summarize its purpose in three sentences.',
      'welcome.sampleCopied': 'Copied — paste into your Antigravity chat',
      'welcome.sampleDialogTitle': 'Sample Prompt',

      'md.plainText': 'Plain text',
      'md.imageRef': 'Image: {alt}',
      'md.unnamedImage': 'Untitled',
      'md.copyPathAria': 'Copy path: {path}',
      'md.codeAria': '{lang} code',
      'md.copyCode': 'Copy code',
      'md.tableAria': 'Data table',
      'md.taskDone': 'Completed',
      'md.taskTodo': 'Incomplete',
      'md.linkCopied': 'Link copied — paste in your browser to open',
      'md.linkCopyFailed': 'Copy failed — right-click the link to copy URL',
      'md.codeCopied': 'Code copied',
      'md.codeCopyFailed': 'Failed to copy code',
      'md.pathCopied': 'Path copied',
      'md.pathCopyFailed': 'Failed to copy path',

      'composer.submitReply': 'Send Reply',
      'composer.continueTask': 'Continue',
      'composer.approvalTitle': 'Permission Approval Needed',
      'composer.questionTitle': 'Codex Needs Your Input',
      'composer.approval.accept': 'Allow',
      'composer.approval.decline': 'Decline',
      'composer.approval.cancel': 'Cancel',
      'composer.approval.acceptForSession': 'Allow for Session',
      'composer.customAnswerAria': 'Custom answer: {question}',
      'composer.otherAnswerPlaceholder': 'Or type another answer',
      'composer.inputAnswerPlaceholder': 'Type your answer',
      'composer.answerRequired': 'Please answer: {question}',
      'composer.replyPlaceholder': 'Write your reply to Codex…',
      'composer.yourReply': 'Your Reply',
      'composer.followupPlaceholder': 'Next instruction…',
      'composer.followupLabel': 'Follow-up',
      'composer.ctrlEnterHint': 'Ctrl + Enter to send',
      'composer.submitted': 'Sent to Codex',

      'dispatch.dialogTitle': 'Dispatch Codex Task',
      'dispatch.redispatchTitle': 'Duplicate & Re-dispatch Task',
      'dispatch.currentParent': 'Current chat: {title}',
      'dispatch.parent': 'Conversation: {title}',
      'dispatch.titleLabel': 'Task Title (optional)',
      'dispatch.titlePlaceholder': 'Generated from prompt if left blank',
      'dispatch.promptLabel': 'Task Prompt',
      'dispatch.promptPlaceholder': 'Describe the work for Codex and the expected deliverables…',
      'dispatch.workspaceLabel': 'Working Directory',
      'dispatch.workspacePlaceholder': 'Choose a directory',
      'dispatch.taskSettings': 'Task Options',
      'dispatch.collabSection': 'Context & Dependencies (optional)',
      'dispatch.fromTasks': 'Include conclusions from completed tasks',
      'dispatch.noCompletedTasks': 'No completed tasks yet',
      'dispatch.dependsOn': 'Wait for upstream tasks',
      'dispatch.noEligibleTasks': 'No eligible upstream tasks',
      'dispatch.publishKeyLabel': 'Auto-publish result to key',
      'dispatch.publishKeyPlaceholder': 'e.g. api-spec',
      'dispatch.publishKeyHint': 'Publishes the final reply to this chat’s context board on success.',
      'dispatch.loadingContexts': 'Loading context notes…',
      'dispatch.selectContexts': 'Attach shared context notes',
      'dispatch.noContexts': 'No context notes in this chat yet',
      'dispatch.retryContexts': 'Retry loading notes',
      'dispatch.submit': 'Dispatch to Codex',
      'dispatch.parentSwitched': 'Active chat changed. Please reopen the dispatch dialog.',
      'dispatch.success': 'Task dispatched',

      'context.boardTitle': 'Shared Context Board',
      'context.create': 'New Note',
      'context.count': '{count} notes',
      'context.count.one': '{count} note',
      'context.keyPrefix': 'Key: {key}',
      'context.bodyLabel': 'Note content',
      'context.deleteTitle': 'Delete this context note?',
      'context.deleteConfirm': 'Delete',
      'context.deleted': 'Context note deleted',
      'context.notFound': 'Context note no longer exists',
      'context.empty': 'No notes yet. Store decisions, specs, or task findings here.',
      'context.editTitle': 'Edit Note',
      'context.legacyHint': 'This legacy note has no key. Saving as a new note preserves existing references.',
      'context.titleLabel': 'Title',
      'context.kindLabel': 'Type',
      'context.keyLabel': 'Key',
      'context.keyHintEdit': 'Keeps the existing key and note ID.',
      'context.keyHintNew': 'Leave blank to auto-assign a key for future in-place updates.',
      'context.saveAsNew': 'Save as New',
      'context.save': 'Save Note',
      'context.duplicateKey': 'This key already exists. Edit that note or choose another key.',
      'context.saved': 'Context note saved',
      'context.loading': 'Loading notes…',
      'context.loadFailed': 'Load failed',
      'context.sourceTask': 'Source Task',
      'context.kind.note': 'Note',
      'context.kind.decision': 'Decision',
      'context.kind.artifact': 'Artifact',
      'context.kind.task_summary': 'Task Summary',
      'context.kind.file_ref': 'File Ref',

      'cancel.title': 'Stop “{title}”?',
      'cancel.fallbackTitle': 'this task',
      'cancel.queuedDesc': 'This task will be removed from the queue while keeping its history.',
      'cancel.liveDesc': 'Stops the current turn. Completed edits are kept, and you can continue this thread later.',
      'cancel.confirm': 'Stop Task',
      'cancel.submitted': 'Stop request sent',
      'cancel.batchTitle': 'Stop all {count} active tasks in this chat?',
      'cancel.batchDesc': 'Queued tasks will be cancelled and running turns interrupted. Completed edits are preserved.',
      'cancel.batchConfirm': 'Stop All',
      'cancel.batchDone': 'Sent stop requests for {count} task(s)',
      'cancel.batchPartial': '{ok} stop requests sent; {failed} failed',

      'settings.back': 'Workbench',
      'settings.title': 'Settings',
      'settings.tabsAria': 'Settings sections',
      'settings.tab.codex': 'Codex',
      'settings.tab.connection': 'Diagnostics',
      'settings.tab.interface': 'Interface',
      'settings.tab.collaboration': 'Collab & About',
      'settings.sessionId': 'Conversation ID',
      'settings.defaultModel': 'Default Model',
      'settings.model': 'Model',
      'settings.effort': 'Reasoning Effort',
      'settings.permission': 'Permission Level',
      'settings.effortDefault': 'Model default',
      'settings.modelDefault': 'Codex default',
      'settings.customSet': '{value} (configured)',
      'settings.defaultsGroup': 'Dispatch Defaults',
      'settings.defaultsHint': 'Applied to new tasks by default; can be overridden per task.',
      'settings.limitsGroup': 'Concurrency & Wait Cap',
      'settings.limitsHint': 'Lowering concurrency will not interrupt already running tasks.',
      'settings.concurrency': 'Max Concurrent Tasks',
      'settings.waitCap': 'Default Wait Check-in Cap (sec)',
      'settings.waitPreset': '{minutes}m',
      'settings.waitHint': 'Reports progress once reached while letting Codex keep running.',
      'settings.save': 'Save Settings',
      'settings.noChanges': 'No changes to save',
      'settings.saved': 'Settings saved',
      'settings.capabilities': 'Codex Capabilities',
      'settings.cap.skills': 'Skills',
      'settings.cap.plugins': 'Plugins',
      'settings.cap.tools': 'MCP Tools',
      'settings.cap.none': 'None listed',

      'diag.result': '{label}: {error}',
      'diag.bridge': 'Panel Bridge',
      'diag.state': 'Status',
      'diag.hostMode': 'Host Mode',
      'diag.notReported': 'Not reported',
      'diag.daemon': 'Local Daemon',
      'diag.pid': 'PID',
      'diag.uptime': 'Uptime',
      'diag.version': 'Version',
      'diag.normal': 'Healthy',
      'diag.lastNormal': 'Last healthy',
      'diag.unavailable': 'Unavailable',
      'diag.codex': 'Codex Service',
      'diag.binary': 'Binary Path',
      'diag.kind': 'Package Type',
      'diag.kind.store': 'Windows Store App',
      'diag.kind.standalone': 'Standalone CLI',
      'diag.kind.custom': 'Custom Path',
      'diag.retries': 'Reconnects',
      'diag.lastError': 'Last Error',
      'diag.sandbox': 'Sandbox Note',
      'diag.sandboxStoreHint': 'Windows Store builds run in an app sandbox; switch to the standalone CLI if local access is blocked.',
      'diag.titles': 'Antigravity Title Sync',
      'diag.endpoint': 'Endpoint',
      'diag.endpointFound': 'Detected',
      'diag.endpointMissing': 'Not found',
      'diag.endpointUnchecked': 'Unchecked',
      'diag.syncState': 'Sync Status',
      'diag.syncNotTried': 'Not tried',
      'diag.syncOk': 'Ready',
      'diag.syncFailed': 'Failed',
      'diag.lastSync': 'Last Sync',
      'diag.errorInfo': 'Error',
      'diag.reconnectCodex': 'Reconnect Codex',
      'diag.reconnectResult': 'Reconnect',
      'diag.healthCheck': 'Health Check',
      'diag.healthOk': 'Health check: Codex connected',
      'diag.healthResult': 'Health check',
      'diag.refreshQuota': 'Refresh Quota',
      'diag.quotaRefreshed': 'Quota refreshed',
      'diag.quotaRefreshFailed': 'Quota refresh failed: {error}',
      'diag.quotaNotFetched': 'Unable to fetch latest quota',
      'diag.reconnectBridge': 'Reconnect Panel',
      'diag.bridgeReconnected': 'Panel reconnected',
      'diag.bridgeStillOffline': 'Still offline — continuing auto-retry',
      'diag.syncAllTitles': 'Sync All Titles',
      'diag.normalReconnectHint': 'Normal reconnect preserves running tasks whenever possible.',
      'diag.forceRestart': 'Force Restart Codex',
      'diag.forceRestartTitle': 'Force restart Codex?',
      'diag.forceRestartDesc': 'Running or awaiting-reply turns will be interrupted without auto-replay. Queued tasks resume after handshake.',
      'diag.forceRestartConfirm': 'Force Restart',
      'diag.restarted': 'Codex restarted',
      'diag.restartResult': 'Restart',
      'diag.codexStatusUnknown': 'Codex status unavailable',
      'diag.titleSyncFailed': 'Failed to sync chat titles',
      'diag.titleSyncUnchanged': 'No named title available yet; keeping current name',
      'diag.titleSyncDone': 'Title sync check completed',

      'iface.directoryGroup': 'Directory & Timeline',
      'iface.appearanceGroup': 'Appearance',
      'iface.appearanceHint': 'Changes apply immediately across the panel.',
      'iface.language': 'Display Language',
      'iface.language.auto': 'System Default ({resolved})',
      'iface.language.zh-CN': '简体中文',
      'iface.language.en': 'English',
      'iface.language.ja': '日本語',
      'iface.pageSize': 'Chats per Project',
      'iface.pageSize.5': '5',
      'iface.pageSize.10': '10',
      'iface.pageSize.20': '20',
      'iface.pageSize.0': 'All',
      'iface.density': 'Density',
      'iface.density.comfortable': 'Comfortable',
      'iface.density.compact': 'Compact',
      'iface.fontScale': 'Font Scale',
      'iface.fontScale.sm': 'Small',
      'iface.fontScale.md': 'Default',
      'iface.fontScale.lg': 'Large',
      'iface.collapseSteps': 'Collapse intermediate steps by default',
      'iface.collapseStepsHint': 'Groups consecutive tool calls and reasoning notes into one row.',
      'iface.prefsSaveFailed': 'Failed to save preferences: {error}',

      'about.aria': 'About Antigravity Summon HUD',
      'about.author': 'AsaMisogi',
      'about.github': 'GitHub Repo',
      'about.updateGroup': 'Version & Updates',
      'about.checkUpdate': 'Check Updates',
      'about.checking': 'Checking…',
      'about.checkingRepo': 'Checking Git repository…',
      'about.installUpdate': 'Install Update',
      'about.installing': 'Updating…',
      'about.lastChecked': 'Last checked: ',
      'about.neverChecked': 'Never',
      'about.checkFailed': 'Update check failed: {error}',
      'about.installFailed': 'Update install failed: {error}',
      'about.rewardTitle': 'WeChat Tip Jar',
      'about.rewardDesc': 'If Summon HUD saves you time, you can scan via WeChat to support the author.',
      'about.rewardAlt': 'AsaMisogi WeChat Tip QR Code',
      'about.collabGroup': 'Session Collaboration',
      'about.sharedContext': 'Auto-enable Codex shared context tool',
      'about.sharedContextHint': 'Allows even the first task to publish shared notes. You can still manage and attach notes manually when off.',
      'about.sharedContextOn': 'Session collaboration enabled',
      'about.sharedContextOff': 'Auto collaboration tool disabled',
      'about.shortcutsGroup': 'Shortcuts',
      'about.shortcut.menuKey': 'Right-click / Shift+F10',
      'about.shortcut.menuDesc': 'Open context menu for a chat or task.',
      'about.shortcut.sendKey': 'Ctrl+Enter',
      'about.shortcut.sendDesc': 'Send a reply or follow-up instruction.',
      'about.shortcut.locateKey': 'Ctrl+K',
      'about.shortcut.locateDesc': 'Paste a copied chat locator in Antigravity.',

      'update.not_checked': 'Not checked yet',
      'update.up_to_date': 'You are on the latest version',
      'update.update_available': 'Update available',
      'update.updating': 'Installing update…',
      'update.updated_pending_reload': 'Update installed — restart or reload Antigravity to apply',
      'update.access_required': 'Cannot access Git repo — check your Git credentials',
      'update.offline': 'Offline — cannot check for updates',
      'update.timeout': 'Timed out reaching Git repo — try again later',
      'update.git_unavailable': 'Git not found — cannot check for updates',
      'update.ref_missing': 'Configured Git ref not found in remote',
      'update.busy': 'Another update check or install is in progress',
      'update.error': 'Unable to check updates right now — try again later',
      'update.badgeAvailable': 'Update',
      'update.badgeAvailableTip': 'Update available — open Version & Updates',
      'update.badgeReload': 'Reload',
      'update.badgeReloadTip': 'Restart required — open Version & Updates',

      'time.justNow': 'Just now',
      'time.minutesAgo': '{count}m ago',
      'time.todayAt': 'Today {time}',
      'time.sec': '{s}s',
      'time.minSec': '{m}m {s}s',
      'time.hourMinSec': '{h}h {m}m {s}s',
      'time.resetDayHour': '{d}d {h}h',
      'time.resetHourMin': '{h}h {m}m',
      'time.resetMin': '{m}m',

      'toast.locateCopied': 'Locator copied — press Ctrl+K in Antigravity to paste',
      'toast.locateCopyFailed': 'Failed to copy locator',
      'toast.bridgeMissing': 'Panel bridge missing — reopen Summon HUD from Antigravity',
      'error.notReady': 'Current chat could not be verified. Reopen the panel from that chat to dispatch.',
      'error.workspaceUnavailable': 'The original project folder is unavailable. Reopen the project in Antigravity.',
      'error.staleQuestion': 'The question has changed. Check the latest question before replying.',
      'error.questionHandled': 'This question has already been answered.',
      'error.localChanges': 'This installation has local changes. Install a clean release manually to preserve them.',
      'error.panelRequest': 'Invalid panel request.',
      'error.emptyContent': 'Please enter a task prompt or reply.',
      'error.bridgeMissing': 'Host bridge not loaded. Reopen Summon HUD from Antigravity.',
      'error.disconnected': 'Panel disconnected. Retry once reconnected.',
      'error.daemonUnreachable': 'Local scheduler daemon did not respond.',
    },

    ja: {
      'iface.position': '会話を開いたときの表示',
      'iface.position.latest': '最新のメッセージ（末尾）',
      'iface.position.top': '先頭',
      'iface.taskList': 'タスク一覧の表示',
      'iface.modelName': 'モデル名',
      'nav.top': '先頭へ',
      'nav.latest': '最新へ',
      'nav.unread': '新着あり。最新へ移動',
      'nav.scrollRail': 'ここでスクロールするとタイムライン全体が移動します',
      'stage.full': 'すべて展開',
      'stage.restore': '高さを戻す',
      'stage.context': 'コンテキスト',
      'stage.used': 'コンテキストウィンドウで {used} トークン使用',
      'stage.previous': '前回の報告',
      'stage.total': '累計 {total} トークン',
      'scope.sandbox': '読み取り専用 · サンドボックス',
      'scope.agreed': '読み取り専用 · 合意',
      'scope.workspace': '作業ディレクトリ全体',
      'scope.paths': '書き込み先 {count} 件',
      'scope.depends': '依存 {count}',
      'scope.from': '参照結果 {count}',
      'scope.notes': '参照資料 {count}',
      'scope.board': '共有資料 {count}',
      'scope.boardTip': '親会話の資料総数：{count}',
      'scope.key': '公開キー',
      'scope.reports': 'レポート {count}',
      'scope.blocked': '待機対象：{tasks}',
      'composer.routed': '今回の実行値：{actual} · 次回の引き継ぎ値：{next}',
      'composer.empty': 'メッセージを入力するか、ファイルを添付してください。',
      'file.add': 'ファイルを添付',
      'file.drop': 'ドロップして添付',
      'file.remove': '{name} を削除',
      'file.large': '{name} は 20 MiB を超えています。',
      'file.limit': '{name} を追加できません。添付は 10 件までです。',
      'file.uploading': 'アップロード中…',
      'file.error': 'アップロード失敗',
      'file.wait': 'アップロードの完了を待つか、失敗した添付を再試行または削除してください。',
      'file.ready': 'アップロード済み',
      'media.images': '画像の確認 · {count}',
      'media.preview': '{name} をプレビュー',
      'media.unavailable': '元ファイルがありません',
      'media.failed': '画像を読み込めません。変更または移動された可能性があります',
      'media.prev': '前の画像',
      'media.next': '次の画像',
      'media.in': '拡大',
      'media.out': '縮小',
      'media.fit': 'ウィンドウに合わせる',
      'media.actual': '原寸（100%）',
      'media.path': 'パスをコピー',
      'kind.report': '分析レポート',
      'report.view': 'レポートを開く',
      'report.failed': 'レポートを開けません。変更または移動された可能性があります。',
      'work.start': 'Codex を起動中…',
      'work.think': '思考中…',
      'work.command': 'コマンドを実行中…',
      'work.image': '画像を確認中…',
      'work.reply': '返信を作成中…',
      'work.compact': 'コンテキストを整理中…',
      'work.busy': 'Codex が処理中…',
      'work.quiet': '実行中 · {minutes} 分間更新なし',
      'work.offline': '接続が切れました。再接続中…',
      'app.title': 'agy召喚符 · Codex ワークベンチ',
      'app.brand': 'agy召喚符',
      'app.tagline': 'この符を以て Codex の霊体を召喚し、共に戦わせよ。',
      'common.close': '閉じる',
      'common.back': '戻る',
      'common.cancel': 'キャンセル',
      'common.retry': '再試行',
      'common.refresh': '更新',
      'common.clear': 'クリア',
      'common.copy': 'コピー',
      'common.edit': '編集',
      'common.delete': '削除',
      'common.save': '保存',
      'common.submit': '送信',
      'common.submitting': '送信中…',
      'common.none': 'なし',
      'common.unknown': '—',
      'common.collapse': '折りたたむ',
      'common.expand': '展開',
      'common.optional': '（任意）',
      'common.loading': '読み込み中…',
      'common.requestFailed': 'リクエストに失敗しました',
      'common.noOutput': '出力なし',
      'common.noProject': 'プロジェクトなし',
      'common.selectOption': '選択してください',
      'common.noMatchOption': '一致する項目がありません',
      'common.searchOptions': '項目を検索…',
      'common.searchField': '{label}を検索',
      'common.actionMenu': '操作メニュー',
      'common.copied': '{label}をコピーしました',
      'common.copyFailed': '{label}のコピーに失敗しました',
      'common.copyLabel': '{label}をコピー',

      'topbar.quotaAria': 'アカウント残量',
      'topbar.settingsAria': '設定',
      'topbar.reconnecting': '再接続中',
      'topbar.connected': '接続済み',
      'topbar.connecting': '接続中',
      'topbar.codexOffline': 'Codex オフライン',
      'topbar.codexError': 'Codex エラー',
      'topbar.codexIdleTip': 'Codex 待機中',
      'topbar.codexConnectedTip': 'Codex 接続済み',
      'topbar.codexConnectingTip': 'Codex に接続中',
      'topbar.bridgeConnectedTip': 'パネルブリッジ接続済み',
      'topbar.bridgeDisconnectedTip': 'パネルブリッジ切断中・再接続しています',

      'quota.title': 'アカウント残量',
      'quota.weeklyShort': '週',
      'quota.fiveHourShort': '5h',
      'quota.remainTag': ' 残',
      'quota.weeklyFull': '7日間の残量',
      'quota.fiveHourFull': '5時間の残量',
      'quota.remainPrefix': '残り ',
      'quota.level.good': '十分',
      'quota.level.low': 'やや少',
      'quota.level.critical': '逼迫',
      'quota.level.unknown': '未取得',
      'quota.resetAfter': '{remaining}後にリセット · {at}',
      'quota.unavailable': '残量を取得できません',
      'quota.empty': '残量情報なし',
      'quota.loading': '残量取得中',
      'quota.weeklyOnlyFree': '7日間枠のみ返却され、5時間枠の個別制限はありません。',
      'quota.weeklyOnlyGeneral': 'サーバーから週間枠のみ返却されました。',
      'quota.resetCredits': '無料リセット権 {count} 回あり',
      'quota.refreshFailed': '更新失敗 · ',
      'quota.updatedAt': '更新: {time}',
      'quota.manualRefreshFailed': '手動更新に失敗しました: {error}',

      'current.label': '現在',
      'current.title': '現在の会話',
      'current.taskCount': '{count} 件のタスク',
      'current.noTasks': 'タスクなし',
      'current.dispatch': '依頼',
      'current.dispatchFirst': '最初の依頼',
      'current.dispatchTip': '現在の会話で Codex タスクを依頼',
      'current.status.no_conversation': 'まずこの会話でメッセージを送信してから依頼してください。',
      'current.status.unverified': 'Antigravity による会話の確認を待っています…',
      'current.status.workspace_pending': '作業ディレクトリを読み込んでいます…',
      'current.status.subagent': 'サブエージェント会話です。親会話から依頼してください。',

      'overview.aria': 'アクティブタスク概要',
      'overview.running': '実行中 {count}',
      'overview.queued': '待機中 {count}',
      'overview.blocked': '依存待ち {count}',
      'overview.waiting': '要対応 {count}',
      'overview.quiet': '更新なし {count}',
      'overview.jumpWaiting': '要対応へ',
      'overview.jumpWaitingTip': '返信・承認待ちのタスクへジャンプ',
      'overview.stopSession': 'すべて停止',
      'overview.stopSessionTip': 'この会話のアクティブなタスクをすべて停止',

      'directory.aria': '会話一覧',
      'directory.title': '履歴一覧',
      'directory.parentCount': '{count} 件の会話',
      'directory.searchPlaceholder': '履歴を検索',
      'directory.searchAria': 'プロジェクト・会話・タスクを検索',
      'directory.clearSearch': '検索をクリア',
      'directory.foldAll': 'すべて折りたたむ',
      'directory.expandAll': 'すべて展開',
      'directory.tabsAria': '表示フィルタ',
      'directory.tab.all': 'すべて',
      'directory.tab.active': '実行中',
      'directory.tab.waiting': '要対応',
      'directory.sortLabel': '並び替え',
      'directory.sort.lastActivity': '最近の更新',
      'directory.sort.createdAt': '作成日時',
      'directory.sort.status': '要対応優先',
      'directory.sort.oldestActivity': '古い順',
      'directory.dateLabel': '期間',
      'directory.dateFilterAria': '期間フィルタ',
      'directory.date.all': '全期間',
      'directory.date.today': '今日',
      'directory.date.7d': '過去7日間',
      'directory.date.30d': '過去30日間',
      'directory.date.custom': 'カスタム',
      'directory.dateFromAria': '開始日',
      'directory.dateToAria': '終了日',
      'directory.dateRangeTo': '〜',
      'directory.dateRangeInvalid': '開始日は終了日以前にしてください',
      'directory.treeAria': 'プロジェクトと会話',
      'directory.waitingBadge': '要対応 {count}',
      'directory.showMoreParents': 'さらに表示（残り {count} 件の会話）',
      'directory.showMoreTasks': 'さらに表示（残り {count} 件）',
      'directory.emptyFiltered': '一致する会話がありません',
      'directory.clearFilters': 'フィルタを解除',
      'directory.emptyNoHistory': '依頼済みタスクや共有資料がある会話がここに表示されます。',
      'directory.titleSource.antigravity': 'Antigravity 同期済み',
      'directory.titleSource.user_input': '初回メッセージ',
      'directory.titleSource.fallback': '会話 ID',
      'directory.titleSource.default': '会話タイトル',
      'directory.locateTip': '{title}\n{source} · 検索キー: {locate}',

      'menu.dispatchNew': '新規タスクを依頼',
      'menu.copyLocate': '会話検索キーをコピー',
      'menu.syncTitles': '会話タイトルを同期',
      'menu.manageContext': '共有資料ボード',
      'menu.foldTasks': 'タスクを折りたたむ',
      'menu.expandTasks': 'タスクを展開',
      'menu.stopSessionTasks': 'この会話の実行中タスクを停止',
      'menu.viewTask': 'タスク詳細を表示',
      'menu.copyTaskId': 'タスク ID をコピー',
      'menu.redispatchTask': '条件を複製して再依頼',
      'menu.stopTask': 'タスクを停止',
      'menu.taskIdCopied': 'タスク ID をコピーしました',
      'menu.taskIdCopyFailed': 'タスク ID のコピーに失敗しました',

      'status.queued': '待機中',
      'status.waitingDeps': '依存待ち',
      'status.running': '実行中',
      'status.waiting': '返信待ち',
      'status.approval': '承認待ち',
      'status.stopping': '停止中',
      'status.completed': '完了',
      'status.failed': '失敗',
      'status.interrupted': '中断',
      'status.cancelled': 'キャンセル',
      'status.done': '完了',
      'status.success': '成功',
      'status.declined': '拒否',
      'status.executing': '実行中',
      'status.ended': '終了',

      'kind.user': '指示内容',
      'kind.message': 'Codex の返信',
      'kind.tool': 'ツール実行',
      'kind.plan': '実行計画',
      'kind.progress': '進捗更新',
      'kind.commentary': '進捗',
      'kind.reasoning': '思考メモ',
      'kind.compaction': 'コンテキスト圧縮',
      'kind.question': '確認事項',
      'kind.error': 'エラー',

      'eventTitle.taskPlan': 'タスク計画',
      'eventTitle.retry': 'Codex が再試行中',
      'eventTitle.connectorInput': 'コネクタに追加の入力が必要です',
      'eventTitle.workPlan': '作業計画',
      'eventTitle.runCommand': 'コマンド実行',
      'eventTitle.fileChange': 'ファイル変更',
      'eventTitle.askHost': 'Antigravity に質問',
      'eventTitle.webSearch': 'ウェブ検索',
      'eventTitle.toolResult': 'ツールの結果',
      'eventTitle.subagentActivity': 'サブエージェントの動き',
      'eventTitle.collabTool': 'コラボレーションツール',
      'eventTitle.stopFailed': '停止できませんでした',
      'eventTitle.publishFailed': '自動公開に失敗しました',
      'eventTitle.execFailed': '実行失敗',
      'eventTitle.taskStatus': 'タスク状態',
      'eventTitle.prompt': 'タスク指示',
      'eventTitle.promptWith': 'タスク指示 · {title}',
      'eventTitle.followup': '追加指示',
      'eventTitle.userReply': 'あなたの返信',
      'eventTitle.hostReply': 'Antigravity の返信',
      'eventTitle.approvalResult': '承認結果',

      'permission.danger-full-access': 'フルアクセス',
      'permission.workspace-write': 'ワークスペース書込',
      'permission.read-only': '読み取り専用',
      'permission.help.read-only': 'プロジェクトの読み取りのみ。調査やレビューに最適です。',
      'permission.help.workspace-write': 'ワークスペース内を編集可能。範囲外の操作は確認を求めます。',
      'permission.help.danger-full-access': 'ローカルの読み書きとコマンド実行が可能。信頼できるタスクのみ使用してください。',

      'effort.minimal': '最小',
      'effort.low': '低',
      'effort.medium': '中',
      'effort.high': '高',
      'effort.xhigh': '超高',
      'effort.max': '最大',
      'effort.ultra': '極大',

      // 按轮协作：协议值只用于索引，不把翻译后的文字回传给后端。
      'overview.review': '検収待ち {count}',
      'status.review_pending': '検収待ち',
      'status.dependency_review': '検収待ちの依存先',
      'status.scope_conflict': '書き込み待ち',
      'status.concurrency': '空き待ち',
      'status.dependency': '依存待ち',
      'waiting.dependency_review': '先行タスクの検収を待っています。',
      'waiting.scope_conflict': '別のタスクが同じ範囲を変更中です。終了後に自動で開始します。',
      'waiting.concurrency': '同時実行数の上限に達したため、空きを待っています。',
      'waiting.dependency': '先行タスクの最新の成果を待っています。',
      'review.banner': 'メインエージェントの検収待ち',
      'review.hint': 'メインエージェントが今回の結果を確認し、承認するか、このスレッドで修正を依頼します。',
      'review.approved': '検収済み',
      'review.changes_requested': '修正依頼済み',
      'review.required': '検収が必要',
      'eventTitle.steer': '実行中の追加指示',
      'eventTitle.review_approved': 'メインエージェントが承認',
      'eventTitle.review_rejected': 'メインエージェントが修正を依頼',
      'eventTitle.goal': '継続目標',
      'delivery.sending': '送信中',
      'delivery.accepted': '受信済み',
      'delivery.unknown': '到達状況は不明です。自動再送はしていません。',
      'runtime.modelDefault': '既定モデル',
      'runtime.turn': '第 {number} ターン',
      'runtime.scope': '書き込み範囲',
      'runtime.effort': '推論 · {value}',
      'effort.persistent': '継続モード',
      'tier.default': '標準',
      'tier.fast': 'Fast',
      'tier.ultrafast': 'Ultra Fast',
      'settings.serviceTier': '速度',
      'dispatch.writePaths': '書き込み範囲（任意）',
      'dispatch.scopeHint': 'ファイルかフォルダーを 1 行に 1 つ指定。空欄のまま書き込む場合は作業ディレクトリ全体をロックします。',
      'dispatch.requireReview': '納品前にメインエージェントの検収を行う',
      'dispatch.reviewHint': '承認後に結果を公開し、後続タスクを開始します。',
      'goal.active': '進行中',
      'goal.paused': '一時停止中',
      'goal.blocked': '中断中',
      'goal.completed': '達成済み',
      'goal.cleared': '解除済み',
      'goal.failed': '未達成',
      'goal.cancelled': 'キャンセル済み',
      'goal.budgetLimited': '予算上限に到達',
      'goal.usageLimited': '利用上限に到達',
      'goal.tokens': '使用済み {value} トークン',
      'goal.budget': '{value} / {budget} トークン',
      'evidence.title': '今回の実行記録',
      'evidence.history': '過去の実行記録',
      'evidence.turn': 'ターンを選択',
      'evidence.files': 'ファイル変更',
      'evidence.commands': '実行コマンド',
      'evidence.fileCount': 'ファイル {count}',
      'evidence.declinedFileCount': '拒否 {count}',
      'evidence.commandCount': 'コマンド {count}',
      'evidence.failedCommandCount': '失敗 {count}',
      'evidence.scopeDeviationCount': '範囲外 {count}',
      'evidence.diff': '統合差分',
      'evidence.truncated': '差分は先頭の {size} までです。',
      'evidence.coverage': 'Codex が報告した記録のみです。コマンドによる変更は差分に含まれない場合があります。ファイルと Git も確認してください。',
      'evidence.legacy': '旧版のタスクにはタイムラインのみが残っています。',
      'evidence.exitCode': '終了コード {value}',
      'evidence.loading': '記録を読み込み中…',
      'evidence.empty': '記録なし',
      'evidence.changed': 'このターンに更新があります。記録を再読み込みしてください。',
      'evidence.add': '追加',
      'evidence.update': '変更',
      'evidence.delete': '削除',
      'evidence.move': '移動',
      'evidence.applied': '適用済み',
      'evidence.declined': '拒否',
      'evidence.failed': '失敗',
      'composer.steer': '追加指示',
      'composer.steerExtra': '追加指示を送る',
      'composer.steerHint': '追加指示は回答や承認の代わりにはなりません。',
      'composer.steerSend': '指示を送信',
      'composer.steerPlaceholder': '方針を調整…',
      'composer.steerStarting': '開始処理中です。ターン ID の取得後に追加指示を送れます。',
      'composer.steerStopping': '停止処理中のため追加指示は送れません。',
      'composer.steerStale': 'ターンが変わりました。現在のタスクを確認してください。',
      'composer.steerInactive': '実行中または回答待ちの場合のみ追加指示を送れます。',
      'composer.next': '次のターン',
      'composer.keep': '現状を維持',
      'composer.default': '既定',
      'composer.speed': '速度',
      'composer.effort': '推論',
      'error.noTurn': 'そのターンは未開始か、存在しません。',
      'error.noEvidence': 'このターンの記録が見つからないか、破損しています。',

      'stage.back': '一覧へ',
      'stage.backShort': '戻る',
      'stage.backAria': '会話一覧へ戻る',
      'stage.workbench': 'ワークベンチ',
      'stage.sessionDetail': '会話詳細',
      'stage.toBottom': '↓ 最新へ',
      'stage.selectTaskHint': '一覧からタスクを選ぶか、この会話で新しく依頼してください。',
      'stage.emptyDetailHint': 'タスク詳細がここに表示されます。',
      'stage.contextBoard': '共有資料',
      'stage.runtimeInfo': '実行情報',
      'stage.noRuntimeParams': '実行パラメータなし',
      'stage.contextUsage': 'コンテキストウィンドウの使用量：{used} / {limit} トークン',
      'stage.contextUsageAria': 'コンテキスト使用量',
      'stage.taskSummary': 'タスク要約',
      'stage.timeline': '実行タイムライン',
      'stage.stop': '停止',
      'stage.stopping': '停止中…',
      'stage.copyLocate': '検索キー',
      'stage.dispatchSibling': '+ 同会話で依頼',
      'stage.redispatch': '再依頼',
      'stage.redispatchTip': 'このタスクの設定を引き継いで依頼画面を開く',
      'stage.loadingTimeline': '実行履歴を読み込み中…',
      'stage.queuedHint': 'キューに登録されました。実行枠を待っています。',
      'stage.waitingDepsHint': '前提タスクの完了を待っています。',
      'stage.waitingTimeline': '実行イベントを待っています。',
      'stage.loadOlder': '以前の履歴を読み込む',
      'stage.promptBodyAria': 'タスク指示本文',
      'stage.promptLabel': 'タスク指示',
      'stage.replyLabel': '返信内容',
      'stage.fullCommand': 'コマンド全文',
      'stage.outputResult': '出力結果',
      'stage.notFilled': '未入力',
      'stage.turnTotal': '今回 {turn} · 合計 {total}',
      'stage.quietHint': '{duration} 更新なし',
      'stage.quietTip': '{duration} 新しいイベントがありません（通知のみで自動中断はしません）',
      'stage.stepRunning': '実行中: {caption}',
      'stage.stepDone': '{count} 件の操作（{mix}）',
      'stage.stepTools': 'コマンド {count}',
      'stage.stepThoughts': '思考 {count}',
      'stage.stepCompactions': '圧縮 {count}',
      'stage.stepStatRunning': '（完了 {completed} 件 · {elapsed}）',
      'stage.stepStatDone': ' · {elapsed}',
      'stage.tagDepends': '依存: {title}',
      'stage.tagDependsCount': '依存 {count} 件',
      'stage.tagContextCount': '資料 {count} 件',
      'stage.tagFromTask': '参照: {title}',
      'stage.tagFromTaskCount': 'タスク参照 {count} 件',
      'stage.tagPublish': '公開先: {key}',
      'stage.jumpTaskTip': 'タスクへ移動: {title}',

      'welcome.readyTitle': 'Antigravity から最初のタスクを依頼しましょう',
      'welcome.loadingTitle': '会話を読み込み中',
      'welcome.connectingTitle': 'ワークベンチへ接続中',
      'welcome.readyBody': 'Antigravity の会話で Codex に任せたい作業を伝えるだけで、進捗・ツール実行・返信がここにリアルタイム表示されます。',
      'welcome.loadingBody': '現在の会話と保存済みの履歴を表示します。',
      'welcome.connectingBody': '接続に時間がかかる場合は、Antigravity のプラグイン一覧で agy召喚符 が有効か確認してください。',
      'welcome.copySample': 'サンプル指示をコピー',
      'welcome.samplePrompt': 'agy召喚符 を使って Codex に読み取り専用タスクを依頼：このプロジェクトを解析し、用途を3行で要約してください。',
      'welcome.sampleCopied': 'コピーしました。Antigravity の会話に貼り付けてください',
      'welcome.sampleDialogTitle': 'サンプル指示',

      'md.plainText': 'プレーンテキスト',
      'md.imageRef': '画像: {alt}',
      'md.unnamedImage': '無題',
      'md.copyPathAria': 'パスをコピー: {path}',
      'md.codeAria': '{lang} コード',
      'md.copyCode': 'コードをコピー',
      'md.tableAria': 'データテーブル',
      'md.taskDone': '完了',
      'md.taskTodo': '未完了',
      'md.linkCopied': 'リンクをコピーしました。ブラウザに貼り付けて開いてください',
      'md.linkCopyFailed': 'コピーできませんでした。右クリックでURLをコピーしてください',
      'md.codeCopied': 'コードをコピーしました',
      'md.codeCopyFailed': 'コードのコピーに失敗しました',
      'md.pathCopied': 'パスをコピーしました',
      'md.pathCopyFailed': 'パスのコピーに失敗しました',

      'composer.submitReply': '返信を送信',
      'composer.continueTask': '続けて指示',
      'composer.approvalTitle': '権限の承認が必要です',
      'composer.questionTitle': 'Codex が返信を待っています',
      'composer.approval.accept': '許可',
      'composer.approval.decline': '拒否',
      'composer.approval.cancel': 'キャンセル',
      'composer.approval.acceptForSession': 'この会話で許可',
      'composer.customAnswerAria': '自由回答: {question}',
      'composer.otherAnswerPlaceholder': 'または自由入力',
      'composer.inputAnswerPlaceholder': '回答を入力',
      'composer.answerRequired': '回答してください: {question}',
      'composer.replyPlaceholder': 'Codex への返信を入力…',
      'composer.yourReply': 'あなたの返信',
      'composer.followupPlaceholder': '次の指示を入力…',
      'composer.followupLabel': '継続チャット',
      'composer.ctrlEnterHint': 'Ctrl + Enter で送信',
      'composer.submitted': 'Codex に送信しました',

      'dispatch.dialogTitle': 'Codex タスクを依頼',
      'dispatch.redispatchTitle': '条件を複製して再依頼',
      'dispatch.currentParent': '現在の会話: {title}',
      'dispatch.parent': '親会話: {title}',
      'dispatch.titleLabel': 'タスク名（任意）',
      'dispatch.titlePlaceholder': '空欄時は指示内容から自動生成',
      'dispatch.promptLabel': '指示内容',
      'dispatch.promptPlaceholder': 'Codex に依頼する作業内容と期待する成果物を入力…',
      'dispatch.workspaceLabel': '作業ディレクトリ',
      'dispatch.workspacePlaceholder': 'ディレクトリを選択',
      'dispatch.taskSettings': '今回のタスク設定',
      'dispatch.collabSection': '共有資料と依存関係（任意）',
      'dispatch.fromTasks': '完了タスクの結論を参照',
      'dispatch.noCompletedTasks': '完了済みタスクはありません',
      'dispatch.dependsOn': '前提タスクの完了を待つ',
      'dispatch.noEligibleTasks': '選択可能な前提タスクはありません',
      'dispatch.publishKeyLabel': '完了後に公開する資料キー',
      'dispatch.publishKeyPlaceholder': '例: api-spec',
      'dispatch.publishKeyHint': '成功時に最終返信をこの会話の共有資料ボードへ自動公開します。',
      'dispatch.loadingContexts': '共有資料を読み込み中…',
      'dispatch.selectContexts': '共有資料を参照',
      'dispatch.noContexts': 'この会話にはまだ資料がありません',
      'dispatch.retryContexts': '再読み込み',
      'dispatch.submit': 'Codex に依頼',
      'dispatch.parentSwitched': '現在の会話が切り替わりました。依頼画面を開き直してください。',
      'dispatch.success': 'タスクを依頼しました',

      'context.boardTitle': '共有資料ボード',
      'context.create': '新規作成',
      'context.count': '{count} 件の資料',
      'context.keyPrefix': 'キー: {key}',
      'context.bodyLabel': '資料本文',
      'context.deleteTitle': 'この資料を削除しますか？',
      'context.deleteConfirm': '削除する',
      'context.deleted': '資料を削除しました',
      'context.notFound': '資料はすでに存在しません',
      'context.empty': '資料がありません。設計方針やタスク結論をここに保存できます。',
      'context.editTitle': '資料を編集',
      'context.legacyHint': 'この旧資料にはキーがありません。別名保存することで既存参照を保持できます。',
      'context.titleLabel': 'タイトル',
      'context.kindLabel': '種別',
      'context.keyLabel': '資料キー',
      'context.keyHintEdit': '既存のキーと ID を保持します。',
      'context.keyHintNew': '空欄なら自動採番され、以降は上書き更新できます。',
      'context.saveAsNew': '新規として保存',
      'context.save': '資料を保存',
      'context.duplicateKey': 'このキーは既に使用されています。既存資料を編集するか別キーを指定してください。',
      'context.saved': '資料を保存しました',
      'context.loading': '資料を読み込み中…',
      'context.loadFailed': '読み込み失敗',
      'context.sourceTask': '元タスク',
      'context.kind.note': 'メモ',
      'context.kind.decision': '決定事項',
      'context.kind.artifact': '成果物',
      'context.kind.task_summary': 'タスク要約',
      'context.kind.file_ref': 'ファイル参照',

      'cancel.title': '「{title}」を停止しますか？',
      'cancel.fallbackTitle': 'このタスク',
      'cancel.queuedDesc': 'キューから削除されますが、履歴は残ります。',
      'cancel.liveDesc': '今回のターンを停止します。完了済みの変更は保持され、後から続行できます。',
      'cancel.confirm': '停止する',
      'cancel.submitted': '停止リクエストを送信しました',
      'cancel.batchTitle': 'この会話の {count} 件のアクティブタスクをすべて停止しますか？',
      'cancel.batchDesc': '待機中タスクはキャンセルされ、実行中ターンは中断されます。完了済みの変更は保持されます。',
      'cancel.batchConfirm': 'すべて停止',
      'cancel.batchDone': '{count} 件の停止リクエストを送信しました',
      'cancel.batchPartial': '{ok} 件停止送信、{failed} 件失敗',

      'settings.back': 'ワークベンチ',
      'settings.title': '設定センター',
      'settings.tabsAria': '設定カテゴリ',
      'settings.tab.codex': 'Codex',
      'settings.tab.connection': '接続と診断',
      'settings.tab.interface': '表示と一覧',
      'settings.tab.collaboration': '連携と情報',
      'settings.sessionId': '会話 ID',
      'settings.defaultModel': '既定モデル',
      'settings.model': 'モデル',
      'settings.effort': '推論レベル',
      'settings.permission': 'アクセス権限',
      'settings.effortDefault': 'モデル既定',
      'settings.modelDefault': 'Codex 既定',
      'settings.customSet': '{value}（設定済み）',
      'settings.defaultsGroup': '依頼時の既定値',
      'settings.defaultsHint': '新規タスクに既定適用されます。依頼時に個別変更も可能です。',
      'settings.limitsGroup': '並列数と待機上限',
      'settings.limitsHint': '並列上限を下げても実行中のタスクは中断されません。',
      'settings.concurrency': '同時実行タスク数',
      'settings.waitCap': '既定の待機チェック上限（秒）',
      'settings.waitPreset': '{minutes}分',
      'settings.waitHint': '上限に達すると途中経過を返し、Codex の実行は継続できます。',
      'settings.save': '設定を保存',
      'settings.noChanges': '保存する変更はありません',
      'settings.saved': '設定を保存しました',
      'settings.capabilities': 'Codex 機能一覧',
      'settings.cap.skills': 'スキル',
      'settings.cap.plugins': 'プラグイン',
      'settings.cap.tools': 'MCP ツール',
      'settings.cap.none': '未検出',

      'diag.result': '{label}：{error}',
      'diag.bridge': 'パネルブリッジ',
      'diag.state': '状態',
      'diag.hostMode': 'ホストモード',
      'diag.notReported': '未報告',
      'diag.daemon': 'ローカルデーモン',
      'diag.pid': 'プロセス PID',
      'diag.uptime': '稼働時間',
      'diag.version': 'バージョン',
      'diag.normal': '正常',
      'diag.lastNormal': '前回正常',
      'diag.unavailable': '未取得',
      'diag.codex': 'Codex サービス',
      'diag.binary': '実行ファイル',
      'diag.kind': '種別',
      'diag.kind.store': 'Windows ストア版',
      'diag.kind.standalone': 'スタンドアロン版',
      'diag.kind.custom': 'カスタムパス',
      'diag.retries': '再接続回数',
      'diag.lastError': '直近のエラー',
      'diag.sandbox': 'サンドボックス注記',
      'diag.sandboxStoreHint': 'Windows ストア版はサンドボックス制限を受けます。ローカルアクセスが阻まれる場合はスタンドアロン版をご利用ください。',
      'diag.titles': 'Antigravity タイトル同期',
      'diag.endpoint': 'エンドポイント',
      'diag.endpointFound': '検出済み',
      'diag.endpointMissing': '未検出',
      'diag.endpointUnchecked': '未確認',
      'diag.syncState': '同期状態',
      'diag.syncNotTried': '未実行',
      'diag.syncOk': '利用可能',
      'diag.syncFailed': '失敗',
      'diag.lastSync': '最終同期',
      'diag.errorInfo': 'エラー詳細',
      'diag.reconnectCodex': 'Codex に再接続',
      'diag.reconnectResult': '再接続結果',
      'diag.healthCheck': 'ヘルスチェック',
      'diag.healthOk': 'ヘルスチェック: Codex 接続済み',
      'diag.healthResult': 'ヘルスチェック結果',
      'diag.refreshQuota': '残量を更新',
      'diag.quotaRefreshed': '残量を更新しました',
      'diag.quotaRefreshFailed': '残量更新に失敗: {error}',
      'diag.quotaNotFetched': '最新の残量を取得できませんでした',
      'diag.reconnectBridge': 'パネル再接続',
      'diag.bridgeReconnected': 'パネルに再接続しました',
      'diag.bridgeStillOffline': '未接続のままです。自動再試行を継続します',
      'diag.syncAllTitles': '全タイトルを同期',
      'diag.normalReconnectHint': '通常の再接続は実行中のタスクを極力維持します。',
      'diag.forceRestart': 'Codex を強制再起動',
      'diag.forceRestartTitle': 'Codex を強制再起動しますか？',
      'diag.forceRestartDesc': '実行中または返信待ちのターンは中断され、自動再実行されません。待機中タスクは再接続後に再開されます。',
      'diag.forceRestartConfirm': '強制再起動',
      'diag.restarted': 'Codex を再起動しました',
      'diag.restartResult': '再起動結果',
      'diag.codexStatusUnknown': 'Codex の状態を取得できません',
      'diag.titleSyncFailed': '会話タイトルの同期に失敗しました',
      'diag.titleSyncUnchanged': '命名済みタイトルが未取得のため現在の名称を維持します',
      'diag.titleSyncDone': 'タイトル同期チェックが完了しました',

      'iface.directoryGroup': '一覧とタイムライン',
      'iface.appearanceGroup': '外観と言語',
      'iface.appearanceHint': '変更はパネル全体へ即座に反映されます。',
      'iface.language': '表示言語',
      'iface.language.auto': 'システム設定に従う（{resolved}）',
      'iface.language.zh-CN': '简体中文',
      'iface.language.en': 'English',
      'iface.language.ja': '日本語',
      'iface.pageSize': 'プロジェクトごとの表示会話数',
      'iface.pageSize.5': '5 件',
      'iface.pageSize.10': '10 件',
      'iface.pageSize.20': '20 件',
      'iface.pageSize.0': 'すべて',
      'iface.density': '表示密度',
      'iface.density.comfortable': '標準',
      'iface.density.compact': 'コンパクト',
      'iface.fontScale': '文字サイズ',
      'iface.fontScale.sm': '小',
      'iface.fontScale.md': '標準',
      'iface.fontScale.lg': '大',
      'iface.collapseSteps': '途中ステップを既定で折りたたむ',
      'iface.collapseStepsHint': '連続するコマンド実行と思考メモを1行にまとめます。',
      'iface.prefsSaveFailed': '表示設定の保存に失敗しました: {error}',

      'about.aria': 'agy召喚符について',
      'about.author': '朝禊ASOGI',
      'about.github': 'GitHub リポジトリ',
      'about.updateGroup': 'バージョンと更新',
      'about.checkUpdate': '更新を確認',
      'about.checking': '確認中…',
      'about.checkingRepo': 'Git リポジトリを確認中…',
      'about.installUpdate': '差分更新を適用',
      'about.installing': '更新中…',
      'about.lastChecked': '最終確認: ',
      'about.neverChecked': '記録なし',
      'about.checkFailed': '更新確認に失敗: {error}',
      'about.installFailed': '更新適用に失敗: {error}',
      'about.rewardTitle': 'WeChat スポンサー',
      'about.rewardDesc': 'agy召喚符がお役に立ちましたら、WeChat QR コードから作者を応援いただけます。',
      'about.rewardAlt': '朝禊ASOGI WeChat QR コード',
      'about.collabGroup': '同一会話コラボレーション',
      'about.sharedContext': 'Codex 共有資料ツールを自動有効化',
      'about.sharedContextHint': 'オンにすると最初のタスクから共有資料を公開できます。オフでも手動管理・参照は可能です。',
      'about.sharedContextOn': '共有資料ツールを有効にしました',
      'about.sharedContextOff': '共有資料ツールの自動有効化をオフにしました',
      'about.shortcutsGroup': 'ショートカット',
      'about.shortcut.menuKey': '右クリック / Shift+F10',
      'about.shortcut.menuDesc': '会話やタスクの操作メニューを開きます。',
      'about.shortcut.sendKey': 'Ctrl+Enter',
      'about.shortcut.sendDesc': '返信や継続指示を送信します。',
      'about.shortcut.locateKey': 'Ctrl+K',
      'about.shortcut.locateDesc': 'コピーした会話検索キーを Antigravity に貼り付けます。',

      'update.not_checked': '未確認',
      'update.up_to_date': '最新バージョンです',
      'update.update_available': '新しいバージョンがあります',
      'update.updating': '更新をインストール中…',
      'update.updated_pending_reload': '更新完了：Antigravity を再起動または再読み込みしてください',
      'update.access_required': 'Git リポジトリにアクセスできません。認証情報を確認してください',
      'update.offline': 'オフラインのため更新を確認できません',
      'update.timeout': 'Git リポジトリへの接続がタイムアウトしました',
      'update.git_unavailable': 'Git が見つからないため更新を確認できません',
      'update.ref_missing': '設定された Git 参照がリモートに見つかりません',
      'update.busy': '別の更新確認またはインストールが進行中です',
      'update.error': '現在更新を取得できません。しばらくしてから再試行してください',
      'update.badgeAvailable': '更新あり',
      'update.badgeAvailableTip': '利用可能な更新があります',
      'update.badgeReload': '要再起動',
      'update.badgeReloadTip': '更新を適用するには再起動が必要です',

      'time.justNow': 'たった今',
      'time.minutesAgo': '{count}分前',
      'time.todayAt': '今日 {time}',
      'time.sec': '{s}秒',
      'time.minSec': '{m}分{s}秒',
      'time.hourMinSec': '{h}時間{m}分{s}秒',
      'time.resetDayHour': '{d}日{h}時間',
      'time.resetHourMin': '{h}時間{m}分',
      'time.resetMin': '{m}分',

      'toast.locateCopied': '検索キーをコピーしました。Antigravity で Ctrl+K を押して貼り付けてください',
      'toast.locateCopyFailed': '検索キーのコピーに失敗しました',
      'toast.bridgeMissing': 'パネルブリッジが未読込です。Antigravity から agy召喚符 を開き直してください',
      'error.notReady': '現在の会話を確認できません。その会話からパネルを開き直して依頼してください。',
      'error.workspaceUnavailable': '元のプロジェクトフォルダーを利用できません。Antigravity でそのプロジェクトを開き直してください。',
      'error.staleQuestion': '質問が変わりました。最新の質問を確認して返信してください。',
      'error.questionHandled': 'この質問は回答済みです。',
      'error.localChanges': 'このインストールにはローカル変更があります。変更を保護するため、クリーンなリリースを手動でインストールしてください。',
      'error.panelRequest': 'パネルのリクエストが無効です。',
      'error.emptyContent': 'タスク内容または返信を入力してください。',
      'error.bridgeMissing': 'ホストブリッジが読み込まれていません。Antigravity から開き直してください。',
      'error.disconnected': 'パネルが切断されています。再接続後にお試しください。',
      'error.daemonUnreachable': 'ローカルスケジューラから応答がありません。',
    },
  };

  // 已知系统事件标题（兼容旧 SQLite 历史记录中的中文标题）映射到词典键。
  const legacyTitleMap = {
    进展: 'kind.commentary',
    'Codex 提问': 'composer.questionTitle',
    需要你批准: 'composer.approvalTitle',
    '工作计划': 'eventTitle.workPlan',
    '运行命令': 'eventTitle.runCommand',
    '修改文件': 'eventTitle.fileChange',
    '询问反重力': 'eventTitle.askHost',
    '搜索网页': 'eventTitle.webSearch',
    '工具结果': 'eventTitle.toolResult',
    '子代理活动': 'eventTitle.subagentActivity',
    '协作工具': 'eventTitle.collabTool',
    '停止失败': 'eventTitle.stopFailed',
    '自动发布未完成': 'eventTitle.publishFailed',
    '执行失败': 'eventTitle.execFailed',
    '任务状态': 'eventTitle.taskStatus',
    思考摘要: 'kind.reasoning',
    压缩上下文: 'kind.compaction',
    实时纠偏: 'eventTitle.steer',
    反重力纠偏: 'eventTitle.steer',
    持久目标: 'eventTitle.goal',
    主脑验收通过: 'eventTitle.review_approved',
    主脑打回返工: 'eventTitle.review_rejected',
    任务说明: 'eventTitle.prompt',
    继续任务: 'eventTitle.followup',
    你的答复: 'eventTitle.userReply',
    反重力答复: 'eventTitle.hostReply',
    审批结果: 'eventTitle.approvalResult',
    工具调用: 'kind.tool',
    执行计划: 'kind.plan',
    任务计划: 'eventTitle.taskPlan',
    'Codex 正在重试': 'eventTitle.retry',
    连接器需要额外输入: 'eventTitle.connectorInput',
    需要回复: 'kind.question',
    已取消: 'status.cancelled',
    已中断: 'status.interrupted',
  };

  // 常见后端/桥接固定中文错误映射到词典键（未知原文保持透传不吞错）。
  const legacyErrorMap = {
    'Windows 商店版受应用沙箱限制；若本机访问受阻，可改用独立发行版。': 'diag.sandboxStoreHint',
    '无法确认当前对话，请从该对话重新打开右栏再派发。': 'error.notReady',
    '原项目目录已不可用；请在反重力重新打开该项目。': 'error.workspaceUnavailable',
    '问题已变更，请查看最新问题再回复。': 'error.staleQuestion',
    '这个问题已经处理。': 'error.questionHandled',
    '当前安装含本地改动，请手动安装干净的发布版，避免覆盖改动。': 'error.localChanges',
    '面板请求参数无效。': 'error.panelRequest',
    '请填写任务或回复内容。': 'error.emptyContent',
    '任务仍在启动，尚无实际 turnId，请稍后再纠偏。': 'composer.steerStarting',
    '任务正在停止或收尾，不能再纠偏。': 'composer.steerStopping',
    '纠偏轮次已变更，请先查看最新任务。': 'composer.steerStale',
    '仅运行中或等待答复的任务可实时纠偏。': 'composer.steerInactive',
    '该轮任务尚未启动或轮次不存在。': 'error.noTurn',
    '未找到该轮证据，记录可能缺失或损坏。': 'error.noEvidence',
    '本机调度服务未应答。': 'error.daemonUnreachable',
    '当前对话已切换，请重新打开派发窗口。': 'dispatch.parentSwitched',
    '正在检查或安装更新，请稍后再试。': 'update.busy',
  };

  function defaultEnv() {
    const meta = typeof window !== 'undefined' ? window.__SUMMON_PANEL_META__ : null;
    const nav = typeof navigator !== 'undefined' ? navigator : null;
    return {
      systemLocale: meta?.systemLocale,
      navLanguages: nav?.languages,
      navLanguage: nav?.language,
    };
  }

  let currentPref = 'auto';
  let currentLocale = detectLocale(defaultEnv());
  const listeners = new Set();
  let numberFmt, percentFmt, clockFmt, dateTimeFmt, shortDateFmt, listFmt, collator;

  function rebuildFormatters() {
    numberFmt = new Intl.NumberFormat(currentLocale);
    percentFmt = new Intl.NumberFormat(currentLocale, { style: 'percent', maximumFractionDigits: 1 });
    shortDateFmt = new Intl.DateTimeFormat(currentLocale, { month: 'short', day: 'numeric' });
    listFmt = new Intl.ListFormat(currentLocale);
    clockFmt = new Intl.DateTimeFormat(currentLocale, { hour: '2-digit', minute: '2-digit', hour12: false });
    dateTimeFmt = new Intl.DateTimeFormat(currentLocale, {
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    });
    collator = new Intl.Collator(currentLocale, { numeric: true, sensitivity: 'base' });
    if (typeof document !== 'undefined' && document.documentElement) {
      document.documentElement.lang = currentLocale;
    }
  }
  rebuildFormatters();

  /** 翻译指定词典键并填充 {param} 占位符；英文在 count 为 1 时自动选用 .one 单数词条。 */
  function t(key, params, fallback = key) {
    const dict = messages[currentLocale];
    const singularKey = params && String(params.count) === '1' ? key + '.one' : '';
    const resolvedKey = singularKey && Object.hasOwn(dict, singularKey) ? singularKey : key;
    const text = Object.hasOwn(dict, resolvedKey)
      ? dict[resolvedKey]
      : Object.hasOwn(messages['zh-CN'], key)
        ? messages['zh-CN'][key]
        : fallback;
    // 只替换词典中的参数，用户原文中恰好出现的参数名保持不变。
    return params ? text.replace(/\{(\w+)\}/g, (token, name) =>
      Object.hasOwn(params, name) ? String(params[name] ?? '') : token) : text;
  }

  /** 切换偏好语言（auto / zh-CN / en / ja）；实际生效语言变更时触发监听。 */
  function setLocale(pref = 'auto', env) {
    currentPref = pref || 'auto';
    const next = detectLocale({ pref: currentPref, ...(env || defaultEnv()) });
    const changed = next !== currentLocale;
    if (changed) {
      currentLocale = next;
      rebuildFormatters();
      for (const fn of listeners) {
        try { fn(currentLocale, currentPref); } catch { /* 单个视图回调异常不影响全局切换 */ }
      }
    }
    return changed;
  }

  /** 将已标注 data-i18n* 属性的静态 DOM 节点同步为当前语言。 */
  function applyDom(root = typeof document !== 'undefined' ? document : null) {
    if (!root) return;
    if (typeof document !== 'undefined' && root === document && document.title !== t('app.title')) document.title = t('app.title');
    for (const node of root.querySelectorAll('[data-i18n]')) {
      const val = t(node.dataset.i18n);
      if (node.textContent !== val) node.textContent = val;
    }
    for (const node of root.querySelectorAll('[data-i18n-placeholder]')) {
      node.setAttribute('placeholder', t(node.dataset.i18nPlaceholder));
    }
    for (const node of root.querySelectorAll('[data-i18n-aria]')) {
      node.setAttribute('aria-label', t(node.dataset.i18nAria));
    }
    for (const node of root.querySelectorAll('[data-i18n-title]')) {
      node.setAttribute('title', t(node.dataset.i18nTitle));
    }
    for (const node of root.querySelectorAll('[data-i18n-empty]')) {
      node.setAttribute('data-empty', t(node.dataset.i18nEmpty));
    }
  }

  function toDate(value) {
    if (value == null || value === '') return null;
    const d = new Date(typeof value === 'number' && value > 0 && value < 1e11 ? value * 1000 : value);
    return Number.isNaN(d.valueOf()) ? null : d;
  }

  function formatNumber(n) {
    return numberFmt.format(n);
  }

  function formatTime(value) {
    const d = toDate(value);
    return d ? clockFmt.format(d) : '';
  }

  function formatDateTime(value) {
    const d = toDate(value);
    return d ? dateTimeFmt.format(d) : '';
  }

  function formatDuration(ms) {
    if (ms == null || !Number.isFinite(+ms) || +ms < 0) return '';
    const total = Math.floor(ms / 1000);
    if (total < 60) return t('time.sec', { s: formatNumber(total) });
    if (total < 3600) {
      return t('time.minSec', {
        m: formatNumber(Math.floor(total / 60)),
        s: String(total % 60).padStart(2, '0'),
      });
    }
    return t('time.hourMinSec', {
      h: formatNumber(Math.floor(total / 3600)),
      m: formatNumber(Math.floor((total % 3600) / 60)),
      s: String(total % 60).padStart(2, '0'),
    });
  }

  function formatResetRemaining(minutes) {
    if (minutes >= 1440) {
      return t('time.resetDayHour', { d: formatNumber(Math.floor(minutes / 1440)), h: formatNumber(Math.floor((minutes % 1440) / 60)) });
    }
    if (minutes >= 60) {
      return t('time.resetHourMin', { h: formatNumber(Math.floor(minutes / 60)), m: formatNumber(minutes % 60) });
    }
    return t('time.resetMin', { m: formatNumber(minutes) });
  }

  function dayKey(d) {
    return d ? `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}` : '';
  }

  function formatRelativeTime(value, now = Date.now()) {
    const d = toDate(value);
    if (!d) return '';
    const minutes = Math.floor((now - d) / 60000);
    if (minutes < 1) return t('time.justNow');
    if (minutes < 60) return t('time.minutesAgo', { count: formatNumber(minutes) });
    const today = dayKey(new Date(now));
    return dayKey(d) === today ? t('time.todayAt', { time: clockFmt.format(d) }) : shortDateFmt.format(d);
  }

  function compareText(a, b) {
    return collator.compare(String(a || ''), String(b || ''));
  }

  /** 识别 progress 事件的语义子类型（优先结构化 subtype，兼容历史中文标题）。 */
  function progressSubtype(event) {
    if (!event || event.kind !== 'progress') return null;
    if (event.subtype) return event.subtype;
    if (event.title === '思考摘要') return 'reasoning';
    if (event.title === '压缩上下文') return 'compaction';
    if (event.title === 'Codex 正在重试') return 'retry';
    if (event.title === '任务状态') return 'status';
    if (event.title === '进展') return 'commentary';
    return String(event.text ?? '').trim() ? 'commentary' : 'reasoning';
  }

  /** 翻译系统事件标题，保留非系统自定义文本或具体命令。 */
  function translateEventTitle(event) {
    if (!event) return '';
    // 打回事件仍以「继续任务」作为后端分轮标记；界面优先看语义而非标题。
    if (['steer', 'review_approved', 'review_rejected', 'goal'].includes(event.subtype))
      return t('eventTitle.' + event.subtype);
    if (event.kind === 'message') return t('kind.message');
    if (event.kind === 'progress') {
      const sub = progressSubtype(event);
      const legacyKey = legacyTitleMap[event.title];
      if (!event.title || ['kind.commentary', 'kind.reasoning', 'kind.compaction'].includes(legacyKey)) {
        return ['commentary', 'reasoning', 'compaction'].includes(sub) ? t('kind.' + sub) : t('kind.progress');
      }
    }
    if (event.title && Object.hasOwn(legacyTitleMap, event.title)) return t(legacyTitleMap[event.title]);
    return event.title || t('kind.' + (event.kind || 'progress'));
  }

  // 仅在此兼容旧事件标题，让渲染层只依赖语义键。
  const isAnswerEvent = (event) => ['eventTitle.userReply', 'eventTitle.hostReply'].includes(legacyTitleMap[event?.title]);
  const isPromptEvent = (event) => !event?.title || legacyTitleMap[event.title] === 'eventTitle.prompt';

  /** 对已知固定系统错误提示做本地化，未知底层错误信息原样透出。 */
  function translateSystemError(raw) {
    const msg = typeof raw === 'string' ? raw : raw?.message ? String(raw.message) : '';
    if (!msg) return t('common.requestFailed');
    if (Object.hasOwn(legacyErrorMap, msg)) return t(legacyErrorMap[msg]);
    return msg;
  }

  const api = {
    SUPPORTED_LOCALES,
    messages,
    normalizeLocale,
    detectLocale,
    detectSystemLocale: () => detectLocale(defaultEnv()),
    getLocale: () => currentLocale,
    getPref: () => currentPref,
    setLocale,
    onChange: (fn) => {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    t,
    applyDom,
    formatNumber,
    formatPercent: (ratio) => percentFmt.format(ratio),
    formatList: (items) => listFmt.format(items),
    dateValue: toDate,
    formatTime,
    formatDateTime,
    formatDuration,
    formatResetRemaining,
    formatRelativeTime,
    compareText,
    progressSubtype,
    translateEventTitle,
    isAnswerEvent,
    isPromptEvent,
    translateSystemError,
  };

  if (typeof window !== 'undefined') window.summonI18n = api;
  if (typeof module === 'object' && module.exports) module.exports = api;
})();

/* 模块地图：时间线、分页、Markdown 纯逻辑 → Markdown DOM、图标 → 下拉、菜单与开关。 */
(() => {
  'use strict';

  const commonJS = typeof module === 'object' && module.exports;
  const i18n = commonJS ? module.exports : window.summonI18n;
  const { t, progressSubtype, formatNumber, dateValue } = i18n;
  // 待验收不占运行槽、不计时，也不能当作已交付。旧记录的 approval 仅用于待办筛选。
  const needsHumanInput = (task) => task?.status === 'waiting' || task?.status === 'approval';
  const needsReview = (task) => task?.status === 'review_pending';
  const isPendingTask = (task) => needsHumanInput(task) || needsReview(task);
  const isLiveTask = (task) => task?.status === 'running' || task?.status === 'waiting';
  const isDeliverable = (task) => task?.status === 'completed' && (!task.requireReview ||
    (task.reviewStatus === 'approved' && task.approvedTurnNumber === task.turnNumber));
  const isActiveTask = (t) => isLiveTask(t) || t?.status === 'queued';
  function taskDuration(task, now = Date.now()) {
    const start = task.turnStartedAt ?? (isLiveTask(task) ? task.startedAt ?? task.createdAt : null);
    // 旧快照缺结束时间也不能把验收等待时间计入执行时长。
    const end = task.finishedAt ?? (isLiveTask(task) ? now : task.updatedAt);
    const turn = start == null || end == null ? 0 : Math.max(0, end - start);
    return { turn, total: (task.priorDurationMs || 0) + turn };
  }
  function isRunningEvent(event) {
    const running = ['started', 'running', 'inProgress', 'in_progress'];
    return event.phase === 'completed' ? false : running.includes(event.phase) || running.includes(event.status);
  }
  function eventDuration(event, now = Date.now(), stopAt) {
    if (!isRunningEvent(event)) return event.durationMs ?? null;
    const start = event.startedAt ?? event.time;
    return start == null ? null : Math.max(0, (stopAt ?? now) - start);
  }
  // 断线可能让旧事件保留 started；续聊后只让属于当前轮的事件继续走时。
  function eventClock(event, task, now = Date.now()) {
    const running = isRunningEvent(event), start = event.startedAt ?? event.time;
    const previousTurn = task?.turnStartedAt != null && start != null && start < task.turnStartedAt;
    const live = running && !previousTurn && isLiveTask(task);
    const elapsed = running && !live && (previousTurn || task?.finishedAt == null)
      ? event.durationMs ?? null
      : eventDuration(event, now, live ? undefined : task?.finishedAt);
    return { live, elapsed };
  }
  // 历史数据的中文标题由 i18n 识别；压缩上下文和思考分别计数。
  // 图片在工具完成时才可能带上 media；普通步骤和图集使用不同的结构键。
  const isImage = (e) => e.kind === 'tool' && (e.subtype === 'imageView' || !!e.media?.length);
  const isStep = (e) => (e.kind === 'tool' && !isImage(e)) || ['reasoning', 'compaction'].includes(progressSubtype(e));
  // 同一条流式事件可原地更新；结构类别变了才重建，不能把旧工具按钮用来画正文。
  const eventKey = (e) => JSON.stringify([e.id, isImage(e) ? 'image' : e.kind]);

  // 以第一条步骤 ID 锚定分组：追加成员或变更运行状态不会改变组键。
  function groupTimeline(events) {
    const groups = [];
    for (const event of events) {
      if (isImage(event)) {
        // 只合并相邻查看事件，保留各自的 eventId 供桥接按原始归属取图。
        if (groups.at(-1)?.images) groups.at(-1).images.push(event);
        else groups.push({ key: 'event:' + eventKey(event), event, images: [event] });
      } else if (!isStep(event)) groups.push({ key: 'event:' + eventKey(event), event });
      else if (groups.at(-1)?.steps) groups.at(-1).steps.push(event);
      else groups.push({ key: 'steps:' + event.id, steps: [event] });
    }
    return groups;
  }
  function stepStats(steps, task, now = Date.now()) {
    let elapsed = 0, tools = 0, thoughts = 0, compactions = 0, completed = 0, current;
    for (const step of steps) {
      if (step.kind === 'tool') tools++;
      else if (progressSubtype(step) === 'compaction') compactions++;
      else if (progressSubtype(step) === 'reasoning') thoughts++;
      const timing = eventClock(step, task, now);
      if (timing.live) current = step;
      else completed++;
      elapsed += timing.elapsed ?? 0;
    }
    return { current, completed, tools, thoughts, compactions, elapsed };
  }
  const TIMELINE_PAGE = 240;
  function pageTimeline(groups, limit = TIMELINE_PAGE) {
    if (groups.length <= limit) return { before: [], after: groups, hidden: 0 };
    const after = groups.slice(-limit);
    const prompt = groups.find((g) => g.event?.kind === 'user');
    const before = prompt && !after.includes(prompt) ? [prompt] : [];
    if (before.length) after.shift();
    return { before, after, hidden: groups.length - before.length - after.length };
  }
  // 只对会话置顶；子任务维持新到旧顺序。两者都允许必保项超过上限。
  function clipPinned(items, limit, pinned, pinFirst = false) {
    if (limit === 0 && !pinFirst) return { visible: items, hidden: 0 };
    const keep = [], rest = [];
    for (const item of items) (pinned(item) ? keep : rest).push(item);
    const page = [...keep, ...(limit === 0 ? rest : rest.slice(0, Math.max(0, limit - keep.length)))];
    const kept = new Set(page);
    const visible = pinFirst ? page : items.filter((item) => kept.has(item));
    return { visible, hidden: items.length - visible.length };
  }

  // 读取时翻译，换语言后不会留下模块加载时的更新状态文案。
  const updateLabels = {};
  for (const key of Object.keys(i18n.messages.en).filter((key) => key.startsWith('update.') && !key.startsWith('update.badge')))
    Object.defineProperty(updateLabels, key.slice(7), { enumerable: true, get: () => t(key) });
  function updateNotice(status) {
    if (status === 'update_available') return { text: t('update.badgeAvailable'), label: t('update.badgeAvailableTip') };
    if (status === 'updated_pending_reload') return { text: t('update.badgeReload'), label: t('update.badgeReloadTip') };
    return null;
  }

  // 续聊入队即撤销旧交付，不能再使用 completedOnce 判断是否可解锁。
  function waitsForDeps(task, byId) {
    if (task.status !== 'queued') return false;
    if (task.waitingReason) return ['dependency', 'dependency_review'].includes(task.waitingReason);
    return task.waitingOnDeps ?? task.dependsOn?.some((id) => !isDeliverable(byId.get(id))) ?? false;
  }
  function quietMinutes(task, now = Date.now()) {
    if (task.status !== 'running' || task.stopRequested) return 0;
    // 本轮刚开始运行时不沿用排队前的旧事件时间，避免刚启动就误报静默。
    const last = dateValue(task.lastEventAt)?.getTime() || 0;
    const turn = dateValue(task.turnStartedAt)?.getTime() || 0;
    const base = Math.max(last, turn) || dateValue(task.updatedAt)?.getTime() || 0;
    const elapsed = base ? now - base : 0;
    return elapsed > 180_000 ? Math.floor(elapsed / 60_000) : 0;
  }
  function taskOverview(tasks, now = Date.now(), byId = new Map(tasks.map((task) => [task.id, task]))) {
    const counts = { running: 0, queued: 0, blocked: 0, waiting: 0, review: 0, quiet: 0 };
    for (const task of tasks) {
      if (needsReview(task)) counts.review++;
      else if (needsHumanInput(task)) counts.waiting++;
      else if (task.status === 'running') counts.running++;
      else if (task.status === 'queued') counts[waitsForDeps(task, byId) ? 'blocked' : 'queued']++;
      if (quietMinutes(task, now)) counts.quiet++;
    }
    return counts;
  }

  // 没有可用的当前对话时，右栏等待宿主；只有全局工作台默认选历史。
  function defaultSelection({currentConversationStatus,currentParent,parents,tasks,detailTaskId}) {
    if (currentConversationStatus != null) {
      const id = currentParent?.id ?? null;
      return {parentId:id,taskId:id ? tasks.find(t => t.parentId === id)?.id ?? null : null};
    }
    const selected = tasks.find(t => t.id === detailTaskId) || tasks[0];
    return {parentId:selected?.parentId ?? parents[0]?.id ?? null,taskId:selected?.id ?? null};
  }

  /* ==================== 受控 Markdown 解析与渲染引擎 ====================
   * 零外部依赖、纯 DOM 构建（禁用 innerHTML），提供：
   * 1. parseMarkdown(source)：块级 + 行内状态机解析，输出结构化 AST；
   * 2. stripMarkdown(source)：剥离 MD 语法用于目录与任务摘要纯文本预览；
   * 3. patchMarkdown / renderMarkdown：按顶级块签名增量复用 DOM，保住选区与滚动。
   * ===================================================================== */
  const mdEscape = /[!"#$%&'()*+,\-./:;<=>?@[\]\\^_`{|}~]/;
  const unescapeMarkdown = (text) => text.replace(/\\(.)/g, (match, c) => mdEscape.test(c) ? c : match);
  const runsOf = (s, i, c) => {
    let end = i + 1;
    while (s[end] === c) end++;
    return end;
  };
  function codeSpan(s, i) {
    const start = runsOf(s, i, '\x60'), size = start - i;
    for (let j = s.indexOf('\x60', start); j !== -1;) {
      const end = runsOf(s, j, '\x60');
      if (end - j === size) return { start, stop: j, end };
      j = s.indexOf('\x60', end);
    }
    return null;
  }
  const htmlTag = (tail) => tail.match(/^(?:<!--[\s\S]*?-->|<\/?[a-z][\w:-]*(?:[ \t\n]+(?:[^<>"']|"[^"]*"|'[^']*')*)?\/?>)/i)?.[0];
  // 一次配对所有文案方括号；未闭合的流式片段不会为每个左括号反复扫到末尾。
  function labelEnds(s) {
    const pending = [], ends = new Map();
    for (let i = 0; i < s.length; i++) {
      if (s[i] === '\\' && mdEscape.test(s[i + 1] || '')) i++;
      else if (s[i] === '\x60') i = (codeSpan(s, i)?.end ?? runsOf(s, i, '\x60')) - 1;
      else if (s[i] === '<') i += (htmlTag(s.slice(i))?.length ?? 1) - 1;
      else if (s[i] === '[') pending.push(i);
      else if (s[i] === ']' && pending.length) ends.set(pending.pop(), i);
    }
    return ends;
  }
  function linkSpan(s, start, i) {
    if (i == null) return null;
    if (s[i + 1] !== '(') return null;
    const label = s.slice(start, i);
    let from = i + 2, url;
    while (s[from] === ' ' || s[from] === '\t') from++;
    if (s[from] === '<') {
      const end = s.indexOf('>', from + 1);
      if (end < 0 || /[\r\n<>]/.test(s.slice(from + 1, end))) return null;
      url = s.slice(from + 1, end);
      i = end + 1;
    } else {
      let depth = 0;
      for (i = from; i < s.length; i++) {
        const c = s[i];
        if (c === '\\' && mdEscape.test(s[i + 1] || '')) i++;
        else if (c === '(') depth++;
        else if (c === ')') {
          if (!depth) break;
          depth--;
        } else if (/\s/.test(c)) break;
      }
      url = s.slice(from, i);
      if (depth) return null;
    }
    while (s[i] === ' ' || s[i] === '\t') i++;
    if (s[i] === ')') return { label, url: unescapeMarkdown(url), end: i + 1 };
    return null;
  }
  const mdSpace = (c) => !c || /\s/.test(c);
  const mdPunctuation = (c) => !!c && /[\p{P}\p{S}]/u.test(c);
  const inlineText = (text) => ({ type: 'text', text });
  const inlineNodes = (parts) => {
    const nodes = [];
    for (const part of parts) {
      if (part.marker || part.type === 'text') {
        const text = part.marker ? part.marker.repeat(part.count) : part.text;
        if (nodes.at(-1)?.type === 'text') nodes.at(-1).text += text;
        else nodes.push(inlineText(text));
      } else nodes.push(part);
    }
    return nodes;
  };
  // 先识别不可拆的代码、链接与 HTML 字面量，再按左右边界配对强调符。
  function parseInline(s, inLink = false, flatSummary = false) {
    const parts = [], openers = [];
    let text = '', labels;
    const flush = () => {
      if (text) parts.push(inlineText(text));
      text = '';
    };
    const push = (node) => { flush(); parts.push(node); };
    for (let i = 0; i < s.length;) {
      const c = s[i];
      if (c === '\\' && mdEscape.test(s[i + 1] || '')) {
        text += s[i + 1]; i += 2; continue;
      }
      // 目录只有压平后的摘要时，去掉移到句中的标题标记，代码和转义字符不受影响。
      if (flatSummary && c === '#' && mdSpace(s[i - 1])) {
        const end = runsOf(s, i, c);
        if (end - i <= 6 && mdSpace(s[end])) { i = end; continue; }
      }
      if (c === '\x60') {
        const span = codeSpan(s, i);
        if (span) {
          let code = s.slice(span.start, span.stop).replace(/\n/g, ' ');
          if (/^ .* $/.test(code) && /\S/.test(code)) code = code.slice(1, -1);
          push({ type: 'inlineCode', text: code });
          i = span.end;
        } else {
          const end = runsOf(s, i, c);
          text += s.slice(i, end); i = end;
        }
        continue;
      }
      const image = c === '!' && s[i + 1] === '[';
      if (image || (c === '[' && !inLink)) {
        const open = i + (image ? 1 : 0);
        labels ??= labelEnds(s);
        const link = linkSpan(s, open + 1, labels.get(open));
        if (link) {
          push({ type: image ? 'image' : 'link', url: link.url, children: parseInline(link.label, true) });
          i = link.end;
          continue;
        }
      }
      if (c === '<') {
        const tail = s.slice(i);
        const auto = !inLink && tail.match(/^<((?:https?:\/\/|mailto:)[^\s<>]+)>/i);
        if (auto) {
          push({ type: 'link', url: auto[1], children: [inlineText(auto[1])] });
          i += auto[0].length;
          continue;
        }
        const html = htmlTag(tail);
        if (html) {
          text += html; i += html.length; continue;
        }
      }
      if (c === '*' || c === '_' || c === '~') {
        const end = runsOf(s, i, c), size = end - i;
        if (c === '~' && size !== 2) {
          text += s.slice(i, end); i = end; continue;
        }
        const left = s[i - 1], right = s[end];
        const opens = !mdSpace(right) && (!mdPunctuation(right) || mdSpace(left) || mdPunctuation(left));
        const closes = !mdSpace(left) && (!mdPunctuation(left) || mdSpace(right) || mdPunctuation(right));
        const canOpen = opens && (c !== '_' || !closes || mdPunctuation(left));
        const canClose = closes && (c !== '_' || !opens || mdPunctuation(right));
        flush();
        let count = size;
        while (canClose && count) {
          const index = openers.findLastIndex((d) => d.marker === c && (c === '~' ||
            (!(d.canClose || canOpen) || (d.size + size) % 3 !== 0 || (d.size % 3 === 0 && size % 3 === 0))));
          if (index < 0) break;
          const opener = openers[index], use = count >= 2 && opener.count >= 2 ? 2 : 1;
          const children = inlineNodes(parts.splice(opener.index + 1));
          count -= use;
          opener.count -= use;
          openers.length = index + (opener.count ? 1 : 0);
          if (!opener.count) parts.pop();
          parts.push({ type: c === '~' ? 'del' : use === 2 ? 'strong' : 'em', children });
        }
        if (count) {
          const delimiter = { marker: c, count, size, canClose, index: parts.length };
          if (canOpen) openers.push(delimiter);
          parts.push(delimiter);
        }
        i = end;
        continue;
      }
      text += c;
      i++;
    }
    flush();
    return inlineNodes(parts);
  }

  // 表格只在代码跨度之外识别列边界；\| 在单元格内始终是字面管道符。
  function tableRow(line) {
    const s = line.trim(), cells = [];
    let cell = '';
    for (let i = 0; i < s.length; i++) {
      const c = s[i];
      if (c === '\\' && mdEscape.test(s[i + 1] || '')) cell += c + s[++i];
      else if (c === '\x60') {
        const end = codeSpan(s, i)?.end ?? runsOf(s, i, c);
        cell += s.slice(i, end).replace(/\\\|/g, '|');
        i = end - 1;
      } else if (c === '|') {
        cells.push(cell.trim());
        cell = '';
      } else cell += c;
    }
    const hasPipe = cells.length > 0;
    const trailingPipe = s.endsWith('|') && !cell;
    if (!trailingPipe) cells.push(cell.trim());
    if (s.startsWith('|')) cells.shift();
    return { cells, hasPipe, framed: s.startsWith('|') || trailingPipe };
  }
  function tableHeader(line, next) {
    if (!line.includes('|') || !next || !next.includes('-')) return null;
    const { cells, hasPipe } = tableRow(line);
    const rule = tableRow(next).cells;
    if (!hasPipe || !cells.length || cells.length !== rule.length || !rule.every((c) => /^:?-{3,}:?$/.test(c)))
      return null;
    return {
      type: 'table', head: cells.map((c) => parseInline(c)), rows: [],
      align: rule.map((c) => c.endsWith(':') ? (c.startsWith(':') ? 'center' : 'right') : c.startsWith(':') ? 'left' : null),
    };
  }
  const headingMark = (s) => s.match(/^ {0,3}(#{1,6})(?:[ \t]+(.*)|$)/);
  const fenceMark = (s) => {
    const m = s.match(/^( {0,3})(\x60{3,}|~{3,})(.*)$/);
    return m && (m[2][0] !== '\x60' || !m[3].includes('\x60')) ? m : null;
  };
  const quoteMark = (s) => s.match(/^ {0,3}>[ \t]?(.*)$/);
  const thematic = (s) => /^ {0,3}(?:(?:-[ \t]*){3,}|(?:\*[ \t]*){3,}|(?:_[ \t]*){3,})$/.test(s);
  function listMark(s) {
    const m = s.match(/^( {0,3})([-+*]|\d{1,9}[.)])(?:([ \t]+)(.*)|$)/);
    if (!m) return null;
    const [, indent, marker, gap = '', text = ''] = m;
    const ordered = marker.length > 1;
    const at = indent.length + marker.length, padding = indentWidth(gap, at);
    return { marker: marker.at(-1), ordered, start: ordered ? Number(marker.slice(0, -1)) : null,
      indent: indent.length, width: at + (padding > 4 ? 1 : padding || 1),
      text: padding > 4 ? gap.slice(1) + text : text };
  }
  const blockStart = (line) => headingMark(line) || fenceMark(line) || quoteMark(line) || thematic(line) || listMark(line);
  function indentWidth(line, col = 0) {
    const start = col;
    for (const c of line) {
      if (c !== ' ' && c !== '\t') break;
      col += c === '\t' ? 4 - col % 4 : 1;
    }
    return col - start;
  }
  function unindent(line, width) {
    if (!width) return line;
    let col = 0, i = 0;
    while (col < width && (line[i] === ' ' || line[i] === '\t')) col += line[i++] === '\t' ? 4 - col % 4 : 1;
    return ' '.repeat(Math.max(0, col - width)) + line.slice(i);
  }
  // 子块重用同一套规则；列表续行按标记的内容列退缩进，再识别嵌套结构。
  function parseList(lines, start, first) {
    const sameList = (m) => m?.indent === first.indent && m.marker === first.marker;
    const block = { type: 'list', ordered: first.ordered, start: first.start, items: [] };
    let i = start;
    while (i < lines.length && !thematic(lines[i])) {
      const m = listMark(lines[i]);
      if (!sameList(m)) break;
      i++;
      const task = m.text.match(/^\[([ xX])\](?:[ \t]+|$)/);
      const body = [task ? m.text.slice(task[0].length) : m.text];
      let lazy = !!body[0].trim() && !blockStart(body[0]);
      while (i < lines.length) {
        const line = lines[i];
        if (!line.trim()) {
          let next = i + 1;
          while (next < lines.length && !lines[next].trim()) next++;
          if (next < lines.length && indentWidth(lines[next]) >= m.width) {
            body.push(''); i = next; lazy = false; continue;
          }
          if (next < lines.length && sameList(listMark(lines[next])) && !thematic(lines[next])) i = next;
          break;
        }
        if (indentWidth(line) >= m.width) {
          const child = unindent(line, m.width);
          body.push(child);
          if (blockStart(child)) lazy = false;
        } else if (lazy && !blockStart(line) && !tableHeader(line, lines[i + 1])) body.push(line);
        else break;
        i++;
      }
      block.items.push({ checked: task ? task[1] !== ' ' : null, children: parseBlocks(body) });
    }
    return { block, end: i };
  }
  function parseBlocks(lines, flatSummary = false) {
    const blocks = [];
    for (let i = 0; i < lines.length;) {
      const line = lines[i];
      if (!line.trim()) { i++; continue; }
      const fence = fenceMark(line), heading = headingMark(line), quote = quoteMark(line);
      if (fence) {
        const [ , indent, marker, info ] = fence, code = [];
        const closes = new RegExp('^ {0,3}' + marker[0] + '{' + marker.length + ',}[ \\t]*$');
        for (i++; i < lines.length && !closes.test(lines[i]); i++) code.push(unindent(lines[i], indent.length));
        const closed = i < lines.length;
        if (closed) i++;
        blocks.push({ type: 'code', lang: info.trim().split(/\s+/, 1)[0], text: code.join('\n'), closed });
      } else if (heading) {
        const text = (heading[2] || '').replace(/(?:^|[ \t]+)#+[ \t]*$/, '').trim();
        blocks.push({ type: 'heading', level: heading[1].length, children: parseInline(text, false, flatSummary) });
        i++;
      } else if (quote) {
        const inner = [quote[1]];
        let next;
        for (i++; i < lines.length && (next = quoteMark(lines[i])); i++) inner.push(next[1]);
        blocks.push({ type: 'blockquote', children: parseBlocks(inner) });
      } else if (thematic(line)) {
        blocks.push({ type: 'hr' }); i++;
      } else {
        const marker = listMark(line);
        if (marker) {
          const list = parseList(lines, i, marker);
          blocks.push(list.block); i = list.end;
          continue;
        }
        const table = tableHeader(line, lines[i + 1]);
        if (table) {
          for (i += 2; i < lines.length && !blockStart(lines[i]); i++) {
            const { cells, hasPipe, framed } = tableRow(lines[i]);
            // 裸行须与表头列数吻合，避免把偶然出现一个管道符的正文吞进去。
            if (!hasPipe || (!framed && cells.length !== table.align.length)) break;
            table.rows.push(table.align.map((_, j) => parseInline(cells[j] || '')));
          }
          blocks.push(table);
          continue;
        }
        const para = [line];
        for (i++; i < lines.length && lines[i].trim() &&
          !blockStart(lines[i]) && !tableHeader(lines[i], lines[i + 1]); i++) para.push(lines[i]);
        blocks.push({ type: 'paragraph', children: parseInline(para.join('\n'), false, flatSummary) });
      }
    }
    return blocks;
  }
  /** 解析整段 Markdown 文本为顶级块 AST 数组（供单测与渲染复用）。 */
  function parseMarkdown(source) {
    return parseBlocks(String(source ?? '').split(/\r\n?|\n/));
  }
  const inlinePlain = (nodes) => nodes.map((n) => n.text ?? inlinePlain(n.children)).join('');
  /** 剥离 Markdown 标记，压缩为适合目录、标题与摘要展示的单行纯文本。 */
  function stripMarkdown(source, flatSummary = false) {
    const plain = (blocks) => blocks.map((b) => {
      if (b.type === 'code') return b.text.split('\n', 1)[0];
      if (b.type === 'hr') return '';
      if (b.type === 'table') return [...b.head, ...b.rows.flat()].map(inlinePlain).join(' ');
      if (b.type === 'list') return b.items.map((item) => plain(item.children)).join(' ');
      return b.type === 'blockquote' ? plain(b.children) : inlinePlain(b.children);
    }).join(' ');
    const blocks = flatSummary ? parseBlocks(String(source ?? '').split(/\r\n?|\n/), true) : parseMarkdown(source);
    return plain(blocks).replace(/\s+/g, ' ').trim();
  }

  // 只认显式白名单；文件地址只提取路径，绝不作为导航目标。
  function markdownLinkTarget(url) {
    if (!/^(?:https?|mailto|file):/i.test(url)) return null;
    try {
      const parsed = new URL(url);
      if (parsed.protocol !== 'file:') return { href: parsed.href };
      const path = decodeURIComponent(parsed.pathname);
      if (parsed.hostname) return { path: '\\\\' + parsed.hostname + path.replace(/\//g, '\\') };
      return { path: /^\/[a-z]:\//i.test(path) ? path.slice(1).replace(/\//g, '\\') : path };
    } catch { return null; }
  }

  if (commonJS) {
    module.exports = { needsHumanInput, needsReview, isDeliverable, isLiveTask, isActiveTask, taskDuration, isRunningEvent, eventClock,
      eventDuration, taskOverview, quietMinutes, waitsForDeps, isPendingTask, eventKey, groupTimeline, stepStats, pageTimeline, clipPinned, TIMELINE_PAGE,
      updateLabels, updateNotice, defaultSelection, parseMarkdown, stripMarkdown, markdownLinkTarget, i18n };
    return;
  }

  const el = (tag, cls, str) => {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (str != null) n.textContent = str;
    return n;
  };

  const codeLanguages = { js: 'JavaScript', javascript: 'JavaScript', ts: 'TypeScript', typescript: 'TypeScript',
    pwsh: 'PowerShell', ps1: 'PowerShell', powershell: 'PowerShell', py: 'Python', python: 'Python',
    sh: 'Shell', bash: 'Bash', json: 'JSON', html: 'HTML', css: 'CSS', sql: 'SQL', md: 'Markdown',
    text: '', txt: '', plaintext: '' };
  function renderInline(parent, nodes, state) {
    for (const node of nodes) {
      const { type, text, children, url } = node;
      if (type === 'text') parent.append(document.createTextNode(text));
      else if (type === 'inlineCode') parent.append(el('code', '', text));
      else {
        let n;
        if (type === 'image') {
          // 保留替代文字，不下载图片，也不把图片 URL 放进 DOM。
          n = el('span', 'md-image-ref', t('md.imageRef', { alt: inlinePlain(children) || t('md.unnamedImage') }));
        } else if (type === 'link') {
          const dest = markdownLinkTarget(url);
          if (dest?.href) {
            n = el('a', 'md-link');
            Object.assign(n, { href: dest.href, title: url, target: '_blank', rel: 'noopener noreferrer' });
            n.onclick = (e) => {
              if (!state.options.onLinkClick) return;
              e.preventDefault();
              state.options.onLinkClick(dest.href);
            };
          } else if (dest?.path && state.options.onCopyPath) {
            n = el('button', 'md-file-ref', inlinePlain(children) || dest.path);
            n.type = 'button';
            n.title = dest.path;
            n.setAttribute('aria-label', t('md.copyPathAria', { path: dest.path }));
            n.onclick = () => state.options.onCopyPath?.(dest.path);
          } else n = el('span', dest?.path ? 'md-file-ref' : '');
          if (!n.textContent) {
            if (children.length) renderInline(n, children, state);
            else n.textContent = dest?.path || url;
          }
        } else {
          n = el(type);
          renderInline(n, children, state);
        }
        parent.append(n);
      }
    }
  }
  function renderBlock(block, state) {
    if (block.type === 'code') {
      const code = el('div', 'code-block'), head = el('div', 'code-head');
      const lang = (Object.hasOwn(codeLanguages, block.lang.toLowerCase()) ? codeLanguages[block.lang.toLowerCase()] : block.lang) || t('md.plainText');
      const pre = el('pre');
      pre.append(el('code', '', block.text));
      pre.tabIndex = 0;
      pre.setAttribute('aria-label', t('md.codeAria', { lang }));
      head.append(el('span', 'code-lang', lang));
      const copy = el('button', 'event-copy', t('md.copyCode'));
      copy.type = 'button';
      copy.disabled = !state.options.onCopyCode;
      copy.onclick = () => state.options.onCopyCode?.(block.text);
      head.append(copy);
      code.append(head, pre);
      return code;
    }
    if (block.type === 'table') {
      const wrap = el('div', 'table-scroll'), table = el('table');
      const head = el('thead'), body = el('tbody');
      wrap.tabIndex = 0;
      wrap.setAttribute('role', 'region');
      wrap.setAttribute('aria-label', t('md.tableAria'));
      const row = (cells, tag) => {
        const tr = el('tr');
        cells.forEach((content, i) => {
          const cell = el(tag, block.align[i] ? 'md-align-' + block.align[i] : '');
          if (tag === 'th') cell.scope = 'col';
          renderInline(cell, content, state);
          tr.append(cell);
        });
        return tr;
      };
      head.append(row(block.head, 'th'));
      for (const cells of block.rows) body.append(row(cells, 'td'));
      table.append(head, body);
      wrap.append(table);
      return wrap;
    }
    if (block.type === 'list') {
      const list = el(block.ordered ? 'ol' : 'ul');
      if (block.ordered) list.start = block.start;
      for (const item of block.items) {
        const li = el('li', item.checked == null ? '' : 'md-task');
        if (item.checked == null) li.append(...item.children.map((b) => renderBlock(b, state)));
        else {
          const check = el('input', 'md-check');
          Object.assign(check, { type: 'checkbox', checked: item.checked, disabled: true });
          check.setAttribute('aria-label', item.checked ? t('md.taskDone') : t('md.taskTodo'));
          const content = el('div', 'md-task-body');
          content.append(...item.children.map((b) => renderBlock(b, state)));
          li.append(check, content);
        }
        list.append(li);
      }
      return list;
    }
    if (block.type === 'hr') return el('hr');
    if (block.type === 'blockquote') {
      const quote = el('blockquote');
      quote.append(...block.children.map((b) => renderBlock(b, state)));
      return quote;
    }
    const n = el(block.type === 'heading' ? 'h' + block.level : 'p');
    renderInline(n, block.children, state);
    return n;
  }
  /**
   * 将 Markdown 增量补丁更新到指定容器：
   * 仅替换/追加尾部发生变化的顶级块，稳定前缀节点原地保留，避免流式输出重置选区与滚动条。
   */
  const markdownState = new WeakMap();
  function fadeBlock(node) {
    node.classList.add('stream-in');
    // 不在历史节点保留动画类，设置页返回或减弱动态效果切换时不能重播。
    setTimeout(() => node.classList.remove('stream-in'), 220);
  }
  // 只对真实追加的字串做短暂淡入。尾部使用独立 span，原 Text 不换节点；
  // 动画结束按原顺序合并。若选区落在尾巴上，等用户移开选区再回收它。
  function appendTail(node, delta, animate) {
    if (!delta) return;
    if (!animate) {
      if (node.lastChild?.nodeType === Node.TEXT_NODE) node.lastChild.appendData(delta);
      else node.append(document.createTextNode(delta));
      return;
    }
    const tail = el('span', 'stream-in', delta);
    node.append(tail);
    const merge = () => {
      const selection = window.getSelection();
      if (tail.isConnected && !selection?.isCollapsed && selection?.containsNode(tail, true)) {
        document.addEventListener('selectionchange', merge, { once: true });
        return;
      }
      const prev = tail.previousSibling;
      if (prev?.nodeType === Node.TEXT_NODE) {
        prev.appendData(delta);
        tail.remove();
      } else tail.replaceWith(document.createTextNode(delta));
    };
    // 即使后台标签页暂停动画，或系统中途开启减少动态效果，也能清理临时节点。
    setTimeout(merge, 220);
  }
  function extendBlock(node, before, block, state, animate) {
    if (!before || !block || before.type !== block.type) return false;
    if (block.type === 'paragraph' && block.children.length === 1 && block.children[0].type === 'text' &&
        before.children.length === 1 && before.children[0].type === 'text') {
      const text = block.children[0].text, prefix = before.children[0].text;
      if (!text.startsWith(prefix)) return false;
      appendTail(node, text.slice(prefix.length), animate);
      return true;
    }
    if (block.type === 'list' && block.items.length > before.items.length &&
        JSON.stringify({ ...block, items: block.items.slice(0, before.items.length) }) === JSON.stringify(before)) {
      const extra = renderBlock({ ...block, items: block.items.slice(before.items.length) }, state);
      for (const item of [...extra.children]) {
        if (animate) fadeBlock(item);
        node.append(item);
      }
      return true;
    }
    // 未闭合围栏在下一帧仍可能继续增长，原位补齐以保住焦点、滚动条及复制内容。
    if (block.type === 'code' && before.lang === block.lang && block.text.startsWith(before.text)) {
      node.querySelector('code').firstChild?.appendData(block.text.slice(before.text.length));
      if (!before.text) node.querySelector('code').textContent = block.text;
      node.querySelector('button').onclick = () => state.options.onCopyCode?.(block.text);
      return true;
    }
    if (block.type === 'table' && block.rows.length > before.rows.length &&
        JSON.stringify({ ...block, rows: block.rows.slice(0, before.rows.length) }) === JSON.stringify(before)) {
      const extra = renderBlock({ ...block, rows: block.rows.slice(before.rows.length) }, state);
      node.querySelector('tbody').append(...extra.querySelector('tbody').children);
      return true;
    }
    return false;
  }
  function patchMarkdown(container, source, options = {}) {
    source = String(source ?? '');
    let state = markdownState.get(container);
    if (!state) {
      state = { options, signatures: [] };
      markdownState.set(container, state);
      container.classList.add('prose');
      container.replaceChildren();
    }
    const sameControls = !!state.options.onCopyCode === !!options.onCopyCode &&
      !!state.options.onCopyPath === !!options.onCopyPath;
    state.options = options;
    if (state.source === source && sameControls) return container;
    const blocks = parseMarkdown(source), signatures = blocks.map((b) => JSON.stringify(b));
    // 不重挂稳定前缀：保留浏览器管理的选区、焦点与代码/表格滚动位置。
    let keep = 0;
    while (sameControls && keep < signatures.length && signatures[keep] === state.signatures[keep]) keep++;
    const animate = options.stream && !document.hidden && !matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (sameControls && extendBlock(container.children[keep], state.blocks?.[keep], blocks[keep], state, animate)) keep++;
    while (container.children.length > keep) container.lastElementChild.remove();
    const tail = document.createDocumentFragment();
    for (let i = keep; i < blocks.length; i++) {
      const node = renderBlock(blocks[i], state);
      if (animate && i >= state.signatures.length) fadeBlock(node);
      tail.append(node);
    }
    state.blocks = blocks;
    container.append(tail);
    state.source = source;
    state.signatures = signatures;
    return container;
  }
  function renderMarkdown(source, options) {
    return patchMarkdown(el('div'), source, options);
  }
  function symbol(id) {
    const ns = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(ns, 'svg'), use = document.createElementNS(ns, 'use');
    svg.setAttribute('class', id === 'go' ? 'ico chevron' : 'ico');
    svg.setAttribute('aria-hidden', 'true');
    svg.setAttribute('viewBox', '0 0 24 24');
    use.setAttribute('href', '#icon-' + id);
    svg.append(use);
    return svg;
  }

  // 顶层浮窗不受目录、设置页和 modal 的滚动裁切。只在打开期间监听外部事件。
  let activePopup;
  function createPopup(node) {
    node.popover = 'manual';
    let listeners, opener, onClose;
    function close(restore = true) {
      if (!listeners) return;
      listeners.abort();
      listeners = null;
      node.hidePopover();
      node.remove();
      activePopup = null;
      onClose?.();
      if (restore && opener.isConnected && opener.getClientRects().length)
        opener.focus({ preventScroll: true });
    }
    function open(anchor, { point, keyboard = false, closed } = {}) {
      activePopup?.(false);
      opener = anchor;
      onClose = closed;
      activePopup = close;
      listeners = new AbortController();
      const { signal } = listeners;
      node.toggleAttribute('data-keyboard', keyboard);
      (anchor.closest('dialog[open]') || document.getElementById('hud-shell')).append(node);
      node.showPopover();
      // 先量自然尺寸，再在可用的一侧限高；菜单内容自己滚动。
      const margin = 8, gap = 5;
      const root = document.documentElement;
      const width = root.clientWidth, height = root.clientHeight;
      const a = anchor.getBoundingClientRect();
      node.style.minWidth = Math.min(point ? 202 : Math.max(a.width, 174), width - 2 * margin) + 'px';
      node.style.maxWidth = Math.max(0, width - 2 * margin) + 'px';
      node.style.maxHeight = 'min(360px, calc(100dvh - 16px))';
      const naturalHeight = node.offsetHeight;
      const below = point ? point.y : a.bottom + gap, above = point ? point.y : a.top - gap;
      const flip = height - margin - below < naturalHeight && above - margin > height - margin - below;
      const space = flip ? above - margin : height - margin - below;
      node.style.maxHeight = Math.max(0, Math.min(360, space)) + 'px';
      const w = node.offsetWidth, h = node.offsetHeight;
      const left = Math.max(margin, Math.min(point?.x ?? a.left, width - margin - w));
      const top = Math.max(margin, Math.min(flip ? above - h : below, height - margin - h));
      node.style.left = left + 'px';
      node.style.top = top + 'px';
      node.style.setProperty('--hud-popup-origin', Math.max(0, Math.min(w, (point?.x ?? a.left + a.width / 2) - left)) + 'px ' + (flip ? 'bottom' : 'top'));
      document.addEventListener('pointerdown', (e) => {
        if (!node.contains(e.target) && !anchor.contains(e.target)) close(node.contains(document.activeElement));
      }, { capture: true, signal });
      document.addEventListener('focusin', (e) => {
        if (!node.contains(e.target) && !anchor.contains(e.target)) close(false);
      }, { signal });
      // 忽略打开前已排队的 scroll 事件；只要锚点的滚动容器后来移动，就关闭菜单。
      const scrollPositions = new Map();
      for (let parent = anchor.parentElement; parent; parent = parent.parentElement)
        scrollPositions.set(parent, [parent.scrollLeft, parent.scrollTop]);
      document.addEventListener('scroll', (e) => {
        const scroller = e.target === document ? document.scrollingElement : e.target;
        const position = scrollPositions.get(scroller);
        if (position && (position[0] !== scroller.scrollLeft || position[1] !== scroller.scrollTop))
          close();
      }, { capture: true, signal });
      document.addEventListener('wheel', (e) => {
        if (!node.contains(e.target)) close();
      }, { capture: true, passive: true, signal });
      window.addEventListener('resize', () => close(), { signal });
      anchor.closest('dialog')?.addEventListener('close', () => close(false), { signal });
    }
    return { open, close, get opened() { return !!listeners; } };
  }

  let selectId = 0;
  function createCustomSelect({ id, label, prefix, options, value = '', onChange }) {
    const trigger = el('button', 'select-trigger');
    trigger.type = 'button';
    if (id) trigger.id = id;
    trigger.setAttribute('role', 'combobox');
    trigger.setAttribute('aria-label', label);
    trigger.setAttribute('aria-haspopup', 'listbox');
    trigger.setAttribute('aria-expanded', 'false');
    const current = el('span', 'select-value'), arrow = symbol('down');
    arrow.classList.add('select-arrow');
    if (prefix) trigger.append(el('span', 'select-prefix', prefix));
    trigger.append(current, arrow);
    const menu = el('div', 'ui-overlay select-menu'), search = el('input', 'select-search'),
      list = el('div', 'select-options'), empty = el('p', 'select-empty', t('common.noMatchOption'));
    list.id = 'select-list-' + ++selectId;
    list.setAttribute('role', 'listbox');
    list.setAttribute('aria-label', label);
    trigger.setAttribute('aria-controls', list.id);
    search.type = 'search';
    search.placeholder = t('common.searchOptions');
    search.setAttribute('role', 'combobox');
    search.setAttribute('aria-label', t('common.searchField', { label }));
    search.setAttribute('aria-autocomplete', 'list');
    search.setAttribute('aria-expanded', 'true');
    search.setAttribute('aria-controls', list.id);
    menu.append(search, list, empty);
    const popup = createPopup(menu);
    let all = options, visible = [], index = 0;
    value = String(value);
    function paintValue() {
      // 紧凑工具条可给触发器更短的标签，选项本身仍保留完整说明。
      const selected = all.find((o) => String(o.value) === value);
      const text = selected?.shortLabel ?? selected?.label ?? t('common.selectOption');
      current.textContent = text;
      trigger.title = text;
    }
    function highlight(next, scroll = true) {
      index = visible.length ? (next + visible.length) % visible.length : -1;
      [...list.children].forEach((n, i) => n.toggleAttribute('data-active', i === index));
      const opt = list.children[index];
      for (const n of [trigger, search]) {
        if (opt) n.setAttribute('aria-activedescendant', opt.id);
        else n.removeAttribute('aria-activedescendant');
      }
      // 只调整浮层内部列表，避免 scrollIntoView 连带滚动底下的工作台。
      if (scroll && opt) {
        const bounds = list.getBoundingClientRect(), item = opt.getBoundingClientRect();
        if (item.top < bounds.top) list.scrollTop -= bounds.top - item.top;
        else if (item.bottom > bounds.bottom) list.scrollTop += item.bottom - bounds.bottom;
      }
    }
    function setValue(next) {
      const v = String(next);
      if (v !== value) { value = v; paintValue(); }
    }
    function select(i) {
      if (!visible[i]) return;
      const next = String(visible[i].value), changed = value !== next;
      setValue(next);
      popup.close();
      if (changed) onChange?.(value);
    }
    function paintOptions() {
      const terms = search.value.trim().toLowerCase().split(/\s+/).filter(Boolean);
      visible = all.filter((o) => terms.every((term) =>
        [o.label, o.hint, o.value].join(' ').toLowerCase().includes(term)));
      list.replaceChildren(...visible.map((o, i) => {
        const row = el('div', 'select-option'), copy = el('span', 'select-option-copy');
        row.id = list.id + '-' + i;
        row.setAttribute('role', 'option');
        const selected = String(o.value) === value;
        row.setAttribute('aria-selected', selected);
        copy.append(el('span', '', o.label));
        if (o.hint) copy.append(el('small', '', o.hint));
        row.append(copy);
        if (selected) row.append(symbol('check'));
        row.addEventListener('pointerdown', (e) => e.preventDefault());
        row.onclick = () => select(i);
        return row;
      }));
      empty.hidden = !!visible.length;
      highlight(Math.max(0, visible.findIndex((o) => String(o.value) === value)), false);
    }
    function open(keyboard, start) {
      search.value = '';
      search.hidden = all.length < 7;
      paintOptions();
      trigger.setAttribute('aria-expanded', 'true');
      popup.open(trigger, { keyboard, closed: () => {
        trigger.setAttribute('aria-expanded', 'false');
        trigger.removeAttribute('aria-activedescendant');
      } });
      (search.hidden ? trigger : search).focus({ preventScroll: true });
      highlight(start === 'last' ? visible.length - 1 : start === 'first' ? 0 : index);
    }
    function keydown(e) {
      if (e.isComposing) return;
      const key = e.key;
      if (key === 'Tab' && popup.opened) {
        popup.close();
        return;
      }
      if (key === ' ' && e.target === search) return;
      if (!['ArrowDown', 'ArrowUp', 'Home', 'End', 'Enter', ' ', 'Escape'].includes(key)) return;
      if (!popup.opened && key === 'Escape') return;
      e.preventDefault();
      e.stopPropagation();
      if (!popup.opened) return open(true, key === 'Home' ? 'first' : key === 'End' ? 'last' : undefined);
      if (key === 'Escape') popup.close();
      else if (key === 'Enter' || key === ' ') select(index);
      else highlight(key === 'Home' ? 0 : key === 'End' ? visible.length - 1 :
        index + (key === 'ArrowDown' ? 1 : -1));
    }
    trigger.onclick = (e) => popup.opened ? popup.close() : open(e.detail === 0);
    trigger.addEventListener('keydown', keydown);
    search.addEventListener('keydown', keydown);
    search.oninput = paintOptions;
    paintValue();
    return { el: trigger, setValue, get value() { return value; }, setOptions(next, wanted = value) {
      popup.close(false);
      all = next;
      value = String(wanted);
      paintValue();
    } };
  }

  // 右键菜单用真正的按钮和 roving tabindex，键盘与鼠标共享同一组选项。
  function createContextMenu() {
    const menu = el('div', 'ui-overlay context-menu');
    menu.setAttribute('role', 'menu');
    const popup = createPopup(menu);
    let rows = [], index = 0;
    function focus(i) {
      index = (i + rows.length) % rows.length;
      rows.forEach((row, j) => row.tabIndex = j === index ? 0 : -1);
      const row = rows[index];
      if (!row) return;
      row.focus({ preventScroll: true });
      if (row.offsetTop < menu.scrollTop) menu.scrollTop = row.offsetTop;
      else if (row.offsetTop + row.offsetHeight > menu.scrollTop + menu.clientHeight)
        menu.scrollTop = row.offsetTop + row.offsetHeight - menu.clientHeight;
    }
    menu.addEventListener('keydown', (e) => {
      if (!['ArrowUp', 'ArrowDown', 'Home', 'End', 'Escape', 'Tab'].includes(e.key)) return;
      if (e.key !== 'Tab') e.preventDefault();
      e.stopPropagation();
      if (e.key === 'Escape' || e.key === 'Tab') popup.close();
      else focus(e.key === 'Home' ? 0 : e.key === 'End' ? rows.length - 1 :
        index + (e.key === 'ArrowDown' ? 1 : -1));
    });
    function bind(anchor, getItems) {
      anchor.setAttribute('aria-haspopup', 'menu');
      anchor.setAttribute('aria-keyshortcuts', 'Shift+F10 ContextMenu');
      function show(e, keyboard) {
        e.preventDefault();
        popup.close(false);
        rows = getItems().map(({ label, action, badge, danger }) => {
          const row = el('button', danger ? 'menu-item danger' : 'menu-item');
          row.type = 'button';
          row.setAttribute('role', 'menuitem');
          row.append(el('span', '', label));
          if (badge != null) row.append(el('span', 'count', String(badge)));
          row.onclick = () => { popup.close(); action(); };
          return row;
        });
        menu.replaceChildren(...rows);
        menu.setAttribute('aria-label', t('common.actionMenu'));
        const a = anchor.getBoundingClientRect();
        popup.open(anchor, { keyboard, point: keyboard ?
          { x: a.left + 12, y: a.bottom } : { x: e.clientX, y: e.clientY } });
        focus(0);
      }
      anchor.addEventListener('contextmenu', (e) => show(e, e.button !== 2 && !e.clientX && !e.clientY));
      anchor.addEventListener('keydown', (e) => {
        if (e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10')) show(e, true);
      });
    }
    return { bind, close: popup.close };
  }

  function createToggleSwitch(label, checked, onChange) {
    const control = el('button', 'toggle-switch');
    control.type = 'button';
    control.setAttribute('role', 'switch');
    control.setAttribute('aria-label', label);
    const setChecked = (value) => control.setAttribute('aria-checked', !!value);
    setChecked(checked);
    control.onclick = () => {
      const next = control.getAttribute('aria-checked') !== 'true';
      setChecked(next);
      onChange(next);
    };
    return { el: control, setChecked };
  }

  window.summonUI = { symbol, createCustomSelect, createContextMenu, createToggleSwitch, isLiveTask, needsHumanInput, needsReview, isDeliverable,
    isActiveTask, taskDuration, isRunningEvent, eventClock, isImage, groupTimeline, stepStats,
    eventKey, pageTimeline, clipPinned, TIMELINE_PAGE, updateLabels, updateNotice, defaultSelection,
    taskOverview, quietMinutes, waitsForDeps, isPendingTask, parseMarkdown, stripMarkdown, renderMarkdown, patchMarkdown,
    closePopup: (restore) => activePopup?.(restore) };
})();
