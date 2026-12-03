import { mkdir, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { dirname, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'

const defaultSharedDir = fileURLToPath(new URL('../packages/shared', import.meta.url))
const { values, positionals } = parseArgs({
	allowPositionals: true,
	options: {
		shared: { type: 'string' },
	},
})

const targetDir = resolve(positionals[0] || '.')
const sharedDir = resolve(values.shared || defaultSharedDir)
const targetDist = join(targetDir, 'dist')
const sharedDist = join(sharedDir, 'dist')
const vendorDir = join(targetDist, '_shared')

function resolveExportTargets(sharedPkg) {
	const pkgName = sharedPkg.name
	if (!pkgName) throw new Error('Shared package.json must declare a name')
	const targets = new Map()
	const exportsField =
		sharedPkg.exports && typeof sharedPkg.exports === 'object' ? sharedPkg.exports : { '.': sharedPkg.main }
	for (const [key, entry] of Object.entries(exportsField)) {
		const rawPath =
			typeof entry === 'string' ? entry : (entry?.default ?? entry?.require ?? entry?.import ?? entry?.types)
		if (typeof rawPath !== 'string') continue
		const normalized = rawPath.replace(/^\.\//, '')
		if (!normalized.startsWith('dist/')) {
			throw new Error(`Unsupported shared export path outside dist/: ${key} -> ${rawPath}`)
		}
		const withoutExt = normalized.slice('dist/'.length).replace(/(?:\.d\.ts|\.[cm]?js)$/, '')
		const specifier = key === '.' ? pkgName : `${pkgName}/${key.replace(/^\.\//, '')}`
		targets.set(specifier, withoutExt)
	}
	return { pkgName, targets }
}

async function copySharedDist(fromDir, toDir) {
	const entries = await readdir(fromDir, { withFileTypes: true })
	await mkdir(toDir, { recursive: true })
	let copied = 0
	for (const entry of entries) {
		const src = join(fromDir, entry.name)
		const dst = join(toDir, entry.name)
		if (entry.isDirectory()) {
			copied += await copySharedDist(src, dst)
			continue
		}
		if (!entry.isFile()) continue
		if (entry.name.endsWith('.map') || entry.name.endsWith('.tsbuildinfo')) continue
		if (!entry.name.endsWith('.js') && !entry.name.endsWith('.d.ts')) continue
		// 移除指向 packages/shared/src 的失效 sourceMappingURL，避免发布产物携带悬空 map 引用。
		const content = (await readFile(src, 'utf8')).replace(/\r?\n\/\/# sourceMappingURL=[^\r\n]*\s*$/, '\n')
		await writeFile(dst, content, 'utf8')
		copied += 1
	}
	return copied
}

async function listEmitFiles(dir, skipDir) {
	const entries = await readdir(dir, { withFileTypes: true })
	const files = []
	for (const entry of entries) {
		const fullPath = join(dir, entry.name)
		if (fullPath === skipDir) continue
		if (entry.isDirectory()) {
			files.push(...(await listEmitFiles(fullPath, skipDir)))
		} else if (
			entry.isFile() &&
			(entry.name.endsWith('.js') ||
				entry.name.endsWith('.cjs') ||
				entry.name.endsWith('.mjs') ||
				entry.name.endsWith('.d.ts'))
		) {
			files.push(fullPath)
		}
	}
	return files
}

function toPosixRelative(fromFile, targetWithoutExt) {
	// 统一转换为 POSIX 分隔符，保证 Windows 构建产物中的模块路径在跨平台运行时可解析。
	const rel = relative(dirname(fromFile), targetWithoutExt).split(sep).join('/')
	return rel.startsWith('.') ? rel : `./${rel}`
}

// 将私有的 @mitojs/node-shared 编译产物内联到目标包 dist/_shared 并重写所有 JS/d.ts 模块引用，
// 保留 tsc 逐文件输出目录结构以兼容冷启动测试与 benchmark 脚本，同时让发布包零外部依赖私有包。
try {
	const sharedPkg = JSON.parse(await readFile(join(sharedDir, 'package.json'), 'utf8'))
	const { pkgName, targets } = resolveExportTargets(sharedPkg)
	const sharedStats = await stat(sharedDist).catch(() => null)
	if (!sharedStats?.isDirectory()) {
		throw new Error(`Shared package dist directory has not been built yet: ${sharedDist}`)
	}

	await rm(vendorDir, { recursive: true, force: true })
	const copied = await copySharedDist(sharedDist, vendorDir)
	if (copied === 0) {
		throw new Error(`No compiled .js or .d.ts files found in shared dist: ${sharedDist}`)
	}

	const escaped = pkgName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
	const specifierPattern = new RegExp(
		`(\\b(?:require|import)\\s*\\(\\s*|\\b(?:from|import)\\s+)(['"])(${escaped}(?:\\/[^'"]+)?)\\2`,
		'g'
	)
	const remainingPattern = new RegExp(`(['"])${escaped}(?:\\/|\\1)`)

	const emitFiles = await listEmitFiles(targetDist, vendorDir)
	for (const file of emitFiles) {
		const original = await readFile(file, 'utf8')
		const rewritten = original.replace(specifierPattern, (_match, prefix, quote, specifier) => {
			const subTarget = targets.get(specifier)
			if (!subTarget) {
				throw new Error(`Unknown ${pkgName} export "${specifier}" referenced in ${relative(targetDir, file)}`)
			}
			const relPath = toPosixRelative(file, join(vendorDir, subTarget))
			return `${prefix}${quote}${relPath}${quote}`
		})
		if (remainingPattern.test(rewritten)) {
			throw new Error(`Unrewritten ${pkgName} specifier remained in ${relative(targetDir, file)}`)
		}
		if (rewritten !== original) {
			await writeFile(file, rewritten, 'utf8')
		}
	}
} catch (error) {
	process.stderr.write(`${error.message}\n`)
	process.exitCode = 1
}
