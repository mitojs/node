import { Box, Text, useApp, useInput, useStdout } from 'ink'
import { useEffect, useState, useSyncExternalStore } from 'react'
import stringWidth from 'string-width'
import { formatVersionTag, getCliVersion } from '../shared/version.js'
import type { TuiController, TuiState, WorkspaceTab } from './controller.js'
import {
	backspace,
	clearInput,
	deleteForward,
	deleteWordBackward,
	insertText,
	moveCursor,
	moveEnd,
	moveHome,
	renderInputCursor,
} from './input.js'
import {
	actions,
	clip,
	enumFields,
	fieldLabels,
	filterProcesses,
	formatMetric,
	groupTimers,
	isExpired,
	observation,
	processName,
	resultLines,
	shortenPath,
	wrapLines,
} from './model.js'
import {
	buildObservatoryInsights,
	filterPaletteActions,
	formatFrameBottom,
	formatFrameTop,
	meterBar,
	type ObservatoryTone,
} from './observatory.js'
import { estimateAxisWidth, type Metric, type TimeWindowMs, trendChart } from './trend.js'

interface Span {
	text: string
	tone?: ObservatoryTone
	bg?: string
	bold?: boolean
}

interface Line {
	text: string
	tone?: ObservatoryTone
	spans?: Span[]
	bold?: boolean
	selected?: boolean
	bg?: string
}

const tones: Record<ObservatoryTone, string> = {
	accent: '#38d9e8',
	accentFill: '#1a5a68',
	secondary: '#60a5fa',
	memory: '#c084fc',
	memoryFill: '#4c3270',
	warning: '#fbbf24',
	danger: '#f87171',
	muted: '#8b9eb7',
	good: '#34d399',
	border: '#35455e',
}

const SURFACE_BG = '#131b28'
const ACTIVE_PILL_BG = '#1e2f47'
const BADGE_FG = '#0b0f16'

const tabs: Array<{ id: WorkspaceTab; label: string }> = [
	{ id: 'overview', label: '总览' },
	{ id: 'cpu', label: 'CPU' },
	{ id: 'memory', label: '内存' },
	{ id: 'errors', label: '错误' },
	{ id: 'timers', label: '定时器' },
	{ id: 'artifacts', label: '产物' },
]

const mib = (value: number | null | undefined) => formatMetric(value == null ? null : value / 1024 / 1024, ' MiB')
const count = (value: number | null | undefined) => (value == null ? '暂无数据' : String(value))

function padRightWidth(text: string, targetWidth: number): string {
	const clipped = clip(text, targetWidth)
	const w = stringWidth(clipped)
	return w < targetWidth ? `${clipped}${' '.repeat(targetWidth - w)}` : clipped
}

function fitSpans(spans: Span[], targetWidth: number): Span[] {
	const out: Span[] = []
	let used = 0
	for (const span of spans) {
		if (used >= targetWidth) break
		const remaining = targetWidth - used
		const w = stringWidth(span.text)
		if (w <= remaining) {
			out.push(span)
			used += w
		} else {
			const trimmed = clip(span.text, remaining)
			if (trimmed) {
				out.push({ ...span, text: trimmed })
				used += stringWidth(trimmed)
			}
			break
		}
	}
	if (used < targetWidth) {
		out.push({ text: ' '.repeat(targetWidth - used) })
	}
	return out
}

function helpLines(): Line[] {
	return [
		{ text: 'Observatory 观测台 · 键盘帮助', tone: 'accent', bold: true },
		{ text: ': / Enter 打开居中命令面板，模糊搜索 11 项诊断任务并编辑参数' },
		{ text: 'D / C / M 快捷入口：组合诊断 / 采集 CPU Profile / 保存堆快照' },
		{ text: 'E / H / P 快捷入口：运行调试代码 / 交互式历史对比 / 切换目标进程' },
		{ text: '1–6 / ←→  直达或切换总览 / CPU / 内存 / 错误 / 定时器 / 产物页签' },
		{ text: 'T / Z / G 切换时间窗(1m/5m/15m) · CPU 缩放(0-基线/放大) · 样式(Braille/Box/ASCII)' },
		{ text: 'Space     总览暂停或恢复图表实时刷新（恢复自动从 Agent 补齐历史）' },
		{ text: '↑ ↓ / J K 选择列表项、参数字段或滚动长内容；PgUp / PgDn 翻页' },
		{ text: '/ / n N   进程搜索或结果页内搜索跳转；S 进程排序 · R 刷新或重试' },
		{ text: 'X / V / Y 展开命令或堆栈 · 结果页切换原始 JSON · 复制产物绝对路径' },
		{ text: 'Ctrl+U/W  清空当前输入 / 删除前词 · Home/End 或 Ctrl+A/E 移至首尾' },
		{ text: 'Esc       关闭面板或返回上一步；运行期间请求取消并等待连接清理' },
		{ text: '? / Ctrl+C 切换帮助 · 清理连接并安全退出' },
		{ text: '' },
		{ text: 'CPU 100% 约等于一个逻辑 CPU 的时间；多核可超过 100%。', tone: 'muted' },
		{ text: 'RSS 为进程驻留内存；Heap 为 V8 JS 堆；EL p99 为事件循环 99 分位延迟。', tone: 'muted' },
		{ text: '曲线采用 Braille 2×4 高分辨率光栅化 + 柔和点阵阴影；缺失处诚实留空。', tone: 'muted' },
		{ text: '错误和定时器需要接入 @mitojs/node SDK 并连接 Agent。', tone: 'muted' },
	]
}

