import type { OutputData } from '../core/types.js'
import type { MetricsSeriesResponse, RegisteredProcessSummary } from '../services/agent-client.js'
import type { PassiveInspectorSnapshot } from '../services/passive-inspector-sampler.js'
import type { NodeProcess } from '../shared/command.js'
import { getCliVersion } from '../shared/version.js'
import type { AgentObservation, DashboardSample } from './model.js'
import {
	actions,
	appendSample,
	buildSample,
	enumFields,
	filterProcesses,
	mergeSeriesSamples,
	osc52CopySequence,
	validateParameters,
} from './model.js'
import { filterPaletteActions } from './observatory.js'
import type { ChartStyle, ScaleMode, TimeWindowMs } from './trend.js'

export interface HistoryListItem {
	id: string
	timestamp: string
	pid?: number
	command: string
	success: boolean
	dataSource?: string
	artifacts: string[]
	elapsedMs?: number
}

export interface DetailedErrorItem {
	timestamp?: number
	name: string
	message: string
	stack?: string
}

export interface DetailedTimerItem {
	id?: number
	name?: string
	stack?: string
	destroyed?: boolean
}

export interface RegisteredProcessBadge {
	subjects: string[]
	cpuLoad?: number
	rss?: number
}

export type ProcessSortMode = 'sdk' | 'pid' | 'stime'

export interface ControllerDependencies {
	getProcesses: () => NodeProcess[] | Promise<NodeProcess[]>
	listRegisteredProcesses?: (signal?: AbortSignal) => Promise<RegisteredProcessSummary[] | null>
	getProcessInfo: (pid: number, signal?: AbortSignal) => Promise<AgentObservation | null>
	getSeries?: (
		pid: number,
		query: { windowMs: number; since: number },
		signal?: AbortSignal
	) => Promise<MetricsSeriesResponse | null>
	sampleInspector?: (pid: number, signal?: AbortSignal) => Promise<PassiveInspectorSnapshot>
	releasePassiveSampler?: () => Promise<void>
	copyToClipboard?: (osc52Sequence: string) => void
	execute: (
		command: string,
		options: Record<string, unknown>,
		settings: {
			pid: number
			timeout?: number
			signal?: AbortSignal
			recordHistory?: boolean
			onEvent?: (event: { message?: string }) => void
		}
	) => Promise<OutputData>
	now?: () => number
	pollInterval?: number
	defaultDir?: string
	initialChartStyle?: ChartStyle
	cliVersion?: string
}

export type WorkspaceTab = 'overview' | 'cpu' | 'memory' | 'errors' | 'timers' | 'artifacts'
export type WorkspaceArea = 'overview' | 'tasks' | 'parameters' | 'artifacts'
export interface RecentArtifact {
	path: string
	command: string
	timestamp: string
	source: string
	pid?: number
	recordId?: string
}

export interface TuiState {
	step: 'select' | 'status' | 'collect' | 'running' | 'result' | 'history'
	workspaceTab?: WorkspaceTab
	workspaceArea?: WorkspaceArea
	artifacts?: RecentArtifact[]
	artifactIndex?: number
	artifactWarning?: string
	copyNotice?: string
	cancelling?: boolean
	closing?: boolean
	processes: NodeProcess[]
	registeredPids?: Record<number, RegisteredProcessBadge>
	processSort?: ProcessSortMode
	processIndex: number
	query: string
	queryCursor?: number
	searching: boolean
	loading: boolean
	selected?: NodeProcess
	samples: DashboardSample[]
	actionIndex: number
	fields: Record<string, string>
	fieldIndex: number
	fieldCursor?: number
	focus: 'actions' | 'parameters'
	error?: string
	result?: OutputData
	showRawJson?: boolean
	resultQuery?: string
	resultSearching?: boolean
	resultMatchIndex?: number
	historyRecords?: HistoryListItem[]
	historyIndex?: number
	historyFilterPid?: boolean
	compareSelectedIds?: string[]
	historyNotice?: string
	tabErrors?: DetailedErrorItem[]
	tabErrorIndex?: number
	tabErrorExpanded?: boolean
	tabTimers?: DetailedTimerItem[]
	tabTimerIndex?: number
	tabTimerExpanded?: boolean
	progress: string
	elapsedMs: number
	help: boolean
	expanded: boolean
	scroll: number
	manualScroll?: boolean
	chartStyle?: ChartStyle
	windowMs?: TimeWindowMs
	scaleMode?: ScaleMode
	paused?: boolean
	pausedAt?: number
	paletteOpen?: boolean
	paletteQuery?: string
	paletteCursor?: number
	paletteIndex?: number
	cliVersion?: string
}

export class TuiController {
	private state: TuiState = {
		step: 'select',
		processes: [],
		registeredPids: {},
		processSort: 'sdk',
		processIndex: 0,
		query: '',
		queryCursor: 0,
		searching: false,
		loading: false,
		samples: [],
		actionIndex: 1,
		fields: { ...actions[1].defaults },
		workspaceTab: 'overview',
		workspaceArea: 'overview',
		artifacts: [],
		artifactIndex: 0,
		fieldIndex: 0,
		fieldCursor: Array.from(Object.values(actions[1].defaults)[0] ?? '').length,
		focus: 'actions',
		showRawJson: false,
		resultQuery: '',
		resultSearching: false,
		resultMatchIndex: 0,
		historyRecords: [],
		historyIndex: 0,
		historyFilterPid: false,
		compareSelectedIds: [],
		tabErrors: [],
		tabErrorIndex: 0,
		tabErrorExpanded: false,
		tabTimers: [],
		tabTimerIndex: 0,
		tabTimerExpanded: false,
		progress: '',
		elapsedMs: 0,
		help: false,
		expanded: false,
		scroll: 0,
		chartStyle: 'braille',
		windowMs: 60_000,
		scaleMode: 'baseline',
		paused: false,
		paletteOpen: false,
		paletteQuery: '',
		paletteCursor: 0,
		paletteIndex: 0,
	}
	private listeners = new Set<() => void>()
	private sampleTimer?: ReturnType<typeof setTimeout>
	private elapsedTimer?: ReturnType<typeof setInterval>
	private sampleAbort?: AbortController
	private runAbort?: AbortController
	private sampleEpoch = 0
	private operationEpoch = 0
	private refreshEpoch = 0
	private disposed = false
	private activeExecution?: Promise<OutputData>
	private activeSampling?: Promise<void>
	private closingPromise?: Promise<void>
	private lastSeriesAt = 0
	private lastTimerPreviewAt = 0
	private readonly now: () => number

