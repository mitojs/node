import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { beforeAll, describe, expect, it } from 'vitest'

const python = spawnSync('python3', ['--version'], { encoding: 'utf8' })

// PTY 是 Unix 内核接口；Windows 的功能测试仍由通用 CLI E2E 覆盖。
describe.skipIf(process.platform === 'win32' || python.status !== 0)('real terminal redraw and demo target', () => {
	let result: {
		autoSelected: boolean
		sdk: boolean
		errors: boolean
		timers: boolean
		steadyBytes: number
		erasedLines: number
		updates: number
		exitCode: number
		targetExitCode: number
		switchedToInspector: boolean
		keyboardTasks: boolean
		chartViews: Record<string, { columns: number; rows: number; screen: string[] }>
	}
	beforeAll(() => {
		const root = path.resolve(import.meta.dirname, '../../../../..')
		const run = spawnSync(
			'python3',
			[path.join(import.meta.dirname, 'fixtures/terminal-session.py'), process.execPath, root],
			{ encoding: 'utf8', timeout: 35000 }
		)
		expect(run.status, run.stderr || run.error?.message).toBe(0)
		result = JSON.parse(run.stdout)
	}, 40000)
	it('redraws changing metrics without erasing every terminal row', () => {
		expect(result.updates).toBeGreaterThan(0)
		expect(result.erasedLines).toBe(0)
		expect(result.steadyBytes).toBeLessThan(100000)
	})
	it('automatically connects the demo SDK so empty errors and live timers are actual observations', () => {
		expect(result).toMatchObject({ autoSelected: true, sdk: true, errors: true, timers: true })
	})
	it('cleans up the UI and its own target on Ctrl+C', () => {
		expect(result).toMatchObject({ exitCode: 130, targetExitCode: 0 })
	})
	it('samples the newly selected process after leaving the preselected demo PID', () => {
		expect(result.switchedToInspector).toBe(true)
	})
	it('opens the Observatory command palette with :, selects tasks with arrows, and moves through parameter fields in the real terminal', () => {
		expect(result.keyboardTasks).toBe(true)
	})
	it.each([
		[120, 36],
		[80, 24],
	])('keeps both metric charts and their time axes visible after resizing to %sx%s', (columns, rows) => {
		const view = result.chartViews?.[`${columns}x${rows}`]
		expect(view, 'the live PTY must capture a fresh frame at the requested dimensions').toBeDefined()
		const screen = view?.screen.join('\n') ?? ''
		expect(screen).toContain('CPU 使用率 (%)')
		expect(screen).toContain('内存 RSS (MiB)')
		expect(screen.match(/60s/g)).toHaveLength(2)
		expect(screen.match(/现在/g)).toHaveLength(2)
		expect(view?.columns).toBe(columns)
		expect(view?.rows).toBe(rows)
		expect(view?.screen.length).toBeLessThanOrEqual(rows - 1)
	})
})
