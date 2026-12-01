import type { OutputData } from '../core/types.js'
import { groupTimers, shortenPath } from '../tui/model.js'

export type OutputFormat = 'json' | 'text' | 'table'

function shouldUseColor(): boolean {
	return Boolean(process.stdout.isTTY) && process.env.NO_COLOR === undefined && process.env.TERM !== 'dumb'
}

function paint(text: string, code: string, enabled: boolean): string {
	return enabled ? `\u001b[${code}m${text}\u001b[0m` : text
}

function formatMiB(bytes: unknown): string {
	return typeof bytes === 'number' && Number.isFinite(bytes) ? `${(bytes / 1024 / 1024).toFixed(1)} MiB` : '—'
}

function formatHuman(data: OutputData): string | null {
	const value = data.data
	if (value === undefined) return null
	if (typeof value === 'string') return value
	if (typeof value !== 'object' || value === null) return String(value)
	const color = shouldUseColor()
	const heading = (title: string) => paint(title, '1;36', color)
	const muted = (text: string) => paint(text, '90', color)
	const warn = (text: string) => paint(text, '33', color)
	const good = (text: string) => paint(text, '32', color)

	if (data.command === 'ps' && Array.isArray(value.processes)) {
		const lines: string[] = [
			heading(
				`Node.js 进程列表（共 ${value.processes.length} 个 · Agent ${value.agentAvailable ? '已连接' : '未连接'}）`
			),
			muted('PID      SDK    CPU      RSS        启动时间                 命令'),
		]
		for (const proc of value.processes) {
			const pid = String(proc.pid).padEnd(8)
			const sdk = proc.sdkRegistered ? good('SDK   ') : muted('-     ')
			const cpu = typeof proc.cpuPercent === 'number' ? `${proc.cpuPercent.toFixed(1)}%`.padEnd(8) : '—'.padEnd(8)
			const rss = formatMiB(proc.rss).padEnd(10)
			const stime = String(proc.stime ?? '')
				.slice(0, 24)
				.padEnd(24)
			lines.push(`${pid} ${sdk} ${cpu} ${rss} ${stime} ${proc.command}`)
		}
		return lines.join('\n')
	}

	if (data.command === 'monitor-cpu' && typeof value.cpuPercent === 'number') {
		const lines = [
			heading('CPU 使用率快照'),
			`CPU: ${value.cpuPercent.toFixed(1)}%${value.source ? `  (${value.source})` : ''}`,
		]
		return lines.join('\n')
	}

	if (data.command === 'memory' || data.command === 'monitor-memory') {
		const mem = value.memory ?? value
		if (typeof mem.rss === 'number' || typeof mem.heapUsed === 'number' || typeof mem.heapTotal === 'number') {
			const lines = [
				heading(`内存详情${value.source ? ` (${value.source})` : ''}`),
				`RSS:        ${formatMiB(mem.rss)}`,
				`Heap Used:  ${formatMiB(mem.heapUsed)}`,
				`Heap Total: ${formatMiB(mem.heapTotal)}`,
			]
			if (typeof mem.external === 'number') lines.push(`External:   ${formatMiB(mem.external)}`)
			if (Array.isArray(value.heapSpaces) && value.heapSpaces.length) {
				lines.push('', muted('V8 堆空间 (Top 4):'))
				for (const space of [...value.heapSpaces]
					.filter((s) => s.space_used_size > 0)
					.sort((a, b) => b.space_used_size - a.space_used_size)
					.slice(0, 4)) {
					lines.push(
						`  ${String(space.space_name).padEnd(20)} ${formatMiB(space.space_used_size)} / ${formatMiB(space.space_size)}`
					)
				}
			}
			return lines.join('\n')
		}
	}

	if (data.command === 'diagnose' && Array.isArray(value.observations)) {
		const lines: string[] = [heading(`组合诊断报告 (${value.source || 'unknown'})`)]
		for (const obs of value.observations) {
			const tag = obs.severity === 'warning' ? warn(`[${obs.kind}]`) : good(`[${obs.kind}]`)
			lines.push(`${tag} ${obs.summary}`)
			lines.push(`  建议: ${obs.suggestion}`)
		}
		for (const unavail of value.unavailable ?? []) {
			lines.push(warn(`未取得 ${unavail.kind}: ${unavail.error}`))
		}
		if (value.cpu?.hotspots?.length) {
			lines.push('', heading('CPU 热点（Top 10）'), muted('占比     自身耗时  函数                    位置'))
			for (const item of value.cpu.hotspots) {
				const pct = `${Number(item.percent).toFixed(1)}%`.padStart(6)
				const ms = `${Number(item.selfTimeMs ?? 0).toFixed(0)}ms`.padStart(7)
				const fn = String(item.functionName || '(anonymous)')
					.slice(0, 22)
					.padEnd(22)
				const url = item.url
					? `${shortenPath(String(item.url).replace(/^file:\/\//, ''), 42)}:${item.line ?? '?'}`
					: ':?'
				lines.push(`${pct}   ${ms}   ${fn}  ${url}`)
			}
		}
		if (value.memory?.heapUsed?.delta !== undefined) {
			lines.push(
				`Heap 变化: ${formatMiB(value.memory.heapUsed.delta)}  |  RSS 变化: ${formatMiB(value.memory.rss.delta)}`
			)
		}
		if (value.timers?.active?.delta !== undefined) {
			lines.push(
				`活跃定时器: ${value.timers.active.start} → ${value.timers.active.end} (变化 ${value.timers.active.delta})`
			)
		}
		for (const artifact of value.artifacts ?? []) {
			lines.push(`产物文件: ${artifact}`)
		}
		if (value.cpu?.profileFilename) {
			lines.push(muted('查看方式: Chrome DevTools → Performance → Load profile'))
		}
		return lines.join('\n')
	}

	if (data.command === 'errors' && Array.isArray(value.errors)) {
		const lines = [heading(`最近错误（共 ${value.errors.length} 条）`)]
		for (const err of value.errors.slice(-20).reverse()) {
			lines.push(`${warn(err.name ?? 'Error')}: ${err.message ?? ''}`)
		}
		return lines.join('\n')
	}

	if (data.command === 'timers' && Array.isArray(value.timers)) {
		const groups = groupTimers(value.timers)
		const lines = [heading(`活跃定时器（共 ${value.timers.length} 个 · ${groups.length} 组堆栈）`)]
		lines.push(muted('类型         数量   占比   创建位置'))
		for (const group of groups.slice(0, 15)) {
			lines.push(
				`${group.name.padEnd(11)} ${String(group.count).padStart(4)}  ${group.share.toFixed(0).padStart(3)}%   ${group.stack.split('\n')[0] ?? ''}`
			)
		}
		return lines.join('\n')
	}

	if (typeof value.filename === 'string') {
		const lines = [heading(`产物已保存 (${data.command})`), `路径: ${value.filename}`]
		if (value.filename.endsWith('.cpuprofile'))
			lines.push(muted('查看方式: Chrome DevTools → Performance → Load profile'))
		else if (value.filename.endsWith('.heapsnapshot')) lines.push(muted('查看方式: Chrome DevTools → Memory → Load'))
		else if (value.filename.endsWith('.json')) lines.push(muted('查看方式: 用编辑器打开 JSON 报告'))
		return lines.join('\n')
	}

	if (data.command === 'history') {
		if (Array.isArray(value.records)) {
			const lines = [
				heading(`诊断历史（共 ${value.records.length} 条）`),
				muted('时间                 PID     命令          状态  ID'),
			]
			for (const rec of value.records.slice(0, 30)) {
				const ts = String(rec.timestamp ?? '')
					.replace('T', ' ')
					.slice(0, 19)
				lines.push(
					`${ts}  ${String(rec.pid ?? '-').padEnd(7)} ${String(rec.command).padEnd(13)} ${rec.success ? '完成' : '失败'}  ${rec.id}`
				)
			}
			return lines.join('\n')
		}
		if (value.comparison) {
			const lines = [heading('两次诊断差异对比')]
			for (const delta of value.comparison.deltas ?? []) {
				const pct =
					typeof delta.percentChange === 'number'
						? ` (${delta.percentChange >= 0 ? '+' : ''}${delta.percentChange.toFixed(1)}%)`
						: ''
				lines.push(
					`${delta.metric}: ${delta.before} → ${delta.after} (Δ ${delta.delta >= 0 ? '+' : ''}${delta.delta}${pct})`
				)
			}
			return lines.join('\n')
		}
	}

	return JSON.stringify(value, null, 4)
}

export function createOutputFormatter(jsonOrFormat: boolean | OutputFormat): (data: OutputData) => void {
	const isJson = jsonOrFormat === true || jsonOrFormat === 'json'
	return (data: OutputData) => {
		if (isJson) {
			process.stdout.write(`${JSON.stringify(data)}\n`)
		} else if (data.success && data.data !== undefined) {
			const formatted = formatHuman(data)
			if (formatted !== null) console.log(formatted)
		} else if (!data.success && data.error) {
			console.error(`Error: ${data.error}`)
			if (data.suggestion) {
				console.error(`Suggestion: ${data.suggestion}`)
			}
		}
	}
}
