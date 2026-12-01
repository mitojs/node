#!/usr/bin/env node
import { createRequire } from 'node:module'
import { Command, CommanderError } from 'commander'
import { registry } from './core/registry.js'
import { registerBuiltinPlugins } from './plugins/index.js'
import { executeDiagnostic } from './services/diagnostic-runner.js'
import { createOutputFormatter, type OutputFormat } from './services/output-formatter.js'
import type { ChartStyle } from './tui/trend.js'

const pkgVersion: string = (() => {
	try {
		return createRequire(import.meta.url)('../package.json').version || '0.0.1'
	} catch {
		return '0.0.1'
	}
})()

const program = new Command()
const formatFlagIndex = process.argv.indexOf('--format')
const requestedFormat = formatFlagIndex >= 0 ? process.argv[formatFlagIndex + 1] : undefined
const jsonRequested = process.argv.includes('--json') || requestedFormat === 'json'
registerBuiltinPlugins()

function createStderrSpinner(command: string, enabled: boolean) {
	if (!enabled) return { update: (_msg: string) => {}, stop: () => {} }
	const frames = ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏']
	let idx = 0
	let message = `正在执行 ${command}`
	const startedAt = Date.now()
	const timer = setInterval(() => {
		const elapsed = ((Date.now() - startedAt) / 1000).toFixed(1)
		process.stderr.write(`\r\u001b[2K${frames[idx++ % frames.length]} ${message}… (${elapsed}s)`)
	}, 120)
	timer.unref()
	return {
		update(next: string) {
			message = next
		},
		stop() {
			clearInterval(timer)
			process.stderr.write('\r\u001b[2K')
		},
	}
}

program
	.name('mito-node')
	.version(pkgVersion)
	.description('Node.js diagnostics for people and AI agents')
	.option('-p, --pid <pid>', 'target Node.js process ID')
	.option('--port <port>', 'target configured Inspector port', '9229')
	.option('--agent-port <port>', 'local Agent port', process.env.MITO_AGENT_TCP_PORT || '16666')
	.option('--timeout <ms>', 'total diagnostic timeout in milliseconds', '30000')
	.option('--dir <dir>', 'directory for generated diagnostic artifacts')
	.option('--history-dir <dir>', 'directory for diagnostic history')
	.option('--no-history', 'do not persist this diagnostic result')
	.option('--format <format>', 'output format: text, table or json', 'text')
	.option('--chart-style <style>', 'TUI chart style: braille, box or ascii', 'braille')
	.option('--json', 'emit one JSON result for automation', false)
	.option('-i, --interactive', 'open the diagnostic workbench', false)
	.exitOverride()
	.configureOutput({
		writeErr: (text) => {
			if (!jsonRequested) process.stderr.write(text)
		},
	})
	.action(async () => {
		const options = program.opts()
		const isJson = Boolean(options.json) || options.format === 'json'
		if (!options.interactive) {
			if (isJson) throw new CommanderError(2, 'commander.missingArgument', 'A diagnostic command is required.')
			program.help()
			return
		}
		if (isJson)
			throw new CommanderError(2, 'commander.conflictingOption', '--interactive and --json cannot be combined.')
		if (!['braille', 'box', 'ascii'].includes(options.chartStyle)) {
			throw new CommanderError(2, 'commander.invalidArgument', '--chart-style must be braille, box or ascii.')
		}
		// Ink is loaded only for human interaction; machine commands avoid its startup cost and console renderer.
		// @ts-expect-error The interactive entry is a sibling generated bundle.
		const { startInteractive } = await import('./interactive-cli.mjs')
		await startInteractive({
			pid: options.pid === undefined ? undefined : Number(options.pid),
			port: Number(options.port),
			agentPort: Number(options.agentPort),
			historyDir: options.historyDir,
			dir: options.dir,
			chartStyle: options.chartStyle as ChartStyle,
		})
	})

for (const plugin of registry.getAll()) {
	const command = program.command(plugin.name).description(plugin.description)
	for (const alias of plugin.aliases ?? []) command.alias(alias)
	for (const option of plugin.options ?? []) command.option(option.flags, option.description, option.defaultValue)
	command.action(async (localOptions) => {
		const globalOptions = program.opts()
		const format = String(globalOptions.format ?? 'text')
		if (!['text', 'table', 'json'].includes(format)) {
			throw new CommanderError(2, 'commander.invalidArgument', '--format must be text, table or json.')
		}
		const isJson = Boolean(globalOptions.json) || format === 'json'
		const controller = new AbortController()
		const cancel = () => controller.abort()
		process.once('SIGINT', cancel)
		process.once('SIGTERM', cancel)
		const spinner = createStderrSpinner(
			plugin.name,
			!isJson && Boolean(process.stderr.isTTY) && plugin.name !== 'watch' && plugin.name !== 'ps'
		)
		try {
			const result = await executeDiagnostic(
				plugin.name,
				{ ...globalOptions, ...localOptions },
				{
					pid: Number(globalOptions.pid),
					port: Number(globalOptions.port),
					agentPort: Number(globalOptions.agentPort),
					timeout: Number(globalOptions.timeout),
					json: isJson,
					historyDir: globalOptions.historyDir,
					recordHistory: globalOptions.history,
					signal: controller.signal,
					onEvent: (event) => {
						if (event.message) spinner.update(event.message)
					},
				}
			)
			spinner.stop()
			// watch 成功时已流式输出到 stdout，避免末尾再重复打印一条汇总块。
			if (!(result.success && result.data?.streamed === true)) {
				createOutputFormatter(isJson ? 'json' : (format as OutputFormat))(result)
			}
			process.exitCode = result.success
				? 0
				: result.errorCode === 'INVALID_ARGUMENT'
					? 2
					: result.errorCode === 'CANCELLED'
						? 130
						: 1
		} finally {
			spinner.stop()
			process.off('SIGINT', cancel)
			process.off('SIGTERM', cancel)
		}
	})
}

try {
	await program.parseAsync(process.argv)
} catch (error) {
	const value = error as CommanderError
	if (value.code === 'commander.helpDisplayed' || value.code === 'commander.version') process.exitCode = 0
	else {
		createOutputFormatter(jsonRequested)({
			success: false,
			command: program.args[0] || 'mito-node',
			error: value.message,
			errorCode: 'INVALID_ARGUMENT',
		})
		process.exitCode = 2
	}
}
