import stringWidth from 'string-width'
import { actions, clip, type DashboardSample, observation } from './model.js'

export type ActionDefinition = (typeof actions)[number]

export type ObservatoryTone =
	| 'accent'
	| 'accentFill'
	| 'secondary'
	| 'memory'
	| 'memoryFill'
	| 'warning'
	| 'danger'
	| 'muted'
	| 'good'
	| 'border'

export interface PaletteEntry {
	index: number
	action: ActionDefinition
	shortcut?: string
}

export interface InsightLine {
	text: string
	tone?: ObservatoryTone
	bold?: boolean
}

const SHORTCUT_MAP: Record<string, string> = {
	diagnose: 'D',
	cpuprofile: 'C',
	heapsnapshot: 'M',
	'run-code': 'E',
	history: 'H',
}

export function actionShortcut(actionId: string): string | undefined {
	return SHORTCUT_MAP[actionId]
}

/** 渲染固定宽度的分段进度条（0–100% 钳制），用于 KPI 仪表卡一眼识别负载水位。 */
export function meterBar(percent: number | null | undefined, width: number): string {
	const safeWidth = Math.max(0, Math.floor(width))
	if (!safeWidth) return ''
	if (percent === null || percent === undefined || !Number.isFinite(percent) || percent <= 0) {
		return '░'.repeat(safeWidth)
	}
	const clamped = Math.max(0, Math.min(100, percent))
	const filled = Math.round((clamped / 100) * safeWidth)
	return `${'█'.repeat(filled)}${'░'.repeat(safeWidth - filled)}`
}

/**
 * 构造严格等宽的圆角内嵌标题顶边框：╭─ Title ─── Right ─╮。
 * 边框直接承载面板标题与右对齐指标摘要，省去盒内标题行以最大化 Braille 曲线画布。
 */
export function formatFrameTop(width: number, title: string, rightTitle?: string): string {
	const w = Math.max(4, Math.floor(width))
	const inner = w - 2
	if (inner <= 2) return `╭${'─'.repeat(inner)}╮`

	const cleanTitle = title.trim()
	const cleanRight = rightTitle?.trim() ?? ''
	// 左右预留 1 个连字符边角，确保视觉圆角完整
	const rightPart = cleanRight ? ` ${cleanRight} ` : ''
	const rightWidth = rightPart ? stringWidth(rightPart) : 0
	const titleBudget = Math.max(1, inner - 2 - (rightWidth > 0 && rightWidth + 8 <= inner ? rightWidth + 1 : 0))
	const fittedTitle = cleanTitle ? ` ${clip(cleanTitle, titleBudget)} ` : ''
	const titleWidth = stringWidth(fittedTitle)

	const showRight = rightWidth > 0 && 1 + titleWidth + 1 + rightWidth + 1 <= inner
	if (showRight) {
		const dashFill = Math.max(1, inner - 1 - titleWidth - rightWidth - 1)
		return `╭─${fittedTitle}${'─'.repeat(dashFill)}${rightPart}─╮`
	}
	const tailDash = Math.max(0, inner - 1 - titleWidth)
	return `╭─${fittedTitle}${'─'.repeat(tailDash)}╮`
}

export function formatFrameBottom(width: number): string {
	return `╰${'─'.repeat(Math.max(0, Math.floor(width) - 2))}╯`
}

/** 按命令面板输入关键词模糊匹配 11 项诊断任务，支持英文 id、中文名称、用途和单键热键。 */
export function filterPaletteActions(query: string): PaletteEntry[] {
	const all: PaletteEntry[] = actions.map((action, index) => ({
		index,
		action,
		shortcut: SHORTCUT_MAP[action.id],
	}))
	const term = query.trim().toLocaleLowerCase()
	if (!term) return all
	const scored = all
		.map((entry) => {
			const id = entry.action.id.toLocaleLowerCase()
			const label = entry.action.label.toLocaleLowerCase()
			const purpose = entry.action.purpose.toLocaleLowerCase()
			const hk = (entry.shortcut ?? '').toLocaleLowerCase()
			let score = 0
			if (hk && hk === term) score = 100
			else if (id === term) score = 95
			else if (id.startsWith(term)) score = 85
			else if (label.includes(term)) score = 75
			else if (id.includes(term)) score = 65
			else if (purpose.includes(term)) score = 50
			return { entry, score }
		})
		.filter((item) => item.score > 0)
		.sort((a, b) => b.score - a.score || a.entry.index - b.entry.index)
	return scored.map((item) => item.entry)
}

/** 汇总当前窗口内的可行动诊断洞察，用于 Observatory 底部左卡快速指引排障方向。 */
export function buildObservatoryInsights(samples: DashboardSample[], now: number): InsightLine[] {
	const latest = samples.at(-1)
	if (!latest) {
		return [
			{ text: '● 等待首次采样数据…', tone: 'muted' },
			{ text: '按 [:] 打开命令面板或 [D] 诊断', tone: 'good', bold: true },
		]
	}
	const lines: InsightLine[] = []
	if (latest.eventLoopP99 !== null && latest.eventLoopP99 !== undefined && latest.eventLoopP99 >= 50) {
		lines.push({
			text: `▲ EL p99 ${latest.eventLoopP99.toFixed(1)}ms 偏高（同步阻塞）`,
			tone: 'warning',
			bold: true,
		})
	}
	if (typeof latest.errors === 'number' && latest.errors > 0) {
		lines.push({
			text: `▲ 已捕获 ${latest.errors} 条 JS 错误，按 [4] 查看`,
			tone: 'danger',
			bold: true,
		})
	}
	const rssPoints = samples.filter((s) => s.rss !== null && !s.memoryStale)
	if (rssPoints.length >= 2) {
		const deltaMiB = ((rssPoints.at(-1)?.rss ?? 0) - (rssPoints[0]?.rss ?? 0)) / 1024 / 1024
		if (deltaMiB >= 5) {
			lines.push({
				text: `▲ 窗口内 RSS 净增 +${deltaMiB.toFixed(1)} MiB`,
				tone: 'memory',
			})
		}
	}
	const obs = observation(samples, now)
	if (lines.length < 3) {
		lines.push({
			text: `● ${obs.title}`,
			tone: latest.cpu !== null && latest.cpu >= 80 ? 'warning' : 'accent',
		})
	}
	if (latest.source === 'inspector' && !latest.sdk) {
		lines.push({
			text: '仅 Inspector：CPU / 内存可用；错误 / 定时器需接入 SDK 并连接 Agent。',
			tone: 'muted',
		})
	} else {
		lines.push({
			text: '按 [D] 一键组合诊断 · [:] 命令面板',
			tone: 'good',
			bold: true,
		})
	}
	return lines
}