	constructor(private readonly dependencies: ControllerDependencies) {
		this.now = dependencies.now ?? Date.now
		const initialFields = this.defaultFieldsFor(1)
		this.state = {
			...this.state,
			fields: initialFields,
			fieldCursor: this.cursorEndFor(initialFields, 0),
			cliVersion: dependencies.cliVersion ?? getCliVersion(),
			...(dependencies.initialChartStyle ? { chartStyle: dependencies.initialChartStyle } : {}),
		}
	}

	private defaultFieldsFor(actionIndex: number): Record<string, string> {
		const base = { ...actions[actionIndex].defaults }
		if ('dir' in base && this.dependencies.defaultDir) base.dir = this.dependencies.defaultDir
		return base
	}

	private cursorEndFor(fields: Record<string, string>, index: number): number {
		const key = Object.keys(fields)[index]
		return Array.from(fields[key] ?? '').length
	}

	private sortProcesses(
		processes: NodeProcess[],
		registeredPids: Record<number, RegisteredProcessBadge>,
		sort: ProcessSortMode
	): NodeProcess[] {
		return [...processes].sort((a, b) => {
			if (sort === 'sdk') {
				const aSdk = registeredPids[a.pid] ? 1 : 0
				const bSdk = registeredPids[b.pid] ? 1 : 0
				if (aSdk !== bSdk) return bSdk - aSdk
			} else if (sort === 'stime') {
				const cmp = (b.stime || '').localeCompare(a.stime || '')
				if (cmp !== 0) return cmp
			}
			return a.pid - b.pid
		})
	}

	// 快照对象在状态变化前保持同一引用，供 React 的外部 store 订阅使用。
	getSnapshot = (): TuiState => this.state
	subscribe = (listener: () => void) => {
		this.listeners.add(listener)
		return () => {
			this.listeners.delete(listener)
		}
	}

	private update(patch: Partial<TuiState>) {
		if (this.disposed) return
		this.state = { ...this.state, ...(patch.scroll === 0 ? { manualScroll: false } : {}), ...patch }
		for (const listener of this.listeners) listener()
	}

	async refreshProcesses(preferredPid?: number) {
		const epoch = ++this.refreshEpoch
		this.update({ loading: true, error: undefined })
		try {
			const [rawProcesses, registered] = await Promise.all([
				Promise.resolve(this.dependencies.getProcesses()),
				this.dependencies.listRegisteredProcesses?.().catch(() => null) ?? Promise.resolve(null),
			])
			const filtered = rawProcesses.filter((proc) => proc.pid !== process.pid)
			if (epoch !== this.refreshEpoch) return
			const registeredPids: Record<number, RegisteredProcessBadge> = {}
			for (const item of registered ?? []) {
				registeredPids[item.pid] = {
					subjects: item.registered_subjects,
					cpuLoad: item.latest?.cpu_load,
					rss: item.latest?.rss,
				}
			}
			const processes = this.sortProcesses(filtered, registeredPids, this.state.processSort ?? 'sdk')
			const count = filterProcesses(processes, this.state.query).length
			this.update({
				processes,
				registeredPids,
				processIndex: Math.max(0, Math.min(this.state.processIndex, count - 1)),
				loading: false,
			})
			// demo 和 --pid 必须绑定明确目标，不能把列表中的其他后台 Node 服务当作示例。
			if (preferredPid !== undefined) {
				const target = processes.find((proc) => proc.pid === preferredPid)
				if (target) this.selectProcess(target)
				else this.update({ error: `未找到 Node.js 进程 ${preferredPid}；目标可能已退出，请启动后按 R 刷新。` })
			}
		} catch (error) {
			if (epoch === this.refreshEpoch)
				this.update({
					loading: false,
					error: `获取进程失败: ${error instanceof Error ? error.message : String(error)}`,
				})
		}
	}

	cycleProcessSort() {
		const order: ProcessSortMode[] = ['sdk', 'pid', 'stime']
		const current = this.state.processSort ?? 'sdk'
		const next = order[(order.indexOf(current) + 1) % order.length]
		const processes = this.sortProcesses(this.state.processes, this.state.registeredPids ?? {}, next)
		this.update({ processSort: next, processes, processIndex: 0, scroll: 0 })
	}

	selectProcess(proc: NodeProcess) {
		if (this.state.step === 'running' || this.state.closing) return
		this.stopSampling()
		this.cancelOperation()
		this.lastSeriesAt = 0
		this.lastTimerPreviewAt = 0
		const fields = this.defaultFieldsFor(1)
		this.update({
			selected: proc,
			cancelling: false,
			paletteOpen: false,
			paletteQuery: '',
			paletteCursor: 0,
			paletteIndex: 0,
			workspaceTab: 'overview',
			workspaceArea: 'overview',
			actionIndex: 1,
			fields,
			fieldIndex: 0,
			fieldCursor: this.cursorEndFor(fields, 0),
			step: 'status',
			samples: [],
			result: undefined,
			showRawJson: false,
			resultQuery: '',
			resultSearching: false,
			tabErrors: [],
			tabTimers: [],
			tabErrorIndex: 0,
			tabTimerIndex: 0,
			tabErrorExpanded: false,
			tabTimerExpanded: false,
			copyNotice: undefined,
			error: undefined,
			elapsedMs: 0,
			scroll: 0,
			expanded: false,
			searching: false,
			focus: 'actions',
		})
		void this.refreshArtifacts()
		this.startSampling()
	}

