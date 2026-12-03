import { createRequire } from 'node:module'

let cachedCliVersion: string | undefined

/** 读取当前 @mitojs/node-cli 包版本，兼容 Vite 打包后的 dist/ 与源码 Vitest 运行路径。 */
export function getCliVersion(): string {
	if (cachedCliVersion) return cachedCliVersion
	const require = createRequire(import.meta.url)
	for (const candidate of ['../package.json', '../../package.json']) {
		try {
			const pkg = require(candidate) as { name?: unknown; version?: unknown }
			if (pkg?.name === '@mitojs/node-cli' && typeof pkg.version === 'string' && pkg.version.trim()) {
				cachedCliVersion = pkg.version.trim()
				return cachedCliVersion
			}
		} catch {}
	}
	cachedCliVersion = '0.0.1'
	return cachedCliVersion
}

export function formatVersionTag(version?: string): string | undefined {
	const normalized = typeof version === 'string' ? version.trim() : ''
	if (!normalized) return undefined
	return normalized.startsWith('v') ? normalized : `v${normalized}`
}