function cleanFrameUrl(url: string): string {
	return url.replace(/^file:\/\//, '')
}

function resultSummary(state: TuiState, width = 80): Line[] {
	const result = state.result
	if (!result) return [{ text: '暂无执行结果', tone: 'muted' }]
	const lines: Line[] = [
		{
			text: `${result.success ? '完成' : '未完成'} · ${actions[state.actionIndex]?.label ?? result.command}`,
			tone: result.success ? 'good' : 'danger',
			bold: true,
		},
	]
	if (state.resultSearching || state.resultQuery) {
		lines.push({
			text: `${state.resultSearching ? '›' : '/'} 搜索结果: ${state.resultQuery ?? ''}${state.resultSearching ? '▏' : ''}  (n/N 跳转)`,
			tone: state.resultSearching ? 'accent' : 'muted',
		})
	}
	if (state.elapsedMs) lines.push({ text: `本次用时 ${(state.elapsedMs / 1000).toFixed(1)} 秒`, tone: 'muted' })
	const data = result.data
	let hasStructuredSummary = false
	// 采集成功后清理 Inspector 仍可能失败，已保存文件的路径和查看方式必须继续可见。
	if (data && typeof data === 'object') {
		if (data.source) lines.push({ text: `数据源: ${data.source}`, tone: 'muted' })
		if (result.command === 'memory' || result.command === 'monitor-memory') {
			const memory = data.memory ?? data
			if (memory.rss !== undefined || memory.heapUsed !== undefined) {
				hasStructuredSummary = true
				lines.push({
					text: `RSS ${mib(memory.rss)}  |  Heap ${mib(memory.heapUsed)} / ${mib(memory.heapTotal)}`,
					bold: true,
				})
			}
		}
		if (Array.isArray(data.errors)) {
			hasStructuredSummary = true
			lines.push({ text: `最近错误: ${data.errors.length} 条`, bold: true })
			for (const err of data.errors.slice(-10).reverse()) {
				lines.push({ text: `• ${err.name ?? 'Error'}: ${err.message ?? ''}`, tone: 'danger' })
				if (state.expanded && err.stack) lines.push({ text: String(err.stack), tone: 'muted' })
			}
		}
		if (Array.isArray(data.timers)) {
			hasStructuredSummary = true
			lines.push({ text: `活跃定时器: ${data.timers.length} 个`, bold: true })
			for (const group of groupTimers(data.timers).slice(0, 8)) {
				lines.push({
					text: `• ${group.name.padEnd(12)} ×${String(group.count).padEnd(4)} (${group.share.toFixed(0)}%)  ${shortenPath(group.stack.split('\n')[0] ?? '', Math.max(20, width - 32))}`,
				})
			}
		}
		if (Array.isArray(data.observations)) {
			hasStructuredSummary = true
			for (const item of data.observations) {
				lines.push({
					text: `观察 [${item.kind}]: ${item.summary}`,
					tone: item.severity === 'warning' ? 'warning' : 'accent',
					bold: true,
				})
				lines.push({ text: `建议: ${item.suggestion}` })
			}
			for (const item of data.unavailable ?? [])
				lines.push({ text: `未取得 ${item.kind} 证据: ${item.error}`, tone: 'warning' })
		}
		if (data.cpu?.hotspots?.length) {
			hasStructuredSummary = true
			lines.push({ text: 'CPU 热点（自身样本时间 Top 10）', tone: 'accent', bold: true })
			lines.push({ text: '占比    自身耗时  函数                    位置', tone: 'muted' })
			for (const item of data.cpu.hotspots) {
				const pct = `${Number(item.percent).toFixed(1)}%`.padStart(6)
				const ms = `${Number(item.selfTimeMs ?? 0).toFixed(0)}ms`.padStart(7)
				const fn = clip(String(item.functionName || '(anonymous)'), 22).padEnd(22)
				const loc = item.url
					? `${shortenPath(cleanFrameUrl(item.url), Math.max(16, width - 42))}:${item.line ?? '?'}`
					: ':?'
				lines.push({ text: `${pct}  ${ms}  ${fn}  ${loc}` })
			}
		}
		if (data.memory?.heapUsed?.delta !== undefined) {
			hasStructuredSummary = true
			lines.push({ text: `Heap 变化 ${mib(data.memory.heapUsed.delta)}；RSS 变化 ${mib(data.memory.rss.delta)}` })
		}
		if (data.timers?.active?.delta !== undefined) {
			hasStructuredSummary = true
			lines.push({
				text: `活跃定时器: ${data.timers.active.start} → ${data.timers.active.end}（变化 ${data.timers.active.delta}）`,
			})
		}
		if (data.filename) {
			hasStructuredSummary = true
			lines.push({ text: `文件: ${data.filename}`, tone: 'accent' })
		}
		for (const filename of Array.isArray(data.artifacts) ? data.artifacts : []) {
			hasStructuredSummary = true
			lines.push({ text: `文件: ${typeof filename === 'string' ? filename : filename.path}`, tone: 'accent' })
		}
		if (data.filename?.endsWith('.cpuprofile') || data.cpu?.profileFilename)
			lines.push({ text: '查看方式: Chrome DevTools → Performance → Load profile', tone: 'muted' })
		if (data.filename?.endsWith('.heapsnapshot'))
			lines.push({ text: '查看方式: Chrome DevTools → Memory → Load', tone: 'muted' })
		if (data.filename?.endsWith('.json')) lines.push({ text: '查看方式: 用编辑器打开 JSON 报告', tone: 'muted' })
		if (Array.isArray(data.records)) {
			hasStructuredSummary = true
			lines.push({ text: `诊断记录: ${data.records.length} 条；按 H 打开交互式历史浏览与一键对比`, tone: 'accent' })
			for (const record of data.records) {
				lines.push({
					text: `${record.timestamp}  PID ${record.pid ?? '-'}  ${record.command}  ${record.success ? '完成' : '失败'}`,
				})
				lines.push({ text: `ID: ${record.id}`, tone: 'muted' })
			}
		}
		if (data.comparison) {
			hasStructuredSummary = true
			lines.push({ text: '两次诊断差异', tone: 'accent', bold: true })
			for (const delta of data.comparison.deltas ?? []) {
				const pct =
					typeof delta.percentChange === 'number' && Number.isFinite(delta.percentChange)
						? ` (${delta.percentChange >= 0 ? '+' : ''}${delta.percentChange.toFixed(1)}%)`
						: ''
				lines.push({
					text: `${delta.metric}: ${delta.before} → ${delta.after}（变化 ${delta.delta >= 0 ? '+' : ''}${delta.delta}${pct}）`,
					tone: delta.delta > 0 ? 'warning' : delta.delta < 0 ? 'good' : undefined,
				})
			}
		}
		for (const warning of data.warnings ?? []) lines.push({ text: `记录提示: ${warning}`, tone: 'warning' })
	}

	const rawLines = resultLines(result, state.expanded)
	const mustShowRaw = !result.success || !hasStructuredSummary || state.showRawJson
	if (mustShowRaw) {
		lines.push(
			{ text: '' },
			{
				text: `完整结果 (${rawLines.length} 行) · ${hasStructuredSummary ? 'V 折叠 JSON · ' : ''}X ${state.expanded ? '折叠' : '展开'}堆栈 · / 搜索`,
				tone: 'muted',
			}
		)
		lines.push(...rawLines.map((text): Line => ({ text, tone: result.success ? undefined : 'danger' })))
	} else {
		lines.push(
			{ text: '' },
			{
				text: `[ 按 V 展开原始 JSON (共 ${rawLines.length} 行) · X ${state.expanded ? '折叠' : '展开'}堆栈 · / 搜索 · : 命令面板 ]`,
				tone: 'muted',
			}
		)
	}
	const query = state.resultQuery?.trim().toLocaleLowerCase()
	if (query) {
		return lines.map((line) =>
			line.text.toLocaleLowerCase().includes(query) ? { ...line, tone: 'warning', bold: true } : line
		)
	}
	return lines
}

function historyLines(state: TuiState, width: number): Line[] {
	const all = state.historyRecords ?? []
	const filtered = state.historyFilterPid && state.selected ? all.filter((rec) => rec.pid === state.selected?.pid) : all
	const selectedIds = new Set(state.compareSelectedIds ?? [])
	const lines: Line[] = [
		{ text: '历史记录浏览 · 交互式查看与一键对比', tone: 'accent', bold: true },
		{
			text: `共 ${filtered.length} 条记录${state.historyFilterPid && state.selected ? `（仅 PID ${state.selected.pid}）` : '（全部进程）'} · 已选对比 ${selectedIds.size}/2 · F 切换过滤 · Space 勾选 · C 对比 · Enter 查看`,
			tone: 'muted',
		},
	]
	if (state.loading) lines.push({ text: '正在读取历史记录…', tone: 'muted' })
	if (state.historyNotice) lines.push({ text: state.historyNotice, tone: 'warning' })
	if (!filtered.length && !state.loading) {
		lines.push({ text: '暂无诊断历史记录；运行任意诊断任务后将自动保存。', tone: 'muted' })
		return lines
	}
	lines.push({ text: '选  时间                 PID     命令          状态  产物', tone: 'muted' })
	for (const [index, rec] of filtered.entries()) {
		const isCurrent = index === (state.historyIndex ?? 0)
		const checked = selectedIds.has(rec.id) ? '✓' : ' '
		const ts = rec.timestamp.replace('T', ' ').slice(0, 19)
		const pidStr = String(rec.pid ?? '-').padEnd(7)
		const cmdStr = rec.command.padEnd(13)
		const statusStr = rec.success ? '完成' : '失败'
		const artStr = rec.artifacts.length ? `${rec.artifacts.length} 个` : '-'
		lines.push({
			text: clip(`${isCurrent ? '›' : ' '}[${checked}] ${ts}  ${pidStr} ${cmdStr} ${statusStr}  ${artStr}`, width),
			tone: isCurrent ? 'accent' : rec.success ? undefined : 'danger',
			selected: isCurrent,
			bg: isCurrent ? ACTIVE_PILL_BG : undefined,
		})
	}
	return lines
}

function processLines(state: TuiState, width: number): Line[] {
	const processes = filterProcesses(state.processes, state.query)
	const selected = processes[state.processIndex]
	const registered = state.registeredPids ?? {}
	const sortLabel =
		(state.processSort ?? 'sdk') === 'sdk' ? 'SDK 优先' : state.processSort === 'pid' ? 'PID 升序' : '启动时间'
	const searchText = state.searching
		? renderInputCursor(state.query, state.queryCursor ?? Array.from(state.query).length)
		: state.query
	const lines: Line[] = [
		{ text: '选择要诊断的 Node.js 进程', tone: 'accent', bold: true },
		{
			text: `${state.searching ? '›' : '/'} 搜索 PID 或命令: ${searchText}`,
			tone: state.searching ? 'accent' : 'muted',
		},
		{
			text: state.loading
				? '正在刷新进程…'
				: `共 ${processes.length} 个匹配进程 · 排序: ${sortLabel} (S 切换) · R 刷新 · X 展开命令 · H 历史`,
			tone: 'muted',
		},
	]
	if (state.error) lines.push({ text: state.error, tone: 'danger' })
	if (!processes.length && !state.loading)
		lines.push({
			text: state.query ? '没有匹配进程；清空搜索或按 R 刷新。' : '没有可选进程；启动自己的 Node.js 应用后按 R 刷新。',
			tone: 'warning',
		})
	if (state.expanded && selected)
		lines.push(
			{ text: '完整启动命令', tone: 'accent', selected: true },
			...wrapLines([selected.command], width).map((text) => ({ text })),
			{ text: '' }
		)
	for (const [index, proc] of processes.entries()) {
		const isCurrent = index === state.processIndex
		const badge = registered[proc.pid]
		const badgeText = badge ? '[SDK] ' : '      '
		const prefix = `${isCurrent ? '›' : ' '} ${String(proc.pid).padEnd(7)} `
		const name = processName(proc)
		const cmdBudget = Math.max(8, width - stringWidth(`${prefix}${badgeText}${name}  `))
		const rest = `${name}  ${clip(proc.command, cmdBudget)}`
		lines.push({
			text: `${prefix}${badgeText}${rest}`,
			spans: [
				{ text: prefix, tone: isCurrent ? 'accent' : undefined },
				{ text: badgeText, tone: badge ? 'good' : 'muted', bold: Boolean(badge) },
				{ text: rest, tone: isCurrent ? 'accent' : undefined },
			],
			tone: isCurrent ? 'accent' : undefined,
			selected: isCurrent && !state.expanded,
			bg: isCurrent ? ACTIVE_PILL_BG : undefined,
		})
	}
	return lines
}

function artifactLines(state: TuiState, full = true, width = 80): Line[] {
	const records = state.artifacts ?? []
	const activeIndex = state.artifactIndex ?? 0
	const focused = state.workspaceTab === 'artifacts' || state.workspaceArea === 'artifacts'
	const lines: Line[] = [
		{
			text: full ? '最近产物 · ↑↓ 选择 · Y 复制绝对路径 · Enter 打开历史报告' : '最近产物 · 时间 / 类型 / 来源 / 路径',
			tone: 'accent',
			bold: true,
		},
	]
	if (state.copyNotice) lines.push({ text: state.copyNotice, tone: 'good' })
	if (state.artifactWarning) lines.push({ text: `记录提示: ${state.artifactWarning}`, tone: 'warning' })
	if (!records.length) lines.push({ text: '暂无诊断文件；运行任务后显示实际保存的产物。', tone: 'muted' })
	const limit = full ? 100 : 2
	const start = !full && activeIndex >= limit ? activeIndex - limit + 1 : 0
	for (let idx = start; idx < Math.min(records.length, start + limit); idx++) {
		const item = records[idx]
		const isSelected = focused && idx === activeIndex
		const meta = `${isSelected ? '›' : ' '} ${item.timestamp.replace('T', ' ').replace('.000Z', 'Z')}  ${item.command}  ${item.source}  `
		const pathRoom = Math.max(18, width - stringWidth(meta))
		const formattedPath = shortenPath(item.path, pathRoom)
		lines.push({
			text: `${meta}${formattedPath}`,
			tone: isSelected ? 'accent' : undefined,
			selected: isSelected,
			bg: isSelected ? ACTIVE_PILL_BG : undefined,
		})
	}
	if (full && records.length) {
		const current = records[activeIndex]
		if (current) lines.push({ text: '' }, { text: `绝对路径: ${current.path}`, tone: 'muted' })
	}
	return lines
}

function errorDetailLines(state: TuiState, width: number): Line[] {
	const sample = state.samples.at(-1)
	const fullList: Array<{ timestamp?: number; name: string; message: string; stack?: string }> = state.tabErrors?.length
		? state.tabErrors
		: (sample?.recentErrors ?? []).map((e) => ({ ...e }))
	const lines: Line[] = [
		{
			text: `最近错误（${fullList.length} 条）${sample?.errorsStale ? ' · 旧样本' : ''} · ↑↓ 选择 · X/Enter 展开堆栈 · R 刷新`,
			tone: 'accent',
			bold: true,
		},
	]
	if (!fullList.length) {
		if (sample?.errors === null || sample?.errors === undefined)
			return [...lines, { text: '暂无错误数据；需要接入 @mitojs/node SDK 并连接 Agent。', tone: 'muted' }]
		return [...lines, { text: '暂无采集错误（0 条）', tone: 'good' }]
	}
	const activeIndex = Math.min(state.tabErrorIndex ?? 0, fullList.length - 1)
	for (const [idx, error] of fullList.entries()) {
		const isSelected = idx === activeIndex
		const ts = error.timestamp === undefined ? '未记录时间' : new Date(error.timestamp).toISOString().slice(11, 19)
		lines.push({
			text: clip(`${isSelected ? '›' : ' '} ${ts}  ${error.name}  ${error.message}`, width),
			tone: isSelected ? 'accent' : 'danger',
			selected: isSelected,
			bg: isSelected ? ACTIVE_PILL_BG : undefined,
		})
		if (isSelected && state.tabErrorExpanded) {
			const stackText = error.stack || '未记录堆栈信息'
			for (const stackLine of wrapLines(stackText.split('\n'), Math.max(20, width - 4))) {
				lines.push({ text: `    ${stackLine}`, tone: 'muted' })
			}
		}
	}
	return lines
}

function timerDetailLines(state: TuiState, width: number): Line[] {
	const sample = state.samples.at(-1)
	const groups = groupTimers(state.tabTimers ?? [])
	const lines: Line[] = [
		{
			text: `活跃定时器（${sample?.timers ?? state.tabTimers?.length ?? '暂无数据'} 个 · ${groups.length} 组堆栈）· ↑↓ 选择 · X/Enter 展开 · R 刷新`,
			tone: 'accent',
			bold: true,
		},
	]
	if (!groups.length) {
		if (sample?.timers === null || sample?.timers === undefined)
			return [...lines, { text: '暂无定时器数据；需要接入 @mitojs/node SDK（Timeout）并连接 Agent。', tone: 'muted' }]
		return [...lines, { text: '当前无活跃定时器或正在加载明细；按 R 立即拉取。', tone: 'muted' }]
	}
	const activeIndex = Math.min(state.tabTimerIndex ?? 0, groups.length - 1)
	lines.push({ text: '  类型         数量   占比   创建位置', tone: 'muted' })
	for (const [idx, group] of groups.entries()) {
		const isSelected = idx === activeIndex
		const firstLine = cleanFrameUrl(group.stack.split('\n')[0] ?? '未记录')
		const loc = shortenPath(firstLine, Math.max(16, width - 29))
		lines.push({
			text: `${isSelected ? '›' : ' '} ${group.name.padEnd(11)} ${String(group.count).padStart(4)}  ${group.share.toFixed(0).padStart(3)}%   ${loc}`,
			tone: isSelected ? 'accent' : undefined,
			selected: isSelected,
			bg: isSelected ? ACTIVE_PILL_BG : undefined,
		})
		if (isSelected && state.tabTimerExpanded) {
			for (const stackLine of wrapLines(group.stack.split('\n'), Math.max(20, width - 4))) {
				lines.push({ text: `    ${stackLine}`, tone: 'muted' })
			}
		}
	}
	lines.push({ text: '提示: 数量增加不能单独证明泄漏，需结合业务生命周期与组合诊断判断。', tone: 'muted' })
	return lines
}

function windowAxisLabels(windowMs: TimeWindowMs): [string, string, string] {
	if (windowMs === 300_000) return ['-5m', '-2.5m', '现在']
	if (windowMs === 900_000) return ['-15m', '-7.5m', '现在']
	return ['-60s', '-30s', '现在']
}

function windowTag(windowMs: TimeWindowMs): string {
	if (windowMs === 300_000) return '5m'
	if (windowMs === 900_000) return '15m'
	return '1m'
}

function directionArrow(dir: 'up' | 'down' | 'flat' | null): string {
	// 选用所有 string-width 版本与终端均稳定为单列宽度的箭头，避免宽窄歧义导致右边框截断。
	if (dir === 'up') return '↑'
	if (dir === 'down') return '↓'
	if (dir === 'flat') return '→'
	return ''
}

function snapPlotHeight(available: number, maxPlotHeight: number): number {
	let plotHeight = Math.max(3, Math.min(maxPlotHeight, available))
	if (plotHeight >= 9 && (plotHeight - 1) % 4 !== 0) {
		plotHeight = plotHeight - ((plotHeight - 1) % 4)
	} else if (plotHeight > 5 && plotHeight < 9 && (plotHeight - 1) % 2 !== 0) {
		plotHeight -= 1
	}
	return plotHeight
}

function buildChartCard(
	state: TuiState,
	metric: Metric,
	now: number,
	width: number,
	boxHeight: number,
	noColor: boolean,
	options: { secondaryMetric?: Metric; title?: string } = {}
): { title: string; rightTitle: string; borderTone: ObservatoryTone; titleTone: ObservatoryTone; lines: Line[] } {
	const cpu = metric === 'cpu' || metric === 'cpuUser'
	const tone: ObservatoryTone =
		metric === 'rss' || metric === 'heapUsed' || metric === 'heapTotal' ? 'memory' : 'accent'
	const style = state.chartStyle ?? 'braille'
	const windowMs = state.windowMs ?? 60_000
	const scaleMode = state.scaleMode ?? 'baseline'
	const innerWidth = Math.max(10, width - 2)
	const plotHeight = Math.max(3, boxHeight - 5) // 1 top border + 1 stat line + plotHeight + 1 x-axis + 1 ticks + 1 bottom border
	const number = (value: number) => (cpu ? value : value / 1024 / 1024).toFixed(1)
	const trendOptions = {
		style,
		windowMs,
		scaleMode,
		secondaryMetric: options.secondaryMetric,
		// 仅彩色终端开启柔和点阵阴影，无色模式保持稀疏点阵以免混淆主线与阴影。
		areaFill: !noColor && style === 'braille',
	}
	const estimatedAxisWidth = Math.max(6, estimateAxisWidth(state.samples, metric, now, plotHeight, trendOptions))
	const plotWidth = Math.max(1, innerWidth - estimatedAxisWidth - 2)
	const trend = trendChart(state.samples, metric, now, plotWidth, plotHeight, trendOptions)
	const axisWidth = Math.max(estimatedAxisWidth, trend.axisWidth)
	const tickByRow = new Map(trend.ticks.map((tick) => [tick.row, tick.label]))
	const stat = (value: number | null) => (value === null ? '—' : `${number(value)}${cpu ? '%' : ''}`)
	const arrow = directionArrow(trend.trendDirection)
	const titleBase = options.title ?? (cpu ? 'CPU 使用率 (%)' : metric === 'rss' ? '内存 RSS (MiB)' : 'Heap 已用 (MiB)')
	const badges: string[] = []
	if (cpu && scaleMode === 'zoom') badges.push('放大')
	if (windowMs !== 60_000) badges.push(windowTag(windowMs))
	if (style !== 'braille') badges.push(style)
	const title = badges.length ? `${titleBase} [${badges.join('·')}]` : titleBase
	const rightTitle = trend.current !== null ? `${stat(trend.current)}${arrow ? ` ${arrow}` : ''}` : ''

	const fullStat = `现${stat(trend.current)} 均${stat(trend.average)} P95 ${stat(trend.p95)} 峰${stat(trend.peak)}${arrow ? ` ${arrow}` : ''}`
	const compactStat = `现${stat(trend.current)} 均${stat(trend.average)} 峰${stat(trend.peak)}${arrow ? ` ${arrow}` : ''}`
	const statLine = stringWidth(fullStat) <= innerWidth - 1 ? fullStat : clip(compactStat, innerWidth - 1)

	const lines: Line[] = [
		{
			text: ` ${statLine}`,
			tone: trend.current === null ? 'muted' : tone,
		},
	]
	for (let rowIndex = 0; rowIndex < trend.rows.length; rowIndex++) {
		const rawLabel = tickByRow.get(rowIndex) ?? ''
		const prefix = `${rawLabel.padStart(axisWidth)}│`
		const spans = trend.styledRows[rowIndex] ?? [{ text: trend.rows[rowIndex], tone }]
		const rowText = `${prefix}${spans.map((span) => span.text).join('')}`
		lines.push({
			text: rowText,
			tone,
			spans: [{ text: prefix, tone: rawLabel ? 'muted' : 'border' }, ...spans],
		})
	}
	lines.push({ text: `${' '.repeat(axisWidth)}└${'─'.repeat(plotWidth)}`, tone: 'border' })
	const [leftTick, midTick, rightTick] = windowAxisLabels(windowMs)
	const ticksWidth = stringWidth(leftTick) + stringWidth(midTick) + stringWidth(rightTick)
	const gap = Math.max(0, plotWidth - ticksWidth)
	lines.push({
		text: `${' '.repeat(axisWidth)} ${leftTick}${' '.repeat(Math.floor(gap / 2))}${midTick}${' '.repeat(Math.ceil(gap / 2))}${rightTick}`,
		tone: 'muted',
	})

	const borderTone: ObservatoryTone =
		cpu && trend.current !== null && trend.current >= 95
			? 'danger'
			: cpu && trend.current !== null && trend.current >= 80
				? 'warning'
				: tone
	return { title, rightTitle, borderTone, titleTone: tone, lines }
}

function heapSpacesLines(state: TuiState, width: number): Line[] {
	const spaces = state.samples.at(-1)?.heapSpaces
	if (!spaces?.length) return []
	const important = spaces
		.filter((space) => space.space_used_size > 0)
		.sort((a, b) => b.space_used_size - a.space_used_size)
		.slice(0, 4)
	if (!important.length) return []
	const total = important.reduce((sum, space) => sum + space.space_used_size, 0) || 1
	const barWidth = Math.max(8, Math.min(28, width - 40))
	return important.map((space) => {
		const ratio = space.space_used_size / total
		const filled = Math.max(1, Math.round(ratio * barWidth))
		const bar = `${'█'.repeat(filled)}${'░'.repeat(Math.max(0, barWidth - filled))}`
		const name = space.space_name.replace(/_space$/, '').padEnd(12)
		const usedMb = (space.space_used_size / 1024 / 1024).toFixed(1).padStart(5)
		return {
			text: clip(` ${name} ${bar} ${usedMb} MiB (${(ratio * 100).toFixed(0)}%)`, width),
			tone: 'memory' as const,
		}
	})
}

function paletteModalLines(state: TuiState, innerWidth: number): Line[] {
	const query = state.paletteQuery ?? ''
	const cursor = state.paletteCursor ?? Array.from(query).length
	const entries = filterPaletteActions(query)
	const activeIdx = Math.min(state.paletteIndex ?? 0, Math.max(0, entries.length - 1))
	const chosen = entries[activeIdx]
	const lines: Line[] = [
		{
			text: ` › 搜: ${renderInputCursor(query, cursor)}`,
			tone: 'accent',
			bold: true,
			bg: SURFACE_BG,
		},
		{ text: '─'.repeat(innerWidth), tone: 'border' },
	]
	if (!entries.length) {
		lines.push({ text: '  未找到匹配诊断任务；按 Ctrl+U 清空搜索。', tone: 'warning' })
	} else {
		const maxVisible = 6
		const start = Math.max(0, Math.min(entries.length - maxVisible, activeIdx - Math.floor(maxVisible / 2)))
		for (let i = start; i < Math.min(entries.length, start + maxVisible); i++) {
			const entry = entries[i]
			const sel = i === activeIdx
			const badge = entry.shortcut ? `[${entry.shortcut}]` : '   '
			const prefix = `${sel ? '▸' : ' '} ${entry.action.label}`
			const descBudget = Math.max(8, innerWidth - stringWidth(prefix) - stringWidth(badge) - 5)
			const desc = clip(entry.action.purpose, descBudget)
			const gap = Math.max(1, innerWidth - stringWidth(prefix) - stringWidth(desc) - stringWidth(badge) - 3)
			lines.push({
				text: ` ${prefix}  ${desc}${' '.repeat(gap)}${badge}`,
				spans: [
					{ text: ` ${prefix}  `, tone: sel ? 'accent' : undefined, bold: sel },
					{ text: desc, tone: 'muted' },
					{ text: ' '.repeat(gap) },
					{ text: badge, tone: sel ? 'warning' : 'muted', bold: sel },
				],
				selected: sel,
				bg: sel ? ACTIVE_PILL_BG : undefined,
			})
		}
	}
	lines.push({ text: '─'.repeat(innerWidth), tone: 'border' })
	if (chosen) {
		const fields = Object.entries(Object.keys(state.fields).length ? state.fields : chosen.action.defaults)
		const preview = fields.length
			? fields.map(([k, v]) => `${fieldLabels[k] ?? k}: ${v}`).join(' · ')
			: '无需额外参数，按 Enter 立即执行'
		lines.push({ text: clip(` 默认参数 · ${preview}`, innerWidth), tone: 'muted' })
	}
	lines.push({
		text: clip(' ↑↓ 选择 · Enter / Tab 编辑参数并执行 · Esc 返回观测台', innerWidth),
		tone: 'muted',
	})
	return lines
}

function parameterModalLines(state: TuiState, innerWidth: number): Line[] {
	const action = actions[state.actionIndex]
	const fields = Object.keys(state.fields).length ? state.fields : action.defaults
	const fieldEntries = Object.entries(fields)
	const lines: Line[] = [
		{ text: ` ${action.purpose}`, tone: 'muted' },
		{ text: '─'.repeat(innerWidth), tone: 'border' },
	]
	for (const [index, [key, value]] of fieldEntries.entries()) {
		const activeField = index === state.fieldIndex
		const isEnum = Boolean(enumFields[key])
		const renderedValue = isEnum
			? activeField
				? `‹ ${value} ›`
				: value
			: activeField
				? renderInputCursor(value, state.fieldCursor ?? Array.from(value).length)
				: value
		lines.push({
			text: ` ${activeField ? '›' : ' '} ${fieldLabels[key] ?? key}: ${renderedValue}`,
			tone: activeField ? 'accent' : undefined,
			bold: activeField,
			selected: activeField,
			bg: activeField ? ACTIVE_PILL_BG : undefined,
		})
	}
	if (!fieldEntries.length) {
		lines.push({ text: ' 该任务无需额外参数，直接按 Enter 开始执行。', tone: 'muted' })
	}
	lines.push(
		{ text: '' },
		{ text: ' [ Enter 开始采集 ]   ↑↓/Tab 切换字段 · ←→ 光标/选项 · Esc 返回', tone: 'accent', bold: true }
	)
	if (state.error) lines.push({ text: ` 无法执行: ${state.error}`, tone: 'danger', bold: true })
	return lines
}

function runningModalLines(state: TuiState, innerWidth: number): Line[] {
	const action = actions[state.actionIndex]
	const timeoutMs = Math.max(1000, Number(state.fields.timeout ?? action.defaults.timeout ?? 30000) || 30000)
	const pct = Math.min(100, (state.elapsedMs / timeoutMs) * 100)
	const barWidth = Math.max(12, Math.min(36, innerWidth - 16))
	return [
		{ text: ` ${state.progress || '准备连接并执行'}`, tone: 'warning', bold: true },
		{ text: '' },
		{
			text: ` ${meterBar(pct, barWidth)}  ${(state.elapsedMs / 1000).toFixed(1)}s / ${(timeoutMs / 1000).toFixed(0)}s`,
			tone: 'accent',
		},
		{ text: '' },
		{
			text: state.cancelling || state.closing ? ' [ 正在清理，请稍候 ]' : ' [ 采集中 · Esc 请求取消 ]',
			tone: 'warning',
			bold: true,
		},
		{ text: ' 取消等待不代表目标操作已结束，清理完成后可继续诊断。', tone: 'muted' },
	]
}

function wrapped(lines: Line[], width: number): Line[] {
	return lines.flatMap((line) => {
		if (line.spans) return [line]
		return wrapLines([line.text], width).map((text) => ({ ...line, text }))
	})
}

function viewport(lines: Line[], height: number, state: TuiState, focused = true) {
	const selected = focused ? lines.findIndex((line) => line.selected) : -1
	const auto = Math.max(0, selected - height + 1)
	const max = Math.max(0, lines.length - height)
	const offset = Math.min(max, focused && (state.manualScroll || state.scroll > 0) ? state.scroll : auto)
	return { visible: lines.slice(offset, offset + height), offset, max }
}

function scrollableLinesFor(state: TuiState, columns: number, rows: number): { lines: Line[]; height: number } {
	const innerW = Math.max(20, columns - 4)
	const panelH = Math.max(6, rows - 6)
	if (state.help) return { lines: wrapped(helpLines(), innerW), height: panelH }
	if (state.step === 'select') return { lines: wrapped(processLines(state, innerW), innerW), height: panelH }
	if (state.step === 'history') return { lines: wrapped(historyLines(state, innerW), innerW), height: panelH }
	if (state.step === 'result') return { lines: wrapped(resultSummary(state, innerW), innerW), height: panelH }
	if (state.workspaceTab === 'errors')
		return { lines: wrapped(errorDetailLines(state, innerW), innerW), height: panelH }
	if (state.workspaceTab === 'timers')
		return { lines: wrapped(timerDetailLines(state, innerW), innerW), height: panelH }
	if (state.workspaceTab === 'artifacts')
		return { lines: wrapped(artifactLines(state, true, innerW), innerW), height: panelH }
	return { lines: [], height: panelH }
}

interface FramePanelProps {
	width: number
	height: number
	title: string
	rightTitle?: string
	borderTone?: ObservatoryTone
	titleTone?: ObservatoryTone
	rightTone?: ObservatoryTone
	lines: Line[]
	bg?: string
	noColor?: boolean
}

function FramePanel({
	width,
	height,
	title,
	rightTitle,
	borderTone = 'border',
	titleTone = 'accent',
	rightTone = 'muted',
	lines,
	bg,
	noColor,
}: FramePanelProps) {
	const color = (tone?: ObservatoryTone) => (!noColor && tone ? tones[tone] : undefined)
	const panelBg = !noColor ? bg : undefined
	const innerW = Math.max(1, width - 2)
	const bodyRows = Math.max(0, height - 2)
	const top = formatFrameTop(width, title, rightTitle)
	const bottom = formatFrameBottom(width)

	// 将标题和右摘要拆分为独立着色段，保持边框柔和而标题高亮。
	const titleToken = title.trim() ? ` ${clip(title.trim(), Math.max(1, width - 6))} ` : ''
	const titleIdx = titleToken ? top.indexOf(titleToken) : -1
	const rightToken = rightTitle?.trim() ? ` ${rightTitle.trim()} ` : ''
	const rightIdx = rightToken && titleIdx >= 0 ? top.indexOf(rightToken, titleIdx + titleToken.length) : -1

	const renderTop = () => {
		if (noColor || titleIdx < 0) {
			return (
				<Text color={color(borderTone)} backgroundColor={panelBg} wrap='truncate-end'>
					{top}
				</Text>
			)
		}
		const before = top.slice(0, titleIdx)
		const afterTitle = top.slice(titleIdx + titleToken.length)
		if (rightIdx > titleIdx) {
			const mid = top.slice(titleIdx + titleToken.length, rightIdx)
			const afterRight = top.slice(rightIdx + rightToken.length)
			return (
				<Text backgroundColor={panelBg} wrap='truncate-end'>
					<Text color={color(borderTone)}>{before}</Text>
					<Text color={color(titleTone)} bold>
						{titleToken}
					</Text>
					<Text color={color(borderTone)}>{mid}</Text>
					<Text color={color(rightTone)}>{rightToken}</Text>
					<Text color={color(borderTone)}>{afterRight}</Text>
				</Text>
			)
		}
		return (
			<Text backgroundColor={panelBg} wrap='truncate-end'>
				<Text color={color(borderTone)}>{before}</Text>
				<Text color={color(titleTone)} bold>
					{titleToken}
				</Text>
				<Text color={color(borderTone)}>{afterTitle}</Text>
			</Text>
		)
	}

	const rows: Line[] = Array.from({ length: bodyRows }, (_, idx) => lines[idx] ?? { text: '' })

	return (
		<Box flexDirection='column' width={width} height={height} overflow='hidden'>
			{renderTop()}
			{rows.map((line, idx) => {
				const rowBg = !noColor ? (line.bg ?? panelBg) : undefined
				if (line.spans) {
					const fitted = fitSpans(line.spans, innerW)
					return (
						<Text key={`${idx}:${line.text}`} backgroundColor={panelBg} wrap='truncate-end'>
							<Text color={color(borderTone)}>│</Text>
							{fitted.map((span, sIdx) => (
								<Text
									key={`${sIdx}:${span.tone ?? ''}:${span.text}`}
									color={color(span.tone)}
									backgroundColor={!noColor ? (span.bg ?? rowBg) : undefined}
									bold={span.bold || line.bold || line.selected}
								>
									{span.text}
								</Text>
							))}
							<Text color={color(borderTone)}>│</Text>
						</Text>
					)
				}
				const content = padRightWidth(line.text, innerW)
				return (
					<Text key={`${idx}:${content}`} backgroundColor={panelBg} wrap='truncate-end'>
						<Text color={color(borderTone)}>│</Text>
						<Text color={color(line.tone)} backgroundColor={rowBg} bold={line.bold || line.selected}>
							{content}
						</Text>
						<Text color={color(borderTone)}>│</Text>
					</Text>
				)
			})}
			<Text color={color(borderTone)} backgroundColor={panelBg} wrap='truncate-end'>
				{bottom}
			</Text>
		</Box>
	)
}

export interface ViewProps {
	state: TuiState
	columns: number
	rows: number
	now: number
	noColor?: boolean
}

export function TuiView({ state, columns, rows, now, noColor }: ViewProps) {
	if (columns < 70 || rows < 20)
		return (
			<Box flexDirection='column' width={Math.max(1, columns)}>
				<Text>终端窗口过小</Text>
				<Text>请调整到至少 70×20，推荐 80×24 或 120×36。</Text>
				<Text>Ctrl+C 退出；也可使用普通 CLI --json。</Text>
			</Box>
		)

	const color = (tone?: ObservatoryTone) => (!noColor && tone ? tones[tone] : undefined)
	const wide = columns >= 110 && rows >= 30
	const sample = state.samples.at(-1)
	const expired = sample ? isExpired(sample, now) : false
	const age = sample ? sample.ageMs + Math.max(0, now - sample.at) : null
	const activeTab = state.workspaceTab ?? 'overview'
	const isOverlay = Boolean(state.paletteOpen) || state.step === 'collect' || state.step === 'running' || state.closing
	const isFullScreenPage =
		state.help ||
		state.step === 'select' ||
		state.step === 'history' ||
		state.step === 'result' ||
		activeTab === 'errors' ||
		activeTab === 'timers' ||
		activeTab === 'artifacts'

	// 总可用行 = rows - 1（为 Ink 真实 TTY 尾部换行预留最后一行）
	const usableRows = rows - 1
	const headerRows = 2
	const footerRows = 1
	const bodyRows = Math.max(6, usableRows - headerRows - footerRows)

	// 顶部 Row 0：Observatory 状态栏（始终展示 CLI 版本；连接 Agent 时额外展示 Agent 与 SDK 版本，窄屏自适应压缩）
	const compactHeader = columns < 105
	const tightBrand = columns < 132 && Boolean(sample?.agent)
	const headerGap = compactHeader || tightBrand ? ' ' : '  '
	const procPart = state.selected
		? `${clip(processName(state.selected), compactHeader ? 16 : tightBrand ? 18 : 26)} · PID ${state.selected.pid}`
		: '未选择进程'
	const cliTag = formatVersionTag(state.cliVersion ?? getCliVersion()) ?? 'v0.0.1'
	const sdkTag = formatVersionTag(sample?.sdkVersion)
	const agentTag = formatVersionTag(sample?.agentVersion)
	const cliPart = `CLI ${cliTag}`
	const agentPart = compactHeader
		? sample?.agent
			? agentTag
				? `●Agent ${agentTag}`
				: '●Agent'
			: '○Agent'
		: sample?.agent
			? agentTag
				? `● Agent ${agentTag}`
				: '● Agent 已连接'
			: '○ Agent 未连接'
	const sdkPart = sample?.agent
		? compactHeader
			? sdkTag
				? `●SDK ${sdkTag}`
				: sample.sdk
					? '●SDK'
					: undefined
			: sdkTag
				? `● SDK ${sdkTag}`
				: sample.sdk
					? '● SDK 已注册'
					: undefined
		: undefined
	const sourcePart = `来源 ${sample?.source ?? '暂无数据'}`
	const agePart = `${age === null ? '—' : `${(age / 1000).toFixed(1)}s`}${expired ? '(过期)' : ''}`
	const winPart = `[${windowTag(state.windowMs ?? 60_000)}]`
	const headerStatusSpans: Span[] = [
		{
			text: compactHeader || tightBrand ? ' ◆ mito-node ' : ' ◆ mito-node OBSERVATORY ',
			bg: !noColor ? tones.accent : undefined,
			bold: true,
		},
		{ text: ' ' },
		{ text: procPart, bold: true },
		{ text: ' ' },
		{ text: winPart, tone: 'warning', bold: true },
		{ text: headerGap },
		{ text: cliPart, tone: 'muted' },
		{ text: headerGap },
		{ text: agentPart, tone: sample?.agent ? 'accent' : 'muted', bold: Boolean(sample?.agent) },
		...(sdkPart ? [{ text: headerGap }, { text: sdkPart, tone: 'good' as const, bold: true }] : []),
		{ text: headerGap },
		{ text: sourcePart, tone: 'muted' },
		{ text: ' ' },
		{ text: agePart, tone: expired ? 'warning' : 'muted' },
		...(state.paused ? [{ text: ' [已暂停]', tone: 'warning' as const, bold: true }] : []),
	]
	const fittedRow0 = fitSpans(headerStatusSpans, columns)

	// 顶部 Row 1：页签胶囊栏 + 右侧速览提示
	const tabSpans: Span[] = []
	for (const [idx, tab] of tabs.entries()) {
		const isAct = activeTab === tab.id && !state.help && state.step !== 'select' && state.step !== 'history'
		tabSpans.push({
			text: isAct ? `${idx + 1}[ ${tab.label} ]` : `${idx + 1} ${tab.label}`,
			tone: isAct ? 'accent' : 'muted',
			bg: isAct && !noColor ? ACTIVE_PILL_BG : undefined,
			bold: isAct,
		})
		tabSpans.push({ text: '  ' })
	}
	const rightBrand = columns >= 100 ? 'Observatory 诊断工作台 · : 命令面板  D 组合诊断' : ': 命令面板'
	const tabUsed = tabSpans.reduce((acc, s) => acc + stringWidth(s.text), 0)
	const brandWidth = stringWidth(rightBrand)
	if (tabUsed + brandWidth + 1 <= columns) {
		tabSpans.push({ text: ' '.repeat(columns - tabUsed - brandWidth) })
		tabSpans.push({ text: rightBrand, tone: 'muted' })
	}
	const fittedRow1 = fitSpans(tabSpans, columns)

	// 4 枚 KPI 仪表卡（宽屏总览/模态上方展示）
	const renderKpiRow = () => {
		const cardGap = 1
		const baseW = Math.floor((columns - cardGap * 3) / 4)
		const widths = [baseW, baseW, baseW, columns - baseW * 3 - cardGap * 3]
		const barW = Math.max(6, Math.min(13, baseW - 15))
		const cpuVal = sample?.cpu ?? null
		const cpuTone: ObservatoryTone =
			cpuVal !== null && cpuVal >= 95 ? 'danger' : cpuVal !== null && cpuVal >= 80 ? 'warning' : 'accent'
		const heapPct =
			sample?.heapUsed != null && sample?.heapTotal
				? Math.min(100, (sample.heapUsed / Math.max(1, sample.heapTotal)) * 100)
				: null
		const elP99 = sample?.eventLoopP99 ?? null
		const elTone: ObservatoryTone =
			elP99 !== null && elP99 >= 150 ? 'danger' : elP99 !== null && elP99 >= 50 ? 'warning' : 'good'
		const errCount = sample?.errors
		const hasErr = typeof errCount === 'number' && errCount > 0
		const timerGroups = groupTimers(state.tabTimers ?? []).length
		const cpuPeak = state.samples.reduce((m, s) => (s.cpu != null && s.cpu > m ? s.cpu : m), -1)

		const cards: Array<{ title: string; borderTone: ObservatoryTone; titleTone: ObservatoryTone; lines: Line[] }> = [
			{
				title: 'CPU 负载',
				borderTone: cpuVal !== null && cpuVal >= 80 ? cpuTone : ('border' as ObservatoryTone),
				titleTone: cpuTone,
				lines: [
					{
						text: '',
						spans: [
							{ text: ` ${formatMetric(cpuVal, '%').padEnd(8)} `, bold: true },
							{ text: meterBar(cpuVal, barW), tone: cpuTone },
						],
					},
					{
						text: ` User ${formatMetric(sample?.cpuUser, '%')} · 峰 ${cpuPeak >= 0 ? `${cpuPeak.toFixed(1)}%` : '—'}`,
						tone: 'muted' as ObservatoryTone,
					},
				],
			},
			{
				title: '内存 RSS / Heap',
				borderTone: 'border' as ObservatoryTone,
				titleTone: 'memory' as ObservatoryTone,
				lines: [
					{
						text: '',
						spans: [
							{ text: ` ${mib(sample?.rss).padEnd(9)} `, bold: true },
							{ text: meterBar(heapPct, Math.max(5, barW - 1)), tone: 'memory' as ObservatoryTone },
						],
					},
					{
						text: ` Heap ${mib(sample?.heapUsed)} / ${mib(sample?.heapTotal)}`,
						tone: 'muted' as ObservatoryTone,
					},
				],
			},
			{
				title: 'EventLoop p99',
				borderTone: elP99 !== null && elP99 >= 50 ? elTone : ('border' as ObservatoryTone),
				titleTone: elP99 !== null && elP99 >= 50 ? elTone : ('accent' as ObservatoryTone),
				lines: [
					{
						text: '',
						spans: [
							{
								text: ` ${(elP99 !== null ? `${elP99.toFixed(1)} ms` : '暂无数据').padEnd(9)} `,
								bold: true,
								tone: elP99 !== null && elP99 >= 50 ? elTone : undefined,
							},
							{ text: meterBar(elP99 !== null ? Math.min(100, elP99) : 0, Math.max(5, barW - 1)), tone: elTone },
						],
					},
					{
						text:
							elP99 !== null && elP99 >= 50
								? ' ▲ 存在主线程阻塞'
								: elP99 !== null
									? ' ● 事件循环流畅'
									: ' 需接入 SDK (EventLoop)',
						tone: elP99 !== null && elP99 >= 50 ? 'warning' : ('muted' as ObservatoryTone),
					},
				],
			},
			{
				title: '错误 / 活跃定时器',
				borderTone: hasErr ? ('danger' as ObservatoryTone) : ('border' as ObservatoryTone),
				titleTone: hasErr ? ('danger' as ObservatoryTone) : ('good' as ObservatoryTone),
				lines: [
					{
						text: ` 最近错误 ${count(errCount)}  活跃定时器 ${count(sample?.timers)}`,
						tone: hasErr ? 'danger' : undefined,
						bold: true,
					},
					{
						text: hasErr
							? ' ▲ 按 [4] 查看错误堆栈'
							: errCount === null || errCount === undefined
								? ' 仅 Inspector · 需接入 SDK'
								: ` ● 0 异常 · ${timerGroups ? `${timerGroups} 组堆栈` : '按 [5] 查看明细'}`,
						tone: hasErr ? 'danger' : errCount === 0 ? 'good' : ('muted' as ObservatoryTone),
					},
				],
			},
		]

		return (
			<Box flexDirection='row' columnGap={cardGap} height={4}>
				{cards.map((card, i) => (
					<FramePanel
						key={card.title}
						width={widths[i]}
						height={4}
						title={card.title}
						borderTone={card.borderTone}
						titleTone={card.titleTone}
						lines={card.lines}
						bg={SURFACE_BG}
						noColor={noColor}
					/>
				))}
			</Box>
		)
	}

	// 底部三联洞察摘要栏（宽屏总览）
	const renderBottomStrip = (stripH: number) => {
		const gap = 1
		const w1 = Math.floor((columns - gap * 2) / 3)
		const w2 = w1
		const w3 = columns - w1 - w2 - gap * 2
		const insights = buildObservatoryInsights(state.samples, now).map((item) => ({
			text: ` ${item.text}`,
			tone: item.tone,
			bold: item.bold,
		}))
		const extraNotices: Line[] = []
		if (sample?.failure) extraNotices.push({ text: ` 采集提示: ${sample.failure}`, tone: 'warning' })
		if (sample?.errorsDropped || sample?.timersDropped) {
			extraNotices.push({
				text: ` 记录截断: 错误 ${sample.errorsDropped ?? 0} / 定时器 ${sample.timersDropped ?? 0}`,
				tone: 'warning',
			})
		}

		const timerGroups = groupTimers(state.tabTimers ?? [])
		const timerLines: Line[] = timerGroups.length
			? [
					...timerGroups.slice(0, Math.max(1, stripH - 3)).map((g) => ({
						text: ` ${g.name.padEnd(11)} ×${String(g.count).padEnd(4)} (${g.share.toFixed(0)}%) ${shortenPath(cleanFrameUrl(g.stack.split('\n')[0] ?? ''), Math.max(10, w2 - 26))}`,
					})),
					{ text: ' 按 [5] 查看完整聚合堆栈', tone: 'muted' as ObservatoryTone },
				]
			: sample?.timers == null
				? [
						{ text: ' 仅 Inspector：CPU / 内存可用；', tone: 'muted' },
						{ text: ' 错误 / 定时器需接入 SDK 并连接 Agent。', tone: 'muted' },
					]
				: [
						{ text: ` 当前活跃定时器 ${sample.timers} 个`, tone: 'accent' },
						{ text: ' 按 [5] 展开按创建堆栈聚合排行', tone: 'muted' },
					]

		const latestArtifact = state.artifacts?.[0]
		const errArtLines: Line[] = [
			sample?.errors == null
				? { text: ' ○ 错误数据需接入 SDK 与 Agent', tone: 'muted' }
				: sample.errors === 0
					? { text: ' ● 近期无 JS 未捕获错误 (0 条)', tone: 'good' }
					: {
							text: ` ▲ ${sample.recentErrors?.[0]?.name ?? 'Error'}: ${sample.recentErrors?.[0]?.message ?? `${sample.errors} 条错误`}`,
							tone: 'danger',
						},
			...(latestArtifact
				? [
						{
							text: ` ◆ ${latestArtifact.command} · ${latestArtifact.timestamp.slice(11, 19)}`,
							tone: 'accent' as ObservatoryTone,
						},
						{ text: `   ${shortenPath(latestArtifact.path, Math.max(12, w3 - 6))}`, tone: 'muted' as ObservatoryTone },
					]
				: [{ text: ' 暂无诊断产物 · 按 [D] 或 [:] 采集', tone: 'muted' as ObservatoryTone }]),
			{ text: ' 按 [H] 历史对比 · [6] 复制路径', tone: 'muted' },
		]

		return (
			<Box flexDirection='row' columnGap={gap} height={stripH}>
				<FramePanel
					width={w1}
					height={stripH}
					title='智能诊断洞察'
					borderTone='border'
					titleTone='warning'
					lines={[...extraNotices, ...insights]}
					bg={SURFACE_BG}
					noColor={noColor}
				/>
				<FramePanel
					width={w2}
					height={stripH}
					title={`定时器 Top 堆栈 (${count(sample?.timers)})`}
					borderTone='border'
					titleTone='accent'
					lines={timerLines}
					bg={SURFACE_BG}
					noColor={noColor}
				/>
				<FramePanel
					width={w3}
					height={stripH}
					title='最近错误 & 产物'
					borderTone='border'
					titleTone='good'
					lines={errArtLines}
					bg={SURFACE_BG}
					noColor={noColor}
				/>
			</Box>
		)
	}

	// 底部单行快捷键状态条
	const scrollInfo = isFullScreenPage
		? (() => {
				const s = scrollableLinesFor(state, columns, rows)
				const v = viewport(s.lines, s.height, state)
				return v.max > 0 ? `PgUp/PgDn ${v.offset + 1}/${s.lines.length}` : ''
			})()
		: ''

	const renderFooter = () => {
		let items: Array<[string, string]>
		if (state.paletteOpen) {
			items = [
				['↑↓', '选择'],
				['Enter', '配置/执行'],
				['Ctrl+U', '清空'],
				['Esc', '关闭'],
				['Ctrl+C', '退出'],
			]
		} else if (state.step === 'collect') {
			items = [
				['↑↓', '切换字段'],
				['←→', '光标/枚举'],
				['Enter', '开始采集'],
				['Esc', '返回'],
				['?', '帮助'],
				['Ctrl+C', '退出'],
			]
		} else if (state.step === 'select') {
			items = [
				['↑↓', '选择'],
				['Enter', '确认'],
				['/', '搜索'],
				['S', '排序'],
				['R', '刷新'],
				['X', '完整命令'],
				['H', '历史'],
				['Ctrl+C', '退出'],
			]
		} else if (state.step === 'history') {
			items = [
				['↑↓', '选择'],
				['Space', '勾选对比'],
				['C', '执行对比'],
				['F', '过滤PID'],
				['Enter', '详情'],
				['Esc', '返回'],
				['Ctrl+C', '退出'],
			]
		} else if (state.step === 'result') {
			items = [
				['↑↓', '滚动'],
				['V', '原始JSON'],
				['/', '搜索'],
				[':', '命令面板'],
				['R', '重试'],
				['Enter', '返回'],
				['Ctrl+C', '退出'],
			]
		} else {
			items = [
				[':', '命令面板'],
				['D', '组合诊断'],
				['C', 'Profile'],
				['M', '堆快照'],
				['P', '切进程'],
				['H', '历史'],
				['T', `窗${windowTag(state.windowMs ?? 60_000)}`],
				['Z', '缩放'],
				['Space', '暂停'],
				['?', '帮助'],
			]
		}
		// 始终在底栏右侧保留退出与滚动提示，防止窄屏下被中部快捷键挤掉。
		const pinnedRight = `${scrollInfo ? `${scrollInfo} · ` : ''}Ctrl+C 退出`
		const rightW = stringWidth(pinnedRight) + 1
		const leftBudget = Math.max(0, columns - rightW)
		const spans: Span[] = []
		let leftUsed = 0
		for (const [k, desc] of items) {
			if (k === 'Ctrl+C') continue
			const keyText = ` ${k} `
			const descText = ` ${desc} `
			const pieceW = stringWidth(keyText) + stringWidth(descText)
			if (leftUsed + pieceW > leftBudget) break
			spans.push({
				text: keyText,
				bg: !noColor ? tones.accent : undefined,
				bold: true,
			})
			spans.push({ text: descText, tone: 'muted' })
			leftUsed += pieceW
		}
		if (leftUsed < leftBudget) {
			spans.push({ text: ' '.repeat(leftBudget - leftUsed) })
		}
		spans.push({ text: ` ${pinnedRight}`, tone: 'muted' })
		const fitted = fitSpans(spans, columns)
		return (
			<Box height={footerRows}>
				<Text backgroundColor={!noColor ? SURFACE_BG : undefined} wrap='truncate-end'>
					{fitted.map((span, idx) => (
						<Text
							key={`${idx}:${span.text}`}
							color={!noColor && span.bg ? BADGE_FG : color(span.tone)}
							backgroundColor={!noColor ? (span.bg ?? SURFACE_BG) : undefined}
							bold={span.bold}
						>
							{span.text}
						</Text>
					))}
				</Text>
			</Box>
		)
	}

	// 主内容区渲染
	const renderBody = () => {
		// 0. 帮助页最高优先级（即便处于参数模态中按 ? 也能即时查看键盘帮助而不丢失输入内容）
		if (state.help) {
			const innerW = Math.max(20, columns - 2)
			const bodyH = Math.max(4, bodyRows - 2)
			const visible = viewport(wrapped(helpLines(), innerW), bodyH, state, true)
			return (
				<FramePanel
					width={columns}
					height={bodyRows}
					title='键盘帮助'
					rightTitle='Esc / ? 关闭'
					borderTone='accent'
					titleTone='accent'
					lines={visible.visible}
					noColor={noColor}
				/>
			)
		}

		// 1. 居中命令面板 / 参数模态 / 运行中进度模态（宽屏保留上方 4 KPI 实时跳动！）
		if (isOverlay) {
			const showTopKpi = wide && state.step !== 'select' && state.step !== 'history'
			const modalAreaH = bodyRows - (showTopKpi ? 4 : 0)
			const modalW = Math.min(state.paletteOpen ? 76 : 72, columns - 2)
			const modalInnerW = modalW - 2
			let modalTitle = ''
			let modalRight = 'Esc 关闭'
			let modalBorder: ObservatoryTone = 'accent'
			let modalLines: Line[] = []
			if (state.paletteOpen) {
				modalTitle = '◆ 命令面板 · 快速执行诊断任务'
				modalLines = paletteModalLines(state, modalInnerW)
			} else if (state.step === 'running' || state.closing) {
				modalTitle = `◆ 执行中 · ${actions[state.actionIndex]?.label ?? ''}`
				modalRight = 'Esc 取消'
				modalBorder = 'warning'
				modalLines = runningModalLines(state, modalInnerW)
			} else {
				modalTitle = `◆ 参数设置 · ${actions[state.actionIndex]?.label ?? ''}`
				modalRight = 'Enter 执行 · Esc 返回'
				modalLines = parameterModalLines(state, modalInnerW)
			}
			const modalH = Math.min(modalAreaH, Math.max(8, modalLines.length + 2))
			return (
				<Box flexDirection='column' height={bodyRows}>
					{showTopKpi && renderKpiRow()}
					<Box height={modalAreaH} justifyContent='center' alignItems='center'>
						<FramePanel
							width={modalW}
							height={modalH}
							title={modalTitle}
							rightTitle={modalRight}
							borderTone={modalBorder}
							titleTone={modalBorder}
							lines={modalLines}
							bg={SURFACE_BG}
							noColor={noColor}
						/>
					</Box>
				</Box>
			)
		}

		// 2. 全宽功能页（帮助 / 进程选择 / 历史浏览 / 诊断结果 / 错误 / 定时器 / 产物）
		if (isFullScreenPage) {
			const innerW = Math.max(20, columns - 2)
			const bodyH = Math.max(4, bodyRows - 2)
			let title = 'Observatory'
			let rightTitle = ''
			let borderTone: ObservatoryTone = 'accent'
			let rawLines: Line[]
			if (state.help) {
				title = '键盘帮助'
				rightTitle = 'Esc / ? 关闭'
				rawLines = helpLines()
			} else if (state.step === 'select') {
				title = 'Node.js 进程选择'
				rightTitle = `${filterProcesses(state.processes, state.query).length} 个进程`
				rawLines = processLines(state, innerW)
			} else if (state.step === 'history') {
				title = '交互式历史记录浏览'
				rightTitle = `已选 ${state.compareSelectedIds?.length ?? 0}/2`
				rawLines = historyLines(state, innerW)
			} else if (state.step === 'result') {
				title = `诊断结果 · ${actions[state.actionIndex]?.label ?? state.result?.command ?? ''}`
				rightTitle = state.result?.success ? '完成' : '未完成'
				borderTone = state.result?.success ? 'good' : 'danger'
				rawLines = resultSummary(state, innerW)
			} else if (activeTab === 'errors') {
				title = `错误明细 (${count(sample?.errors)})`
				rightTitle = 'X/Enter 展开堆栈 · R 刷新'
				borderTone = typeof sample?.errors === 'number' && sample.errors > 0 ? 'danger' : 'accent'
				rawLines = errorDetailLines(state, innerW)
			} else if (activeTab === 'timers') {
				title = `活跃定时器分组 (${count(sample?.timers)})`
				rightTitle = 'X/Enter 展开堆栈 · R 刷新'
				rawLines = timerDetailLines(state, innerW)
			} else {
				title = `诊断产物 (${state.artifacts?.length ?? 0})`
				rightTitle = 'Y 复制路径 · Enter 打开报告'
				rawLines = artifactLines(state, true, innerW)
			}
			const fittedLines = wrapped(rawLines, innerW)
			const visible = viewport(fittedLines, bodyH, state, true)
			return (
				<FramePanel
					width={columns}
					height={bodyRows}
					title={title}
					rightTitle={rightTitle}
					borderTone={borderTone}
					titleTone={borderTone}
					lines={visible.visible}
					noColor={noColor}
				/>
			)
		}

		// 3. CPU 专页：全宽超高分辨率 Total/User 双曲线 + 洞察条
		if (activeTab === 'cpu') {
			const noteH = wide ? 5 : 4
			const chartH = Math.max(8, bodyRows - noteH)
			const plotH = snapPlotHeight(chartH - 5, 17)
			const actualChartH = plotH + 5
			const card = buildChartCard(state, 'cpu', now, columns, actualChartH, Boolean(noColor), {
				secondaryMetric: 'cpuUser',
				title: 'CPU 使用率 (%) · Total(青) / User(蓝)',
			})
			const obs = observation(state.samples, now)
			return (
				<Box flexDirection='column' height={bodyRows}>
					<FramePanel
						width={columns}
						height={actualChartH}
						title={card.title}
						rightTitle={card.rightTitle}
						borderTone={card.borderTone}
						titleTone={card.titleTone}
						lines={card.lines}
						noColor={noColor}
					/>
					<FramePanel
						width={columns}
						height={Math.max(3, bodyRows - actualChartH)}
						title='CPU 采样说明与快捷操作'
						borderTone='border'
						titleTone='accent'
						lines={[
							{ text: ` ${obs.detail}` },
							{ text: ' ┄ 80% 告警线 · ┈ 均值线 · Z 切换缩放 · T 时间窗 · Space 暂停 · G 样式', tone: 'muted' },
							{ text: ' 按 [C] 采集 CPU Profile · 按 [D] 一键组合诊断定位热点函数', tone: 'good' },
						]}
						bg={SURFACE_BG}
						noColor={noColor}
					/>
				</Box>
			)
		}

		// 4. 内存专页：RSS + HeapUsed/Total 全宽双图 + V8 堆空间分布占比条
		if (activeTab === 'memory') {
			const spaces = heapSpacesLines(state, columns - 4)
			const spaceBoxH = spaces.length ? Math.min(7, spaces.length + 3) : 4
			const chartAvail = Math.max(8, bodyRows - spaceBoxH)
			const plotH = snapPlotHeight(chartAvail - 5, 13)
			const actualChartH = plotH + 5
			const leftW = Math.floor((columns - 1) / 2)
			const rightW = columns - leftW - 1
			const rssCard = buildChartCard(state, 'rss', now, leftW, actualChartH, Boolean(noColor))
			const heapCard = buildChartCard(state, 'heapUsed', now, rightW, actualChartH, Boolean(noColor), {
				secondaryMetric: 'heapTotal',
				title: 'Heap 已用 (MiB) / 总量',
			})
			return (
				<Box flexDirection='column' height={bodyRows}>
					<Box flexDirection='row' columnGap={1} height={actualChartH}>
						<FramePanel
							width={leftW}
							height={actualChartH}
							title={rssCard.title}
							rightTitle={rssCard.rightTitle}
							borderTone={rssCard.borderTone}
							titleTone={rssCard.titleTone}
							lines={rssCard.lines}
							noColor={noColor}
						/>
						<FramePanel
							width={rightW}
							height={actualChartH}
							title={heapCard.title}
							rightTitle={heapCard.rightTitle}
							borderTone={heapCard.borderTone}
							titleTone={heapCard.titleTone}
							lines={heapCard.lines}
							noColor={noColor}
						/>
					</Box>
					<FramePanel
						width={columns}
						height={Math.max(3, bodyRows - actualChartH)}
						title='V8 堆空间分布（Top 4）'
						rightTitle='按 [M] 保存堆快照'
						borderTone='border'
						titleTone='memory'
						lines={
							spaces.length
								? [
										...spaces,
										{ text: ' RSS 为进程驻留内存；Heap 为 V8 JS 堆（蓝色虚点为 HeapTotal）。', tone: 'muted' },
									]
								: [{ text: ' 暂无 V8 堆空间明细；接入 SDK 或运行 [:] memory 查看完整堆空间。', tone: 'muted' }]
						}
						bg={SURFACE_BG}
						noColor={noColor}
					/>
				</Box>
			)
		}

		// 5. Observatory 总览页（默认核心视图）
		if (wide) {
			const kpiH = 4
			const bottomH = 7
			const chartAvail = Math.max(8, bodyRows - kpiH - bottomH)
			const plotH = snapPlotHeight(chartAvail - 5, 17)
			const actualChartH = plotH + 5
			const leftW = Math.floor((columns - 1) / 2)
			const rightW = columns - leftW - 1
			const cpuCard = buildChartCard(state, 'cpu', now, leftW, actualChartH, Boolean(noColor), {
				secondaryMetric: 'cpuUser',
				title: 'CPU 使用率 (%) · Total/User',
			})
			const memCard = buildChartCard(state, 'rss', now, rightW, actualChartH, Boolean(noColor), {
				title: '内存 RSS (MiB)',
			})
			const remainBottom = Math.max(5, bodyRows - kpiH - actualChartH)
			return (
				<Box flexDirection='column' height={bodyRows}>
					{renderKpiRow()}
					<Box flexDirection='row' columnGap={1} height={actualChartH}>
						<FramePanel
							width={leftW}
							height={actualChartH}
							title={cpuCard.title}
							rightTitle={cpuCard.rightTitle}
							borderTone={cpuCard.borderTone}
							titleTone={cpuCard.titleTone}
							lines={cpuCard.lines}
							noColor={noColor}
						/>
						<FramePanel
							width={rightW}
							height={actualChartH}
							title={memCard.title}
							rightTitle={memCard.rightTitle}
							borderTone={memCard.borderTone}
							titleTone={memCard.titleTone}
							lines={memCard.lines}
							noColor={noColor}
						/>
					</Box>
					{renderBottomStrip(remainBottom)}
				</Box>
			)
		}

		// 紧凑模式（80×24 / 70×20 / 120×20）：1 行精简 KPI 条 + 可选告警行 + 全宽双 Braille 图！
		const warningParts: string[] = []
		if (sample?.failure) warningParts.push(`采集提示: ${sample.failure}`)
		if (sample?.errorsDropped || sample?.timersDropped) {
			warningParts.push(`记录截断: 错${sample.errorsDropped ?? 0}/定${sample.timersDropped ?? 0}`)
		}
		const warnRows = warningParts.length ? 1 : 0
		const kpiCompactRows = 1 + warnRows
		const chartAvail = Math.max(8, bodyRows - kpiCompactRows)
		const plotH = snapPlotHeight(chartAvail - 5, 13)
		const actualChartH = Math.min(chartAvail, plotH + 5)
		const leftW = Math.floor((columns - 1) / 2)
		const rightW = columns - leftW - 1
		const cpuCard = buildChartCard(state, 'cpu', now, leftW, actualChartH, Boolean(noColor))
		const memCard = buildChartCard(state, 'rss', now, rightW, actualChartH, Boolean(noColor))
		const elCompact = sample?.eventLoopP99 != null ? ` EL ${sample.eventLoopP99.toFixed(0)}ms` : ''
		const kpiCompact = clip(
			`CPU ${formatMetric(sample?.cpu, '%')}  RSS ${mib(sample?.rss)}  Heap ${mib(sample?.heapUsed)}/${mib(sample?.heapTotal)}${elCompact}  最近错误 ${count(sample?.errors)}  活跃定时器 ${count(sample?.timers)}`,
			columns
		)
		return (
			<Box flexDirection='column' height={bodyRows}>
				<Text bold wrap='truncate-end'>
					{kpiCompact}
				</Text>
				{warningParts.length > 0 && (
					<Text color={color('warning')} wrap='truncate-end'>
						{clip(warningParts.join(' · '), columns)}
					</Text>
				)}
				<Box flexDirection='row' columnGap={1} height={actualChartH}>
					<FramePanel
						width={leftW}
						height={actualChartH}
						title={cpuCard.title}
						rightTitle={cpuCard.rightTitle}
						borderTone={cpuCard.borderTone}
						titleTone={cpuCard.titleTone}
						lines={cpuCard.lines}
						noColor={noColor}
					/>
					<FramePanel
						width={rightW}
						height={actualChartH}
						title={memCard.title}
						rightTitle={memCard.rightTitle}
						borderTone={memCard.borderTone}
						titleTone={memCard.titleTone}
						lines={memCard.lines}
						noColor={noColor}
					/>
				</Box>
			</Box>
		)
	}

	return (
		<Box flexDirection='column' width={columns} height={usableRows}>
			<Box flexDirection='column' height={headerRows}>
				<Text backgroundColor={!noColor ? SURFACE_BG : undefined} wrap='truncate-end'>
					{fittedRow0.map((span, idx) => (
						<Text
							key={`${idx}:${span.text}`}
							color={!noColor && span.bg ? BADGE_FG : color(span.tone)}
							backgroundColor={!noColor ? (span.bg ?? SURFACE_BG) : undefined}
							bold={span.bold}
						>
							{span.text}
						</Text>
					))}
				</Text>
				<Text wrap='truncate-end'>
					{fittedRow1.map((span, idx) => (
						<Text
							key={`${idx}:${span.text}`}
							color={color(span.tone)}
							backgroundColor={!noColor ? span.bg : undefined}
							bold={span.bold}
						>
							{span.text}
						</Text>
					))}
				</Text>
			</Box>
			{renderBody()}
			{renderFooter()}
		</Box>
	)
}

export interface AppProps {
	controller: TuiController
	initialPid?: number
	columns?: number
	rows?: number
	noColor?: boolean
}

export function InteractiveApp({ controller, initialPid, columns, rows, noColor }: AppProps) {
	const state = useSyncExternalStore(controller.subscribe, controller.getSnapshot)
	const { stdout } = useStdout()
	const { exit } = useApp()
	const [dimensions, setDimensions] = useState({ columns: stdout.columns || 80, rows: stdout.rows || 24 })
	const [now, setNow] = useState(Date.now())

	useEffect(() => {
		void controller.refreshProcesses(initialPid)
		const resize = () => setDimensions({ columns: stdout.columns || 80, rows: stdout.rows || 24 })
		stdout.on('resize', resize)
		// 500ms 时钟足以平滑更新样本年龄，避免 100ms 频繁空转触发全树布局计算。
		const timer = setInterval(() => setNow(Date.now()), 500)
		return () => {
			stdout.off('resize', resize)
			clearInterval(timer)
			controller.dispose()
		}
	}, [controller, initialPid, stdout])

	const scroll = (delta: number) => {
		const current = controller.getSnapshot()
		const pane = scrollableLinesFor(current, columns ?? dimensions.columns, rows ?? dimensions.rows)
		const window = viewport(pane.lines, pane.height, current)
		controller.scroll(delta, { current: window.offset, max: window.max })
	}

	useInput((input, key) => {
		const state = controller.getSnapshot()
		if (key.ctrl && input === 'c') {
			void controller.shutdown().then(() => {
				process.exitCode = 130
				exit()
			})
			return
		}
		if (state.closing) return
		if (key.escape) {
			controller.back()
			return
		}
		if (state.help) {
			if (input === '?') controller.toggleHelp()
			else if (key.upArrow || input === 'k') scroll(-1)
			else if (key.downArrow || input === 'j') scroll(1)
			else if (key.pageDown) scroll(8)
			else if (key.pageUp) scroll(-8)
			return
		}
		// 运行时保留原始任务与参数，切换页签或打开命令面板不能改变取消操作对应的命令。
		if (state.step === 'running') {
			return
		}
		// 命令面板浮层输入与导航隔离，避免输入字符触发全局快捷键。
		if (state.paletteOpen) {
			const query = state.paletteQuery ?? ''
			const current = { value: query, cursor: state.paletteCursor ?? Array.from(query).length }
			if (key.upArrow) controller.movePaletteSelection(-1)
			else if (key.downArrow) controller.movePaletteSelection(1)
			else if (key.return || key.tab) controller.confirmPaletteSelection()
			else if (key.leftArrow) controller.setPaletteCursor(moveCursor(current, -1).cursor)
			else if (key.rightArrow) controller.setPaletteCursor(moveCursor(current, 1).cursor)
			else if (key.ctrl && input === 'a') controller.setPaletteCursor(moveHome(current).cursor)
			else if (key.ctrl && input === 'e') controller.setPaletteCursor(moveEnd(current).cursor)
			else if (key.ctrl && input === 'u') controller.setPaletteQuery('', 0)
			else if (key.ctrl && input === 'w') {
				const next = deleteWordBackward(current)
				controller.setPaletteQuery(next.value, next.cursor)
			} else if (key.backspace || key.delete) {
				const next = backspace(current)
				controller.setPaletteQuery(next.value, next.cursor)
			} else if (!key.ctrl && !key.meta && input) {
				const next = insertText(current, input)
				controller.setPaletteQuery(next.value, next.cursor)
			}
			return
		}
		if (input === '?') {
			controller.toggleHelp()
			return
		}
		if (state.step === 'select' && state.searching) {
			const current = { value: state.query, cursor: state.queryCursor ?? Array.from(state.query).length }
			if (key.return) controller.stopSearch()
			else if (key.leftArrow) controller.setQueryCursor(moveCursor(current, -1).cursor)
			else if (key.rightArrow) controller.setQueryCursor(moveCursor(current, 1).cursor)
			else if (key.ctrl && input === 'a') controller.setQueryCursor(moveHome(current).cursor)
			else if (key.ctrl && input === 'e') controller.setQueryCursor(moveEnd(current).cursor)
			else if (key.ctrl && input === 'u') controller.setQuery('', 0)
			else if (key.ctrl && input === 'w') {
				const next = deleteWordBackward(current)
				controller.setQuery(next.value, next.cursor)
			} else if (key.backspace || key.delete) {
				const next = backspace(current)
				controller.setQuery(next.value, next.cursor)
			} else if (!key.ctrl && !key.meta && input) {
				const next = insertText(current, input)
				controller.setQuery(next.value, next.cursor)
			}
			return
		}
		if (state.step === 'result' && state.resultSearching) {
			const query = state.resultQuery ?? ''
			if (key.return) controller.stopResultSearch()
			else if (key.ctrl && input === 'u') controller.setResultQuery('')
			else if (key.backspace || key.delete) controller.setResultQuery(Array.from(query).slice(0, -1).join(''))
			else if (!key.ctrl && !key.meta && input) controller.setResultQuery(query + input.replace(/[\r\n]/g, ''))
			return
		}
		if (state.step === 'history') {
			if (key.upArrow || input === 'k') controller.moveHistorySelection(-1)
			else if (key.downArrow || input === 'j') controller.moveHistorySelection(1)
			else if (input === ' ') controller.toggleHistoryCompareSelect()
			else if (key.return) void controller.openSelectedHistoryRecord()
			else if (input.toLowerCase() === 'c') void controller.runSelectedHistoryCompare()
			else if (input.toLowerCase() === 'f') controller.toggleHistoryFilter()
			else if (input.toLowerCase() === 'r') void controller.openHistoryBrowser()
			return
		}
		// 参数设置模态：完整光标与枚举编辑，隔离单键快捷键防止误跳页签。
		if (state.step === 'collect') {
			const fieldKeys = Object.keys(state.fields)
			const field = fieldKeys[state.fieldIndex]
			if (key.return) {
				void controller.run()
				return
			}
			if (!field) return
			const isEnum = Boolean(enumFields[field])
			if (key.upArrow || (key.tab && key.shift)) controller.moveSelection(-1)
			else if (key.downArrow || key.tab) controller.moveSelection(1)
			else if (isEnum && (key.leftArrow || key.rightArrow || input === ' '))
				controller.cycleEnumField(field, key.leftArrow ? -1 : 1)
			else if (!isEnum) {
				const value = state.fields[field] ?? ''
				const current = { value, cursor: state.fieldCursor ?? Array.from(value).length }
				if (key.leftArrow) controller.setFieldCursor(moveCursor(current, -1).cursor)
				else if (key.rightArrow) controller.setFieldCursor(moveCursor(current, 1).cursor)
				else if (key.ctrl && input === 'a') controller.setFieldCursor(moveHome(current).cursor)
				else if (key.ctrl && input === 'e') controller.setFieldCursor(moveEnd(current).cursor)
				else if (key.ctrl && input === 'u') {
					const next = clearInput()
					controller.setField(field, next.value, next.cursor)
				} else if (key.ctrl && input === 'w') {
					const next = deleteWordBackward(current)
					controller.setField(field, next.value, next.cursor)
				} else if (key.backspace) {
					const next = backspace(current)
					controller.setField(field, next.value, next.cursor)
				} else if (key.delete) {
					const next = current.cursor < Array.from(current.value).length ? deleteForward(current) : backspace(current)
					controller.setField(field, next.value, next.cursor)
				} else if (!key.ctrl && !key.meta && input) {
					const next = insertText(current, input)
					controller.setField(field, next.value, next.cursor)
				}
			}
			return
		}
		// 任意非选择页面按 : 或 Ctrl+K 呼出居中命令面板
		if (state.step !== 'select' && (input === ':' || (key.ctrl && input === 'k'))) {
			controller.openPalette()
			return
		}
		if (key.pageDown) {
			scroll(8)
			return
		}
		if (key.pageUp) {
			scroll(-8)
			return
		}
		// 1–6 数字快捷键直达观测台页签
		if (state.step !== 'select' && state.step !== 'result' && /^[1-6]$/.test(input)) {
			const targetTab = tabs[Number(input) - 1]?.id
			if (targetTab) controller.setWorkspaceTab(targetTab)
			return
		}
		if (state.step !== 'select' && state.step !== 'result' && (key.leftArrow || key.rightArrow)) {
			controller.cycleWorkspaceTab(key.rightArrow ? 1 : -1)
			return
		}
		if (key.upArrow || key.downArrow) {
			const delta = key.downArrow ? 1 : -1
			if (state.step === 'select') {
				controller.moveSelection(delta)
			} else if (state.step === 'result') {
				scroll(delta)
			} else if (
				state.workspaceTab === 'errors' ||
				state.workspaceTab === 'timers' ||
				state.workspaceTab === 'artifacts'
			) {
				controller.moveTabItem(delta)
			} else {
				scroll(delta)
			}
			return
		}
		if (input === 'j' || input === 'k') {
			scroll(input === 'j' ? 1 : -1)
			return
		}
		if (input.toLowerCase() === 'p') {
			controller.switchProcess()
			return
		}
		if (input.toLowerCase() === 'h') {
			void controller.openHistoryBrowser()
			return
		}
		if (input.toLowerCase() === 'x') {
			controller.toggleExpanded()
			return
		}
		if (state.step === 'status') {
			const lower = input.toLowerCase()
			if (lower === 'd') {
				controller.openAction('diagnose')
				return
			}
			if (lower === 'c') {
				controller.openAction('cpuprofile')
				return
			}
			if (lower === 'm') {
				controller.openAction('heapsnapshot')
				return
			}
			if (lower === 'e') {
				controller.openAction('run-code')
				return
			}
			if (lower === 'y' && state.workspaceTab === 'artifacts') {
				controller.copySelectedArtifact()
				return
			}
			if (lower === 'r') {
				if (state.workspaceTab === 'errors' || state.workspaceTab === 'timers')
					void controller.refreshTabDetail(state.workspaceTab)
				else if (state.workspaceTab === 'artifacts') void controller.refreshArtifacts()
				return
			}
			if (lower === 't') {
				controller.cycleTimeWindow()
				return
			}
			if (lower === 'z') {
				controller.toggleScaleMode()
				return
			}
			if (lower === 'g') {
				controller.cycleChartStyle()
				return
			}
			if (input === ' ') {
				controller.togglePaused()
				return
			}
		}
		if (state.step === 'select') {
			if (input === '/') controller.search()
			else if (input.toLowerCase() === 's') controller.cycleProcessSort()
			else if (input.toLowerCase() === 'r') void controller.refreshProcesses()
			else if (key.return) {
				const proc = filterProcesses(state.processes, state.query)[state.processIndex]
				if (proc) controller.selectProcess(proc)
			}
		} else if (state.step === 'result') {
			if (input.toLowerCase() === 'v') controller.toggleRawJson()
			else if (input === '/') controller.startResultSearch()
			else if ((input === 'n' || input === 'N') && state.resultQuery?.trim()) {
				const pane = scrollableLinesFor(state, columns ?? dimensions.columns, rows ?? dimensions.rows)
				const term = state.resultQuery.trim().toLocaleLowerCase()
				const matches = pane.lines
					.map((line, idx) => (line.text.toLocaleLowerCase().includes(term) ? idx : -1))
					.filter((idx) => idx >= 0)
				controller.stepResultMatch(input === 'N' ? -1 : 1, matches)
			} else if (input.toLowerCase() === 'r') controller.retry()
			else if (key.return) controller.back()
		} else if (key.return) {
			if (state.workspaceTab === 'artifacts') {
				void controller.openSelectedArtifact()
			} else if (state.workspaceTab === 'errors' || state.workspaceTab === 'timers') {
				controller.toggleExpanded()
			} else {
				controller.openPalette()
			}
		}
	})

	const effectiveNow = state.paused && state.pausedAt !== undefined ? state.pausedAt : now
	return (
		<TuiView
			state={state}
			columns={columns ?? dimensions.columns}
			rows={rows ?? dimensions.rows}
			now={effectiveNow}
			noColor={noColor}
		/>
	)
}