	private stopSampling() {
		++this.sampleEpoch
		clearTimeout(this.sampleTimer)
		this.sampleAbort?.abort()
	}

	private startSampling() {
		if (this.disposed || this.state.paused || !['status', 'collect'].includes(this.state.step) || !this.state.selected)
			return
		const previousSampling = this.activeSampling
		this.stopSampling()
		const epoch = ++this.sampleEpoch
		const pid = this.state.selected.pid
		const sample = async () => {
			const startedAt = this.now()
			let nextInterval = this.dependencies.pollInterval ?? 1000
			this.sampleAbort = new AbortController()
			const signal = this.sampleAbort.signal
			const settings = { pid, timeout: 10000, signal, recordHistory: false }
			try {
				const info = await this.dependencies.getProcessInfo(pid, signal)
				if (epoch !== this.sampleEpoch) return
				const now = this.now()
				const isFreshAgentSubject = (subject: 'CPU' | 'Memory') => {
					if (!info?.registeredSubjects.includes(subject)) return false
					const sampledAt = info.updatedAt?.[subject]
					const interval = info.intervals?.[subject] || 5000
					return (
						typeof sampledAt === 'number' &&
						Number.isFinite(sampledAt) &&
						now - sampledAt <= interval * 3 &&
						sampledAt <= now + 1000
					)
				}
				let cpu: OutputData | undefined
				let memory: OutputData | undefined
				if (
					isFreshAgentSubject('CPU') &&
					info?.metrics?.cpu &&
					typeof info.metrics.cpu.load === 'number' &&
					Number.isFinite(info.metrics.cpu.load)
				) {
					cpu = {
						success: true,
						command: 'monitor-cpu',
						data: {
							cpuPercent: info.metrics.cpu.load,
							cpuUserPercent: info.metrics.cpu.useLoad,
							sampledAt: info.updatedAt?.CPU,
							interval: info.intervals?.CPU,
							source: 'agent',
						},
					}
				}
				if (isFreshAgentSubject('Memory') && info?.metrics?.memory?.memory) {
					const mem = info.metrics.memory.memory
					if (typeof mem.rss === 'number' && Number.isFinite(mem.rss)) {
						memory = {
							success: true,
							command: 'monitor-memory',
							data: {
								rss: mem.rss,
								heapUsed: mem.heapUsed,
								heapTotal: mem.heapTotal,
								heapSpaces: info.metrics.memory.heapSpaces,
								sampledAt: info.updatedAt?.Memory,
								interval: info.intervals?.Memory,
								source: 'agent',
							},
						}
					}
				}
				// Agent 摘要已提供新鲜数据时直接复用；仅缺失时才走被动 Inspector 会话或插件回退。
				if ((!cpu || !memory) && this.dependencies.sampleInspector) {
					try {
						const snap = await this.dependencies.sampleInspector(pid, signal)
						if (epoch !== this.sampleEpoch) return
						cpu ??= {
							success: true,
							command: 'monitor-cpu',
							data: {
								cpuPercent: snap.cpuPercent,
								cpuUserPercent: snap.cpuUserPercent,
								sampledAt: snap.sampledAt,
								interval: 1000,
								source: 'inspector',
							},
						}
						memory ??= {
							success: true,
							command: 'monitor-memory',
							data: {
								rss: snap.rss,
								heapUsed: snap.heapUsed,
								heapTotal: snap.heapTotal,
								heapSpaces: snap.heapSpaces,
								sampledAt: snap.sampledAt,
								interval: 1000,
								source: 'inspector',
							},
						}
					} catch (error) {
						if (epoch !== this.sampleEpoch) return
						const message = error instanceof Error ? error.message : String(error)
						cpu ??= { success: false, command: 'monitor-cpu', error: message }
						memory ??= { success: false, command: 'monitor-memory', error: message }
					}
				} else {
					// Inspector 的连接有所有权；顺序采样避免两个命令互相关闭同一目标会话。
					if (!cpu) {
						cpu = await this.dependencies.execute('monitor-cpu', {}, settings)
						if (epoch !== this.sampleEpoch) return
					}
					if (!memory) {
						memory = await this.dependencies.execute('monitor-memory', {}, settings)
						if (epoch !== this.sampleEpoch) return
					}
				}
				let nextSamples = this.state.samples
				if (info && this.dependencies.getSeries) {
					const series = await this.dependencies.getSeries(pid, { windowMs: 900_000, since: this.lastSeriesAt }, signal)
					if (epoch !== this.sampleEpoch) return
					if (series) {
						const latestPoint = Math.max(
							this.lastSeriesAt,
							...series.cpu.map((p) => p.at),
							...series.memory.map((p) => p.at),
							...series.event_loop.map((p) => p.at)
						)
						this.lastSeriesAt = latestPoint
						const latestCpu = series.cpu.at(-1)
						if (latestCpu && cpu.data?.source === 'agent' && latestCpu.at >= (cpu.data.sampledAt ?? 0)) {
							cpu = {
								...cpu,
								data: {
									...cpu.data,
									cpuPercent: latestCpu.load,
									cpuUserPercent: latestCpu.use_load,
									sampledAt: latestCpu.at,
								},
							}
						}
						const latestMem = series.memory.at(-1)
						if (latestMem && memory.data?.source === 'agent' && latestMem.at >= (memory.data.sampledAt ?? 0)) {
							memory = {
								...memory,
								data: {
									...memory.data,
									rss: latestMem.rss,
									heapUsed: latestMem.heap_used,
									heapTotal: latestMem.heap_total,
									sampledAt: latestMem.at,
								},
							}
						}
						nextSamples = mergeSeriesSamples(nextSamples, series, this.now(), 900_000, 1800)
					}
				}
				const senderIntervals = [
					cpu.data?.source === 'agent' ? (cpu.data.interval ?? info?.intervals?.CPU) : undefined,
					memory.data?.source === 'agent' ? (memory.data.interval ?? info?.intervals?.Memory) : undefined,
				].filter((value): value is number => typeof value === 'number' && Number.isFinite(value) && value > 0)
				// 刷新必须跟上发送方；不能靠延长过期窗口把健康的 250ms 流显示为旧数据。
				if (senderIntervals.length)
					nextInterval = Math.min(nextInterval, Math.max(100, Math.min(1000, ...senderIntervals)))
				const built = buildSample(cpu, memory, info, this.now())
				this.update({
					samples: appendSample(nextSamples, built, 900_000, 1800),
				})
				// 观测台总览底部三联卡展示 Top 定时器堆栈；每 4 秒低频按需同步一次，避免每轮拉全量定时器。
				if (
					built.timers &&
					built.timers > 0 &&
					this.state.workspaceTab === 'overview' &&
					this.now() - this.lastTimerPreviewAt >= 4_000
				) {
					this.lastTimerPreviewAt = this.now()
					void this.refreshTabDetail('timers')
				}
			} catch (error) {
				if (epoch === this.sampleEpoch) {
					const failed = {
						success: false,
						command: 'monitor-cpu',
						error: error instanceof Error ? error.message : String(error),
					}
					this.update({
						samples: appendSample(
							this.state.samples,
							buildSample(failed, { ...failed, command: 'monitor-memory' }, null, this.now()),
							900_000,
							1800
						),
					})
				}
			} finally {
				if (epoch === this.sampleEpoch && !this.disposed)
					this.sampleTimer = setTimeout(poll, Math.max(100, nextInterval - (this.now() - startedAt)))
			}
		}
		const poll = () => {
			this.activeSampling = sample()
		}
		// SIGUSR1 激活和 owned Inspector 关闭共享本机端口；新目标必须等旧执行器清理结束。
		if (previousSampling) {
			void previousSampling
				.catch(() => {})
				.then(() => {
					if (epoch === this.sampleEpoch && !this.disposed && !this.state.closing) poll()
				})
		} else poll()
	}

