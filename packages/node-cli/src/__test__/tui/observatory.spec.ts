import stringWidth from 'string-width'
import { describe, expect, it } from 'vitest'
import type { DashboardSample } from '../../tui/model.js'
import { buildObservatoryInsights, filterPaletteActions, formatFrameTop, meterBar } from '../../tui/observatory.js'

const sample = (patch: Partial<DashboardSample> = {}): DashboardSample => ({
	at: 60000,
	cpu: 35,
	cpuUser: 28,
	rss: 80 * 1024 * 1024,
	heapUsed: 20 * 1024 * 1024,
	heapTotal: 32 * 1024 * 1024,
	errors: 0,
	timers: 12,
	source: 'agent',
	sdk: true,
	agent: true,
	ageMs: 0,
	stale: false,
	...patch,
})

describe('Observatory TUI primitives', () => {
	it('renders bounded visual meter bars for percentages', () => {
		expect(meterBar(0, 10)).toBe('░░░░░░░░░░')
		expect(meterBar(50, 10)).toBe('█████░░░░░')
		expect(meterBar(120, 10)).toBe('██████████')
		expect(meterBar(null, 8)).toBe('░░░░░░░░')
	})

	it('builds exact-width rounded inline-title frame borders with CJK and right labels', () => {
		const header = formatFrameTop(58, 'CPU 使用率 (%)', '现67.8% P95 81% 峰86%')
		expect(header.startsWith('╭─')).toBe(true)
		expect(header.endsWith('─╮')).toBe(true)
		expect(stringWidth(header)).toBe(58)

		const narrow = formatFrameTop(24, 'CPU 使用率 (%) · Total / User', '现67.8%')
		expect(stringWidth(narrow)).toBe(24)
	})

	it('fuzzy-filters command palette actions by id, label, purpose, and shortcut key', () => {
		expect(filterPaletteActions('').length).toBeGreaterThanOrEqual(10)
		const cpuHits = filterPaletteActions('cpu')
		expect(cpuHits.some((item) => item.action.id === 'cpuprofile')).toBe(true)
		expect(cpuHits.some((item) => item.action.id === 'diagnose')).toBe(true)

		const zhHits = filterPaletteActions('快照')
		expect(zhHits.map((item) => item.action.id)).toContain('heapsnapshot')

		const keyHits = filterPaletteActions('d')
		expect(keyHits[0]?.action.id).toBe('diagnose')
	})

	it('synthesizes actionable insights from live EL p99, RSS trend, and errors', () => {
		const highLoad = [
			sample({ at: 10000, rss: 65 * 1024 * 1024, cpu: 45, eventLoopP99: 15 }),
			sample({ at: 60000, rss: 86 * 1024 * 1024, cpu: 85, eventLoopP99: 81.3, errors: 2 }),
		]
		const insights = buildObservatoryInsights(highLoad, 60000)
		expect(insights.some((line) => line.text.includes('EL p99') && line.tone === 'warning')).toBe(true)
		expect(insights.some((line) => line.text.includes('RSS'))).toBe(true)
		expect(insights.some((line) => line.text.includes('错误') && line.tone === 'danger')).toBe(true)
	})
})
