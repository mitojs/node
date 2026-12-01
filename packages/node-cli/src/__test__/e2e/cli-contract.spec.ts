import { type ChildProcess, spawn, spawnSync } from 'node:child_process'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

const root = path.resolve(import.meta.dirname, '../../../../..')
const cli = path.join(root, 'packages/node-cli/dist/cli.mjs')
let target: ChildProcess
let port = 0
beforeAll(async () => {
	target = spawn(process.execPath, ['--inspect=127.0.0.1:0', '-e', 'setInterval(() => {}, 1000)'], {
		stdio: ['ignore', 'ignore', 'pipe'],
	})
	port = await new Promise<number>((resolve, reject) => {
		const timer = setTimeout(() => reject(new Error('target Inspector not ready')), 5000)
		let buffer = ''
		target.stderr?.on('data', (chunk) => {
			buffer += chunk
			const match = buffer.match(/ws:\/\/127\.0\.0\.1:(\d+)/)
			if (match) {
				clearTimeout(timer)
				resolve(Number(match[1]))
			}
		})
		target.once('error', reject)
	})
})
afterAll(async () => {
	if (target && target.exitCode === null) {
		target.kill('SIGTERM')
		await new Promise((resolve) => target.once('exit', resolve))
	}
})

function command(args: string[]) {
	return spawnSync(process.execPath, [cli, ...args], {
		encoding: 'utf8',
		timeout: 10000,
		env: { ...process.env, MITO_DEBUG: '1' },
	})
}

describe('built CLI machine contract', () => {
	it('returns structured JSON and exit2 for invalid arguments', () => {
		const result = command(['memory', '--pid', 'not-a-number', '--json'])
		expect(result.status).toBe(2)
		expect(JSON.parse(result.stdout)).toMatchObject({ success: false, errorCode: 'INVALID_ARGUMENT' })
	})
	it('returns structured argument failure for missing code', () => {
		const result = command(['run-code', '--pid', String(target.pid), '--port', String(port), '--json'])
		expect(result.status).toBe(2)
		expect(JSON.parse(result.stdout)).toMatchObject({ success: false, errorCode: 'INVALID_ARGUMENT' })
	})
	it('returns exit1 when target evaluation fails', () => {
		const result = command([
			'run-code',
			'--pid',
			String(target.pid),
			'--port',
			String(port),
			'--code',
			"throw new Error('fixture evaluation failed')",
			'--json',
		])
		expect(result.status).toBe(1)
		expect(JSON.parse(result.stdout)).toMatchObject({
			success: false,
			error: expect.stringContaining('fixture evaluation failed'),
		})
	})
	it('preserves a bare falsy expression and keeps debug output out of stdout', () => {
		const result = command(['run-code', '--pid', String(target.pid), '--port', String(port), '--code', '0', '--json'])
		expect(result.status).toBe(0)
		expect(result.stdout.trim().split('\n')).toHaveLength(1)
		expect(JSON.parse(result.stdout)).toMatchObject({ success: true, data: 0 })
	})
	it('explains the TTY requirement and exits2 for redirected interactive execution', () => {
		const result = command(['--interactive'])
		expect(result.status).toBe(2)
		expect(result.stdout).toBe('')
		expect(result.stderr).toContain('TTY')
		expect(result.stderr).toContain('--json')
	})
	it('validates an explicit interactive PID before starting process selection', () => {
		const result = command(['--interactive', '--pid', 'not-a-number'])
		expect(result.status).toBe(2)
		expect(result.stdout).toBe('')
		expect(result.stderr).toContain('--pid must be a positive integer')
	})
	it('exposes --version and lists local Node.js processes via ps --json', () => {
		const version = command(['--version'])
		expect(version.status).toBe(0)
		expect(version.stdout.trim()).toMatch(/^\d+\.\d+\.\d+/)

		const ps = command(['ps', '--json'])
		expect(ps.status).toBe(0)
		const parsed = JSON.parse(ps.stdout)
		expect(parsed.success).toBe(true)
		expect(Array.isArray(parsed.data.processes)).toBe(true)
		expect(parsed.data.processes.some((p: { pid: number }) => p.pid === target.pid)).toBe(true)
	})
	it('streams valid NDJSON samples via watch --json --count 2 and removes conflicting -d on report/heapsnapshot', () => {
		const watched = command([
			'watch',
			'--pid',
			String(target.pid),
			'--port',
			String(port),
			'--interval',
			'200',
			'--count',
			'2',
			'--json',
		])
		expect(watched.status).toBe(0)
		const lines = watched.stdout.trim().split('\n')
		expect(lines).toHaveLength(2)
		const first = JSON.parse(lines[0])
		expect(first.pid).toBe(target.pid)
		expect(typeof first.rss).toBe('number')

		// report 与 heapsnapshot 仅保留 --dir，去掉冲突的 -d 短参
		const badShortFlag = command(['report', '--pid', String(target.pid), '-d', '/tmp', '--json'])
		expect(badShortFlag.status).toBe(2)
		expect(JSON.parse(badShortFlag.stdout)).toMatchObject({ success: false, errorCode: 'INVALID_ARGUMENT' })
	})
})