	openAction(id: string) {
		if (this.state.step === 'running' || this.state.closing) return
		const index = actions.findIndex((action) => action.id === id)
		if (index < 0) return
		const fields = this.defaultFieldsFor(index)
		this.update({
			paletteOpen: false,
			paletteQuery: '',
			paletteCursor: 0,
			workspaceArea: 'parameters',
			step: 'collect',
			actionIndex: index,
			fields,
			fieldIndex: 0,
			fieldCursor: this.cursorEndFor(fields, 0),
			focus: 'parameters',
			error: undefined,
			scroll: 0,
			expanded: false,
		})
	}

	openPalette() {
		if (this.state.step === 'running' || this.state.closing || this.state.step === 'select') return
		const entries = filterPaletteActions('')
		const currentIdx = Math.max(
			0,
			entries.findIndex((item) => item.index === this.state.actionIndex)
		)
		const targetActionIndex = entries[currentIdx]?.index ?? this.state.actionIndex
		const fields = this.defaultFieldsFor(targetActionIndex)
		this.update({
			paletteOpen: true,
			paletteQuery: '',
			paletteCursor: 0,
			paletteIndex: currentIdx,
			actionIndex: targetActionIndex,
			fields,
			fieldIndex: 0,
			fieldCursor: this.cursorEndFor(fields, 0),
			error: undefined,
		})
	}

	closePalette() {
		if (!this.state.paletteOpen) return
		this.update({
			paletteOpen: false,
			paletteQuery: '',
			paletteCursor: 0,
			error: undefined,
		})
	}

	setPaletteQuery(query: string, cursor?: number) {
		const entries = filterPaletteActions(query)
		const matchedActionIndex = entries[0]?.index ?? this.state.actionIndex
		const fields = this.defaultFieldsFor(matchedActionIndex)
		this.update({
			paletteQuery: query,
			paletteCursor: cursor ?? Array.from(query).length,
			paletteIndex: 0,
			actionIndex: matchedActionIndex,
			fields,
			fieldIndex: 0,
			fieldCursor: this.cursorEndFor(fields, 0),
		})
	}

	setPaletteCursor(cursor: number) {
		this.update({ paletteCursor: cursor })
	}

	movePaletteSelection(delta: number) {
		const entries = filterPaletteActions(this.state.paletteQuery ?? '')
		if (!entries.length) return
		const nextIdx = ((this.state.paletteIndex ?? 0) + delta + entries.length) % entries.length
		const actionIndex = entries[nextIdx].index
		const fields = this.defaultFieldsFor(actionIndex)
		this.update({
			paletteIndex: nextIdx,
			actionIndex,
			fields,
			fieldIndex: 0,
			fieldCursor: this.cursorEndFor(fields, 0),
		})
	}

	confirmPaletteSelection() {
		const entries = filterPaletteActions(this.state.paletteQuery ?? '')
		const chosen = entries[this.state.paletteIndex ?? 0]
		if (!chosen) return
		if (chosen.action.id === 'history' || chosen.action.id === 'compare') {
			this.closePalette()
			void this.openHistoryBrowser()
			return
		}
		this.openAction(chosen.action.id)
	}

	setField(key: string, value: string, cursor?: number) {
		const nextCursor = cursor ?? Array.from(value).length
		this.update({ fields: { ...this.state.fields, [key]: value }, fieldCursor: nextCursor, error: undefined })
	}

	setFieldCursor(cursor: number) {
		this.update({ fieldCursor: cursor })
	}

	cycleEnumField(key: string, delta: number) {
		const choices = enumFields[key]
		if (!choices?.length) return
		const current = this.state.fields[key] ?? choices[0]
		const next = choices[(choices.indexOf(current) + delta + choices.length) % choices.length]
		this.setField(key, next)
	}

