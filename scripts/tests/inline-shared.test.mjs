import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, test } from 'node:test'
import { fileURLToPath } from 'node:url'

const script = fileURLToPath(new URL('../inline-shared.mjs', import.meta.url))
const directories = []

afterEach(async () => {
	await Promise.all(directories.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

async function createFixture({ withSharedDist = true } = {}) {
	const root = await mkdtemp(join(tmpdir(), 'mito-inline-shared-'))
	directories.push(root)
	const sharedDir = join(root, 'shared')
	const targetDir = join(root, 'target')
	await mkdir(sharedDir, { recursive: true })
	await mkdir(join(targetDir, 'dist', 'collector'), { recursive: true })
	await mkdir(join(targetDir, 'dist', 'shared'), { recursive: true })

	await writeFile(
		join(sharedDir, 'package.json'),
		JSON.stringify({
			name: '@mitojs/node-shared',
			version: '0.0.1',
			private: true,
			exports: {
				'.': { types: './dist/index.d.ts', default: './dist/index.js' },
				'./constants': { types: './dist/constants/index.d.ts', default: './dist/constants/index.js' },
				'./recipes': { types: './dist/recipes/index.d.ts', default: './dist/recipes/index.js' },
				'./types': { types: './dist/types/index.d.ts', default: './dist/types/index.js' },
			},
		})
	)

	if (withSharedDist) {
		await mkdir(join(sharedDir, 'dist', 'constants'), { recursive: true })
		await mkdir(join(sharedDir, 'dist', 'recipes'), { recursive: true })
		await mkdir(join(sharedDir, 'dist', 'types'), { recursive: true })
		await writeFile(
			join(sharedDir, 'dist', 'index.js'),
			"'use strict';\nObject.assign(exports, require('./constants'), require('./recipes'));\n//# sourceMappingURL=index.js.map\n"
		)
		await writeFile(
			join(sharedDir, 'dist', 'index.d.ts'),
			"export * from './constants';\nexport * from './recipes';\nexport * from './types';\n//# sourceMappingURL=index.d.ts.map\n"
		)
		await writeFile(join(sharedDir, 'dist', 'index.d.ts.map'), '{"version":3}')
		await writeFile(
			join(sharedDir, 'dist', 'constants', 'index.js'),
			"'use strict';\nexports.DEFAULT_TCP_PORT = 16666;\n"
		)
		await writeFile(
			join(sharedDir, 'dist', 'constants', 'index.d.ts'),
			'export declare const DEFAULT_TCP_PORT = 16666;\n//# sourceMappingURL=index.d.ts.map\n'
		)
		await writeFile(
			join(sharedDir, 'dist', 'recipes', 'index.js'),
			"'use strict';\nexports.calculateCpuPercent = (u, s, t) => ({ load: ((u + s) / t) * 100 });\n"
		)
		await writeFile(
			join(sharedDir, 'dist', 'recipes', 'index.d.ts'),
			'export declare function calculateCpuPercent(u: number, s: number, t: number): { load: number };\n'
		)
		await writeFile(join(sharedDir, 'dist', 'types', 'index.js'), "'use strict';\n")
		await writeFile(join(sharedDir, 'dist', 'types', 'index.d.ts'), 'export interface CPUData { load: number; }\n')
	}

	await writeFile(
		join(targetDir, 'dist', 'index.js'),
		"'use strict';\nexports.rootShared = require('@mitojs/node-shared');\nexports.cpu = require('./collector/cpu');\nexports.constants = require('./shared/constants');\n"
	)
	await writeFile(
		join(targetDir, 'dist', 'collector', 'cpu.js'),
		'\'use strict\';\nconst recipes_1 = require("@mitojs/node-shared/recipes");\nexports.run = () => recipes_1.calculateCpuPercent(50, 50, 100);\n'
	)
	await writeFile(
		join(targetDir, 'dist', 'collector', 'cpu.d.ts'),
		"import type { CPUData } from '@mitojs/node-shared/types';\nexport type { CPUData } from '@mitojs/node-shared/types';\nexport declare function run(): CPUData;\n"
	)
	await writeFile(
		join(targetDir, 'dist', 'shared', 'constants.js'),
		'\'use strict\';\nconst constants_1 = require("@mitojs/node-shared/constants");\nexports.DEFAULT_TCP_PORT = constants_1.DEFAULT_TCP_PORT;\n'
	)
	await writeFile(
		join(targetDir, 'dist', 'shared', 'constants.d.ts'),
		"export { DEFAULT_TCP_PORT } from '@mitojs/node-shared/constants';\n"
	)

	return { root, sharedDir, targetDir }
}

function runInline(targetDir, sharedDir) {
	return spawnSync(process.execPath, [script, targetDir, '--shared', sharedDir], { encoding: 'utf8' })
}

test('inlines shared dist into target dist/_shared, rewrites JS & d.ts imports, and executes standalone', async () => {
	const { sharedDir, targetDir } = await createFixture()
	const result = runInline(targetDir, sharedDir)
	assert.equal(result.status, 0, result.stderr + result.stdout)

	// Map files from shared must not be copied, and dangling sourceMappingURL comments must be stripped.
	assert.equal(existsSync(join(targetDir, 'dist', '_shared', 'index.d.ts.map')), false)
	const copiedDts = await readFile(join(targetDir, 'dist', '_shared', 'constants', 'index.d.ts'), 'utf8')
	assert.doesNotMatch(copiedDts, /sourceMappingURL/)

	// Rewritten files must contain POSIX relative imports and zero @mitojs/node-shared references.
	const rootJs = await readFile(join(targetDir, 'dist', 'index.js'), 'utf8')
	assert.match(rootJs, /require\('\.\/_shared\/index'\)/)
	assert.doesNotMatch(rootJs, /@mitojs\/node-shared/)

	const cpuJs = await readFile(join(targetDir, 'dist', 'collector', 'cpu.js'), 'utf8')
	assert.match(cpuJs, /require\("\.\.\/_shared\/recipes\/index"\)/)
	assert.doesNotMatch(cpuJs, /@mitojs\/node-shared/)

	const cpuDts = await readFile(join(targetDir, 'dist', 'collector', 'cpu.d.ts'), 'utf8')
	assert.match(cpuDts, /from '\.\.\/_shared\/types\/index'/)
	assert.doesNotMatch(cpuDts, /@mitojs\/node-shared/)

	// Standalone Node execution without node_modules/@mitojs/node-shared must succeed.
	const exec = spawnSync(
		process.execPath,
		[
			'-e',
			`const m = require(${JSON.stringify(join(targetDir, 'dist', 'index.js'))}); console.log(JSON.stringify({ port: m.constants.DEFAULT_TCP_PORT, cpu: m.cpu.run(), rootPort: m.rootShared.DEFAULT_TCP_PORT }))`,
		],
		{ encoding: 'utf8' }
	)
	assert.equal(exec.status, 0, exec.stderr)
	assert.deepEqual(JSON.parse(exec.stdout), { port: 16666, cpu: { load: 100 }, rootPort: 16666 })
})

test('rejects unknown @mitojs/node-shared subpath imports instead of leaving broken specifiers', async () => {
	const { sharedDir, targetDir } = await createFixture()
	await writeFile(join(targetDir, 'dist', 'broken.js'), 'require("@mitojs/node-shared/nonexistent");\n')
	const result = runInline(targetDir, sharedDir)
	assert.notEqual(result.status, 0)
	assert.match(result.stderr, /nonexistent|export/i)
})

test('fails clearly when shared dist has not been built yet', async () => {
	const { sharedDir, targetDir } = await createFixture({ withSharedDist: false })
	const result = runInline(targetDir, sharedDir)
	assert.notEqual(result.status, 0)
	assert.match(result.stderr, /dist|built|ENOENT/i)
})
