import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

const npmjs = 'https://registry.npmjs.org'
const github = 'https://npm.pkg.github.com'

function verifyChecksum(spec, source, mirror) {
	// GitHub 有时只提供 shasum；若双方都有 SRI，优先使用更强的完整性校验。
	const field = source.integrity && mirror.integrity ? 'integrity' : 'shasum'
	if (!source[field] || source[field] !== mirror[field]) throw new Error(`Tarball checksum mismatch for ${spec}`)
}

// 用 npm 线上已发布的同一份 tarball 创建镜像；重跑时复用已有版本并补齐 dist-tag。
export function mirrorPackage({ name, version }, tag, npm) {
	if (!['latest', 'beta'].includes(tag)) throw new Error('Expected release tag latest or beta')
	const matchesChannel = tag === 'beta' ? /^\d+\.\d+\.\d+-beta\.\d+$/.test(version) : /^\d+\.\d+\.\d+$/.test(version)
	if (!matchesChannel) return

	const spec = `${name}@${version}`
	const view = (registry) => npm(registry, 'view', spec, 'version', 'dist', 'dist-tags')
	const upstream = view(npmjs)
	if (upstream['dist-tags'][tag] !== version) throw new Error(`npm ${name}@${tag} does not point to ${version}`)

	let existing
	try {
		existing = view(github)
	} catch (error) {
		if (error.code !== 'E404') throw error
	}
	if (!existing) {
		const [tarball] = npm(npmjs, 'pack', spec, '--ignore-scripts')
		verifyChecksum(spec, upstream.dist, tarball)
		npm(github, 'publish', tarball.filename, `--tag=${tag}`, '--access=public', '--ignore-scripts')
		existing = view(github)
	}
	verifyChecksum(spec, upstream.dist, existing.dist)
	if (existing['dist-tags'][tag] !== version) npm(github, 'dist-tag', 'add', spec, tag)
	console.log(`Verified ${spec} on GitHub Packages (${tag})`)
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
	const cwd = mkdtempSync(join(tmpdir(), 'mito-mirror-'))
	try {
		const npm = (registry, command, ...args) => {
			const result = spawnSync('npm', [command, ...args, `--registry=${registry}`, '--prefer-online', '--json'], {
				cwd,
				encoding: 'utf8',
			})
			if (result.error) throw result.error
			if (result.status !== 0) {
				// npm 用 JSON 返回 registry 错误码，只有确定的 E404 才代表可发布的新版本。
				let failure
				try {
					failure = JSON.parse(result.stdout).error
				} catch {
					// 网络或 CLI 错误有时没有结构化输出，仍须中断发布。
				}
				throw Object.assign(new Error(`npm ${command} (${registry}) failed: ${failure?.summary || result.stderr}`), {
					code: failure?.code,
				})
			}
			if (command === 'view' || command === 'pack') return JSON.parse(result.stdout)
		}
		for (const directory of ['node', 'node-cli']) {
			const manifest = JSON.parse(
				readFileSync(new URL(`../packages/${directory}/package.json`, import.meta.url), 'utf8')
			)
			mirrorPackage(manifest, process.argv[2], npm)
		}
	} finally {
		rmSync(cwd, { recursive: true, force: true })
	}
}