	async run() {
		if (this.state.step === 'running' || this.state.closing) return
		const action = actions[this.state.actionIndex]
		const validated = validateParameters(action.command, this.state.fields)
		if (validated.error) {
			this.update({ error: validated.error })
			return
		}
		if (!action.noTarget && !this.state.selected) {
			this.update({ error: '请先选择要诊断的进程' })
			return
		}
		this.stopSampling()
		this.cancelOperation()
		const epoch = ++this.operationEpoch
		this.runAbort = new AbortController()
		const started = this.now()
		this.update({
			step: 'running',
			cancelling: false,
			workspaceArea: 'tasks',
			result: undefined,
			error: undefined,
			progress: '准备连接并执行',
			elapsedMs: 0,
			scroll: 0,
		})
		this.elapsedTimer = setInterval(() => this.update({ elapsedMs: this.now() - started }), 200)
		let execution: Promise<OutputData> | undefined
		try {
			// Abort 请求不等于端口已释放；等待被动采样结束并显式释放持久 Inspector 会话后再启动诊断。
			await this.activeSampling?.catch(() => {})
			await this.dependencies.releasePassiveSampler?.().catch(() => {})
			if (epoch !== this.operationEpoch || this.disposed) return
			if (this.runAbort.signal.aborted) {
				this.update({
					step: 'result',
					workspaceArea: 'overview',
					cancelling: false,
					result: this.cancelledResult(action.command),
					elapsedMs: this.now() - started,
					scroll: 0,
				})
				return
			}
			execution = this.dependencies.execute(
				action.command,
				{ ...validated.options, ...action.preset },
				{
					pid: action.noTarget ? 0 : (this.state.selected?.pid ?? 0),
					timeout: validated.timeout,
					signal: this.runAbort.signal,
					onEvent: (event) => {
						if (epoch === this.operationEpoch && event.message) this.update({ progress: event.message })
					},
				}
			)
			this.activeExecution = execution
			const result = await execution
			// executor 的 Promise 包含 Inspector 清理，等待完成后才允许下一次诊断。
			if (epoch === this.operationEpoch) {
				this.update({
					step: 'result',
					workspaceArea: 'overview',
					result: this.state.cancelling ? this.cancelledResult(action.command) : result,
					cancelling: false,
					showRawJson: false,
					resultQuery: '',
					resultSearching: false,
					resultMatchIndex: 0,
					elapsedMs: this.now() - started,
					scroll: 0,
					expanded: false,
				})
				void this.refreshArtifacts()
			}
		} catch (error) {
			if (epoch === this.operationEpoch)
				this.update({
					step: 'result',
					cancelling: false,
					result: this.state.cancelling
						? this.cancelledResult(action.command)
						: {
								success: false,
								command: action.command,
								error: error instanceof Error ? error.message : String(error),
								errorCode: 'DIAGNOSTIC_FAILED',
							},
				})
		} finally {
			if (this.activeExecution === execution) this.activeExecution = undefined
			if (epoch === this.operationEpoch) clearInterval(this.elapsedTimer)
		}
	}

	private cancelOperation() {
		++this.operationEpoch
		clearInterval(this.elapsedTimer)
		this.runAbort?.abort()
	}

	private cancelledResult(command: string): OutputData {
		return {
			success: false,
			command,
			error: '已停止等待并完成连接清理',
			errorCode: 'CANCELLED',
			suggestion: '目标操作可能已完成或仍在目标端运行；请检查进程状态和诊断文件。',
		}
	}

	cancelRun() {
		if (this.state.step !== 'running' || this.state.cancelling) return
		// Abort 只发出取消请求；owned Inspector 清理完成前不能复用同一调试端口。
		this.update({ cancelling: true, progress: '正在取消，等待连接与资源清理' })
		this.runAbort?.abort()
	}

	retry() {
		if (this.state.step === 'running' || this.state.closing) return
		this.update({
			step: 'collect',
			workspaceArea: 'parameters',
			error: undefined,
			scroll: 0,
			focus: 'parameters',
			fieldIndex: 0,
		})
		this.startSampling()
	}

	back() {
		if (this.state.help) {
			this.update({ help: false })
			return
		}
		if (this.state.paletteOpen) {
			this.closePalette()
			return
		}
		if (this.state.searching) {
			this.update({ searching: false })
			return
		}
		if (this.state.resultSearching) {
			this.update({ resultSearching: false })
			return
		}
		if (this.state.step === 'history') {
			this.update({
				step: this.state.selected ? 'status' : 'select',
				workspaceArea: 'overview',
				historyNotice: undefined,
				scroll: 0,
			})
			if (this.state.selected) this.startSampling()
			return
		}
		if (this.state.step === 'running') {
			this.cancelRun()
			return
		}
		if (this.state.step === 'select') {
			this.update({ expanded: false, query: '', processIndex: 0 })
			return
		}
		if (this.state.step === 'status' && this.state.workspaceArea && this.state.workspaceArea !== 'overview') {
			this.update({ workspaceArea: 'overview', focus: 'actions', scroll: 0 })
			return
		}
		if (this.state.step === 'status' || !this.state.selected) {
			this.switchProcess()
			return
		}
		this.update({ step: 'status', workspaceArea: 'overview', error: undefined, scroll: 0, focus: 'actions' })
		this.startSampling()
	}

	switchProcess() {
		if (this.state.step === 'running' || this.state.closing) return
		this.stopSampling()
		this.cancelOperation()
		this.lastSeriesAt = 0
		void this.activeSampling?.catch(() => {}).then(() => this.dependencies.releasePassiveSampler?.().catch(() => {}))
		this.update({
			step: 'select',
			paletteOpen: false,
			paletteQuery: '',
			paletteCursor: 0,
			selected: undefined,
			samples: [],
			result: undefined,
			error: undefined,
			scroll: 0,
			expanded: false,
			searching: false,
		})
		void this.refreshProcesses()
	}

