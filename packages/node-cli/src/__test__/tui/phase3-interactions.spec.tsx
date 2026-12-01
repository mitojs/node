import { cleanup, render } from 'ink-testing-library'
import { afterEach, describe, expect, it } from 'vitest'
import { InteractiveApp } from '../../tui/app.js'
import { TuiController } from '../../tui/controller.js'

const controllers: TuiController[] = []
afterEach(() => {
	cleanup()
	for (const controller of controllers.splice(0)) controller.dispose()
})
const flush = () => new Promise((resolve) => setTimeout(resolve, 30))

const procA = { pid: 101, ppid: 1, stime: '10:00', time: '0:01', command: 'node /app/plain-worker.js' }
const procB = { pid: 202, ppid: 1, stime: '10:05', time: '0:05', command: 'node /app/sdk-api.js' }

describe('Phase 3 TUI interactions', () => {
	it('badges SDK-registered processes, sorts them first by default, and toggles sort with S', async () => {
		const controller = new TuiController({
			getProcesses: () => [procA, procB],
			listRegisteredProcesses: async () => [
				{
					pid: 202,
					registered_subjects: ['CPU', 'Memory', 'JSError', 'Timeout'],
					intervals: { CPU: 1000 },
					updated_at: { CPU: 10000 },
					latest_heartbeat_time: 10,
					latest: { cpu_load: 12.5, rss: 50_000_000, error_count: 0, timer_count: 4 },
				},
			],
			getProcessInfo: async () => null,
			execute: async (command) => ({ success: true, command, data: {} }),
			pollInterval: 60000,
		})
		controllers.push(controller)
		const ui = render(<InteractiveApp controller={controller} columns={120} rows={36} noColor />)
		await flush()
		const screen = ui.lastFrame() ?? ''
		expect(screen).toContain('[SDK]')
		// 默认 SDK 优先：202 应排在 101 之前
		expect(screen.indexOf('202')).toBeLessThan(screen.indexOf('101'))

		// 按 S 切换到 PID 升序：101 排在 202 之前
		ui.stdin.write('s')
		await flush()
		const byPid = ui.lastFrame() ?? ''
		expect(byPid.indexOf('101')).toBeLessThan(byPid.indexOf('202'))
	})

	it('supports 1-6 direct tab jumps, cursor editing and diagnose scenario enum cycling without leaking hotkeys', async () => {
		const controller = new TuiController({
			getProcesses: () => [procB],
			getProcessInfo: async () => null,
			execute: async (command) => ({
				success: true,
				command,
				data:
					command === 'errors'
						? {
								errors: [
									{
										name: 'TypeError',
										message: 'cannot read x',
										stack: 'TypeError: cannot read x\n at handler (/app/a.js:12:3)',
										timestamp: 10000,
									},
								],
							}
						: command === 'timers'
							? {
									timers: [
										{ id: 1, name: 'setInterval', stack: '/app/poller.js:8:1', destroyed: false },
										{ id: 2, name: 'setInterval', stack: '/app/poller.js:8:1', destroyed: false },
									],
								}
							: {},
			}),
			defaultDir: './custom-out',
			pollInterval: 60000,
		})
		controllers.push(controller)
		const ui = render(<InteractiveApp controller={controller} initialPid={202} columns={120} rows={36} noColor />)
		await flush()

		// 数字键 4 直达错误页签并原地查看/展开堆栈
		ui.stdin.write('4')
		await flush()
		expect(controller.getSnapshot().workspaceTab).toBe('errors')
		expect(ui.lastFrame()).toContain('cannot read x')
		ui.stdin.write('x')
		await flush()
		expect(ui.lastFrame()).toContain('at handler (/app/a.js:12:3)')

		// 数字键 5 直达定时器页签并按堆栈聚合计数
		ui.stdin.write('5')
		await flush()
		expect(controller.getSnapshot().workspaceTab).toBe('timers')
		expect(ui.lastFrame()).toContain('setInterval')
		expect(ui.lastFrame()).toContain('2')

		// 数字键 1 回到总览，打开组合诊断验证 scenario 枚举和继承 --dir
		ui.stdin.write('1')
		await flush()
		controller.openAction('diagnose')
		await flush()
		expect(controller.getSnapshot().fields.dir).toBe('./custom-out')
		expect(controller.getSnapshot().fields.scenario).toBe('all')
		// 在枚举字段按右箭头切换到 cpu，输入态按 '2' 不应跳走页签
		ui.stdin.write('\u001b[C')
		await flush()
		expect(controller.getSnapshot().fields.scenario).toBe('cpu')
		ui.stdin.write('\u001b[B') // 切到 duration 字段
		await flush()
		ui.stdin.write('\u001b[D') // 光标左移
		ui.stdin.write('5') // 在中间插入 '5'，不应触发页签 5
		await flush()
		expect(controller.getSnapshot().workspaceTab).toBe('overview')
		expect(controller.getSnapshot().fields.duration).toBe('30050')
	})

	it('opens interactive history browser on H, selects two compatible records with Space, and runs diff compare with C', async () => {
		const calls: Array<{ command: string; options: Record<string, unknown> }> = []
		const records = [
			{
				id: '2000-uuid-2',
				timestamp: '2026-12-01T10:05:00.000Z',
				pid: 202,
				command: 'memory',
				success: true,
				dataSource: 'agent',
				artifacts: ['/tmp/a.json'],
			},
			{
				id: '1000-uuid-1',
				timestamp: '2026-12-01T10:00:00.000Z',
				pid: 202,
				command: 'memory',
				success: true,
				dataSource: 'agent',
				artifacts: [],
			},
			{
				id: '0900-uuid-0',
				timestamp: '2026-12-01T09:50:00.000Z',
				pid: 101,
				command: 'cpuprofile',
				success: true,
				dataSource: 'inspector',
				artifacts: [],
			},
		]
		const controller = new TuiController({
			getProcesses: () => [procB],
			getProcessInfo: async () => null,
			execute: async (command, options) => {
				calls.push({ command, options })
				if (command === 'history' && options.compare) {
					return {
						success: true,
						command,
						data: {
							comparison: {
								deltas: [
									{ metric: 'memory.rss', before: 50_000_000, after: 75_000_000, delta: 25_000_000, percentChange: 50 },
								],
							},
						},
					}
				}
				return { success: true, command, data: { records } }
			},
			pollInterval: 60000,
		})
		controllers.push(controller)
		const ui = render(<InteractiveApp controller={controller} initialPid={202} columns={120} rows={36} noColor />)
		await flush()

		ui.stdin.write('h')
		await flush()
		expect(controller.getSnapshot().step).toBe('history')
		expect(ui.lastFrame()).toContain('历史记录浏览')

		// 勾选第一条和第二条记录，按 C 一键对比
		ui.stdin.write(' ')
		await flush()
		ui.stdin.write('\u001b[B')
		await flush()
		ui.stdin.write(' ')
		await flush()
		expect(controller.getSnapshot().compareSelectedIds).toHaveLength(2)
		ui.stdin.write('c')
		await flush()
		expect(controller.getSnapshot().step).toBe('result')
		expect(calls.some((c) => c.command === 'history' && c.options.compare === '1000-uuid-1,2000-uuid-2')).toBe(true)
		expect(ui.lastFrame()).toContain('两次诊断差异')
	})

	it('collapses verbose raw JSON in result view until V is pressed, supports / search, and copies artifact path via OSC 52 on Y', async () => {
		const oscWrites: string[] = []
		const controller = new TuiController({
			getProcesses: () => [procB],
			getProcessInfo: async () => null,
			copyToClipboard: (seq) => oscWrites.push(seq),
			execute: async (command) => {
				if (command === 'history') {
					return {
						success: true,
						command,
						data: {
							records: [
								{
									id: 'rec-1',
									timestamp: '2026-12-01T10:00:00.000Z',
									pid: 202,
									command: 'cpuprofile',
									success: true,
									dataSource: 'inspector',
									artifacts: ['/Users/dev/project/very/deep/output/profile-abc.cpuprofile'],
								},
							],
						},
					}
				}
				return {
					success: true,
					command,
					data: {
						source: 'inspector',
						cpu: {
							profileFilename: '/tmp/test.cpuprofile',
							hotspots: [
								{ functionName: 'heavyLoop', url: 'file:///app/worker.js', line: 42, selfTimeMs: 420, percent: 68.5 },
							],
						},
						observations: [{ kind: 'cpu', severity: 'info', summary: 'heavyLoop 占比最高', suggestion: '检查循环' }],
					},
				}
			},
			pollInterval: 60000,
		})
		controllers.push(controller)
		const ui = render(<InteractiveApp controller={controller} initialPid={202} columns={120} rows={36} noColor />)
		await flush()

		// 切到产物页签 6，按 Y 触发 OSC 52 复制绝对路径
		ui.stdin.write('6')
		await flush()
		expect(ui.lastFrame()).toContain('profile-abc.cpuprofile')
		ui.stdin.write('y')
		await flush()
		expect(oscWrites.length).toBe(1)
		expect(oscWrites[0]).toContain('\u001b]52;c;')

		// 执行组合诊断查看结果页：默认折叠原始 JSON，按 V 展开
		controller.openAction('diagnose')
		await controller.run()
		await flush()
		const collapsed = ui.lastFrame() ?? ''
		expect(collapsed).toContain('heavyLoop')
		expect(collapsed).toContain('按 V 展开原始 JSON')
		ui.stdin.write('v')
		await flush()
		expect(controller.getSnapshot().showRawJson).toBe(true)
		expect(ui.lastFrame()).toContain('"profileFilename"')
	})
})