	setQuery(query: string, cursor?: number) {
		this.update({ query, queryCursor: cursor ?? Array.from(query).length, processIndex: 0 })
	}
	setQueryCursor(cursor: number) {
		this.update({ queryCursor: cursor })
	}
	search() {
		this.update({ searching: true, queryCursor: Array.from(this.state.query).length })
	}
	stopSearch() {
		this.update({ searching: false })
	}
	toggleHelp() {
		this.update({ help: !this.state.help, scroll: 0 })
	}
	toggleExpanded() {
		if (this.state.step === 'status' && this.state.workspaceTab === 'errors') {
			this.update({ tabErrorExpanded: !this.state.tabErrorExpanded })
			return
		}
		if (this.state.step === 'status' && this.state.workspaceTab === 'timers') {
			this.update({ tabTimerExpanded: !this.state.tabTimerExpanded })
			return
		}
		this.update({ expanded: !this.state.expanded, scroll: 0 })
	}
	toggleRawJson() {
		this.update({ showRawJson: !this.state.showRawJson, scroll: 0 })
	}
	startResultSearch() {
		this.update({ resultSearching: true, resultQuery: this.state.resultQuery ?? '' })
	}
	stopResultSearch() {
		this.update({ resultSearching: false })
	}
	setResultQuery(query: string) {
		this.update({ resultQuery: query, resultMatchIndex: 0 })
	}
	stepResultMatch(delta: number, matchLineIndices: number[]) {
		if (!matchLineIndices.length) return
		const next = ((this.state.resultMatchIndex ?? 0) + delta + matchLineIndices.length) % matchLineIndices.length
		this.update({ resultMatchIndex: next, scroll: Math.max(0, matchLineIndices[next] - 2), manualScroll: true })
	}
	async openHistoryBrowser() {
		if (this.state.step === 'running' || this.state.closing) return
		this.stopSampling()
		this.update({
			step: 'history',
			paletteOpen: false,
			paletteQuery: '',
			paletteCursor: 0,
			loading: true,
			historyIndex: 0,
			compareSelectedIds: [],
			historyNotice: undefined,
			scroll: 0,
		})
		try {
			const res = await this.dependencies.execute('history', {}, { pid: 0, recordHistory: false, timeout: 5000 })
			const raw = Array.isArray(res.data?.records) ? res.data.records : []
			const historyRecords: HistoryListItem[] = raw.map((rec: any) => ({
				id: String(rec.id ?? ''),
				timestamp: String(rec.timestamp ?? ''),
				pid: typeof rec.pid === 'number' ? rec.pid : undefined,
				command: String(rec.command ?? '未记录'),
				success: Boolean(rec.success),
				dataSource: typeof rec.dataSource === 'string' ? rec.dataSource : undefined,
				artifacts: Array.isArray(rec.artifacts)
					? rec.artifacts.filter((p: unknown): p is string => typeof p === 'string')
					: [],
				elapsedMs: rec.result?.meta?.elapsedMs,
			}))
			this.update({
				historyRecords,
				loading: false,
				historyNotice: res.success ? undefined : (res.error ?? '读取历史失败'),
			})
		} catch (error) {
			this.update({ loading: false, historyNotice: error instanceof Error ? error.message : String(error) })
		}
	}
	visibleHistoryRecords(): HistoryListItem[] {
		const all = this.state.historyRecords ?? []
		if (this.state.historyFilterPid && this.state.selected) {
			return all.filter((rec) => rec.pid === this.state.selected?.pid)
		}
		return all
	}
	toggleHistoryFilter() {
		this.update({
			historyFilterPid: !this.state.historyFilterPid,
			historyIndex: 0,
			compareSelectedIds: [],
			historyNotice: undefined,
		})
	}
	moveHistorySelection(delta: number) {
		const list = this.visibleHistoryRecords()
		if (!list.length) return
		const current = this.state.historyIndex ?? 0
		this.update({ historyIndex: (current + delta + list.length) % list.length, historyNotice: undefined })
	}
	toggleHistoryCompareSelect() {
		const list = this.visibleHistoryRecords()
		const item = list[this.state.historyIndex ?? 0]
		if (!item) return
		const selected = [...(this.state.compareSelectedIds ?? [])]
		const existing = selected.indexOf(item.id)
		if (existing >= 0) {
			selected.splice(existing, 1)
			this.update({ compareSelectedIds: selected, historyNotice: undefined })
			return
		}
		if (!item.success) {
			this.update({ historyNotice: '只能勾选成功的诊断记录进行对比' })
			return
		}
		if (selected.length === 1) {
			const first = (this.state.historyRecords ?? []).find((rec) => rec.id === selected[0])
			if (first && (first.pid !== item.pid || first.command !== item.command)) {
				this.update({ historyNotice: `对比要求同 PID、同命令（已选 PID ${first.pid} · ${first.command}）` })
				return
			}
		}
		if (selected.length >= 2) selected.shift()
		selected.push(item.id)
		this.update({
			compareSelectedIds: selected,
			historyNotice:
				selected.length === 2 ? '已选 2 条记录：按 C 立即比较差异' : '已选 1 条：再选 1 条同进程同命令记录',
		})
	}
	async openHistoryRecordById(id: string) {
		if (!id) return
		const res = await this.dependencies.execute('history', { id }, { pid: 0, recordHistory: false, timeout: 5000 })
		const actionIdx = actions.findIndex((a) => a.id === 'history')
		const record = res.data?.record
		// 如果读取的是已保存记录，直接呈现其完整诊断结果（而非套一层 record 外壳）。
		const displayed: OutputData =
			res.success && record?.result && typeof record.result === 'object' && 'command' in record.result
				? (record.result as OutputData)
				: res
		this.update({
			step: 'result',
			workspaceArea: 'overview',
			actionIndex: actionIdx >= 0 ? actionIdx : this.state.actionIndex,
			result: displayed,
			showRawJson: false,
			resultQuery: '',
			resultSearching: false,
			scroll: 0,
			expanded: false,
		})
	}
	async openSelectedHistoryRecord() {
		const item = this.visibleHistoryRecords()[this.state.historyIndex ?? 0]
		if (!item) return
		await this.openHistoryRecordById(item.id)
	}
	async runSelectedHistoryCompare() {
		const selected = this.state.compareSelectedIds ?? []
		if (selected.length !== 2) {
			this.update({ historyNotice: '请先用 Space 勾选 2 条同进程同命令的成功记录' })
			return
		}
		const all = this.state.historyRecords ?? []
		const pair = selected
			.map((id) => all.find((r) => r.id === id))
			.filter((r): r is HistoryListItem => Boolean(r))
			.sort((a, b) => a.timestamp.localeCompare(b.timestamp))
		const compareArg = pair.length === 2 ? `${pair[0].id},${pair[1].id}` : `${selected[0]},${selected[1]}`
		const res = await this.dependencies.execute(
			'history',
			{ compare: compareArg },
			{ pid: 0, recordHistory: false, timeout: 5000 }
		)
		const actionIdx = actions.findIndex((a) => a.id === 'compare')
		this.update({
			step: 'result',
			workspaceArea: 'overview',
			actionIndex: actionIdx >= 0 ? actionIdx : this.state.actionIndex,
			result: res,
			showRawJson: false,
			resultQuery: '',
			resultSearching: false,
			scroll: 0,
			expanded: false,
		})
	}
	async refreshTabDetail(tab: 'errors' | 'timers') {
		if (!this.state.selected || this.state.step === 'running' || this.state.closing) return
		try {
			const res = await this.dependencies.execute(
				tab,
				{},
				{ pid: this.state.selected.pid, recordHistory: false, timeout: 5000 }
			)
			if (!res.success || !res.data) return
			if (tab === 'errors' && Array.isArray(res.data.errors)) {
				const list: DetailedErrorItem[] = [...res.data.errors].reverse().map((err: any) => ({
					timestamp: typeof err?.timestamp === 'number' ? err.timestamp : undefined,
					name: typeof err?.name === 'string' ? err.name : 'Error',
					message: typeof err?.message === 'string' ? err.message : String(err ?? ''),
					stack: typeof err?.stack === 'string' ? err.stack : undefined,
				}))
				this.update({
					tabErrors: list,
					tabErrorIndex: Math.min(this.state.tabErrorIndex ?? 0, Math.max(0, list.length - 1)),
				})
			} else if (tab === 'timers' && Array.isArray(res.data.timers)) {
				const list: DetailedTimerItem[] = res.data.timers
				this.update({
					tabTimers: list,
					tabTimerIndex: Math.min(this.state.tabTimerIndex ?? 0, Math.max(0, list.length - 1)),
				})
			}
		} catch {}
	}
	moveTabItem(delta: number) {
		const tab = this.state.workspaceTab
		if (tab === 'errors') {
			const len = this.state.tabErrors?.length ?? 0
			if (!len) return
			this.update({ tabErrorIndex: ((this.state.tabErrorIndex ?? 0) + delta + len) % len })
		} else if (tab === 'timers') {
			const len = this.state.tabTimers?.length ?? 0
			if (!len) return
			this.update({ tabTimerIndex: ((this.state.tabTimerIndex ?? 0) + delta + len) % len })
		} else if (tab === 'artifacts' || this.state.workspaceArea === 'artifacts') {
			const len = this.state.artifacts?.length ?? 0
			if (!len) return
			this.update({
				artifactIndex: ((this.state.artifactIndex ?? 0) + delta + len) % len,
				copyNotice: undefined,
			})
		}
	}
	copySelectedArtifact() {
		const item = (this.state.artifacts ?? [])[this.state.artifactIndex ?? 0]
		if (!item) return
		const seq = osc52CopySequence(item.path)
		this.dependencies.copyToClipboard?.(seq)
		this.update({ copyNotice: `已复制路径: ${item.path}` })
	}
	async openSelectedArtifact() {
		const item = (this.state.artifacts ?? [])[this.state.artifactIndex ?? 0]
		if (!item?.recordId) return
		await this.openHistoryRecordById(item.recordId)
	}
	cycleChartStyle() {
		const order: ChartStyle[] = ['braille', 'box', 'ascii']
		const current = this.state.chartStyle ?? 'braille'
		this.update({ chartStyle: order[(order.indexOf(current) + 1) % order.length] })
	}
	cycleTimeWindow() {
		const order: TimeWindowMs[] = [60_000, 300_000, 900_000]
		const current = this.state.windowMs ?? 60_000
		const next = order[(order.indexOf(current) + 1) % order.length]
		// 切换更大窗口时重置增量游标，立即从 Agent 环形缓冲补齐 5m / 15m 历史。
		if (next > current) this.lastSeriesAt = 0
		this.update({ windowMs: next })
		if (!this.state.paused && this.state.selected && ['status', 'collect'].includes(this.state.step)) {
			this.startSampling()
		}
	}
	toggleScaleMode() {
		const current = this.state.scaleMode ?? 'baseline'
		this.update({ scaleMode: current === 'baseline' ? 'zoom' : 'baseline' })
	}
	togglePaused() {
		if (this.state.step === 'running' || this.state.closing || !this.state.selected) return
		const nextPaused = !this.state.paused
		if (nextPaused) {
			this.stopSampling()
			this.update({ paused: true, pausedAt: this.now() })
		} else {
			this.update({ paused: false, pausedAt: undefined })
			// 恢复刷新后依赖 Agent 环形缓冲与增量游标自动补齐暂停期间样本，避免断层。
			this.startSampling()
		}
	}
	scroll(delta: number, bounds?: { current: number; max: number }) {
		this.update({
			scroll: Math.max(
				0,
				Math.min(bounds?.max ?? Number.MAX_SAFE_INTEGER, (bounds?.current ?? this.state.scroll) + delta)
			),
			manualScroll: true,
		})
	}
	async refreshArtifacts() {
		if (this.state.closing) return
		try {
			const result = await this.dependencies.execute('history', {}, { pid: 0, recordHistory: false, timeout: 5000 })
			if (!result.success) {
				this.update({ artifactWarning: result.error ?? '无法读取诊断记录' })
				return
			}
			const records = Array.isArray(result.data?.records) ? result.data.records : []
			const artifacts: RecentArtifact[] = records.flatMap(
				(record: {
					id?: string
					artifacts?: unknown[]
					command?: string
					timestamp?: string
					dataSource?: string
					pid?: number
				}) =>
					(record.artifacts ?? [])
						.filter((path): path is string => typeof path === 'string')
						.map((path) => ({
							path,
							command: record.command ?? '未记录',
							timestamp: record.timestamp ?? '',
							source: record.dataSource ?? '未记录',
							pid: record.pid,
							recordId: record.id,
						}))
			)
			this.update({
				artifacts,
				artifactIndex: Math.min(this.state.artifactIndex ?? 0, Math.max(0, artifacts.length - 1)),
				artifactWarning: undefined,
			})
		} catch (error) {
			this.update({ artifactWarning: error instanceof Error ? error.message : String(error) })
		}
	}

	cycleWorkspaceTab(delta: number) {
		const tabs: WorkspaceTab[] = ['overview', 'cpu', 'memory', 'errors', 'timers', 'artifacts']
		this.setWorkspaceTab(
			tabs[(tabs.indexOf(this.state.workspaceTab ?? 'overview') + delta + tabs.length) % tabs.length]
		)
	}

	setWorkspaceTab(tab: WorkspaceTab) {
		if (this.state.step === 'running' || this.state.closing) return
		const actionId = (
			{ cpu: 'cpuprofile', memory: 'memory', errors: 'errors', timers: 'timers', artifacts: 'artifacts' } as Record<
				string,
				string
			>
		)[tab]
		const actionIndex = actionId ? actions.findIndex((action) => action.id === actionId) : this.state.actionIndex
		const fields = this.defaultFieldsFor(actionIndex)
		this.update({
			workspaceTab: tab,
			workspaceArea: 'overview',
			actionIndex,
			fields,
			fieldIndex: 0,
			fieldCursor: this.cursorEndFor(fields, 0),
			copyNotice: undefined,
			scroll: 0,
		})
		if (tab === 'artifacts') void this.refreshArtifacts()
		if (tab === 'errors' || tab === 'timers') void this.refreshTabDetail(tab)
	}

	toggleFocus(delta = 1) {
		if (this.state.step === 'select') {
			this.update({ searching: !this.state.searching })
			return
		}
		const areas: WorkspaceArea[] = ['overview', 'tasks', 'parameters', 'artifacts']
		const area = this.state.workspaceArea ?? 'overview'
		const count = Object.keys(this.state.fields).length
		if (
			area === 'parameters' &&
			((delta > 0 && this.state.fieldIndex < count - 1) || (delta < 0 && this.state.fieldIndex > 0))
		) {
			const nextField = this.state.fieldIndex + delta
			this.update({
				fieldIndex: nextField,
				fieldCursor: this.cursorEndFor(this.state.fields, nextField),
				scroll: 0,
			})
			return
		}
		const next = areas[(areas.indexOf(area) + delta + areas.length) % areas.length]
		const nextFieldIndex = delta > 0 ? 0 : Math.max(0, count - 1)
		this.update({
			workspaceArea: next,
			focus: next === 'parameters' ? 'parameters' : 'actions',
			fieldIndex: nextFieldIndex,
			fieldCursor: this.cursorEndFor(this.state.fields, nextFieldIndex),
			scroll: 0,
		})
	}

	moveSelection(delta: number) {
		if (this.state.step === 'running' || this.state.closing) return
		if (this.state.step === 'history') {
			this.moveHistorySelection(delta)
			return
		}
		if (this.state.workspaceArea === 'parameters' && this.state.step !== 'select') {
			const count = Object.keys(this.state.fields).length
			const nextFieldIndex = (this.state.fieldIndex + delta + count) % count
			this.update({
				fieldIndex: nextFieldIndex,
				fieldCursor: this.cursorEndFor(this.state.fields, nextFieldIndex),
				scroll: 0,
			})
			return
		}
		if (this.state.step === 'select') {
			const count = filterProcesses(this.state.processes, this.state.query).length
			this.update({ scroll: 0, processIndex: count ? (this.state.processIndex + delta + count) % count : 0 })
		} else if (
			this.state.step === 'status' ||
			(this.state.step === 'collect' && this.state.focus === 'actions') ||
			(this.state.step === 'result' && this.state.workspaceArea === 'tasks')
		) {
			const resumeSampling = this.state.step === 'result'
			const actionIndex = (this.state.actionIndex + delta + actions.length) % actions.length
			const fields = this.defaultFieldsFor(actionIndex)
			this.update({
				step: resumeSampling ? 'collect' : this.state.step,
				workspaceArea: 'tasks',
				focus: 'actions',
				scroll: 0,
				actionIndex,
				fields,
				fieldIndex: 0,
				fieldCursor: this.cursorEndFor(fields, 0),
				error: undefined,
			})
			// 上次诊断已清理完成；选择下一任务后恢复被动采样，避免继续显示执行前的旧指标。
			if (resumeSampling) this.startSampling()
		} else if (this.state.step === 'collect') {
			const count = Object.keys(this.state.fields).length
			const nextFieldIndex = (this.state.fieldIndex + delta + count) % count
			this.update({
				scroll: 0,
				fieldIndex: nextFieldIndex,
				fieldCursor: this.cursorEndFor(this.state.fields, nextFieldIndex),
			})
		} else this.scroll(delta)
	}

	// 退出等待活动诊断与被动 Inspector 采样收敛，避免宿主结束时打断 owned 连接清理。
	shutdown(): Promise<void> {
		if (this.closingPromise) return this.closingPromise
		this.update({ closing: true, cancelling: this.state.step === 'running', progress: '正在退出，等待连接与资源清理' })
		this.stopSampling()
		this.runAbort?.abort()
		const pending: Promise<unknown>[] = []
		if (this.activeExecution) pending.push(this.activeExecution)
		if (this.activeSampling) pending.push(this.activeSampling)
		this.closingPromise = Promise.allSettled(pending)
			.then(() => this.dependencies.releasePassiveSampler?.().catch(() => {}))
			.then(() => {
				this.dispose()
			})
		return this.closingPromise
	}

	dispose() {
		this.stopSampling()
		this.cancelOperation()
		this.disposed = true
		this.listeners.clear()
	}
}
