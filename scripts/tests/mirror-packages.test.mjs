import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mirrorPackage } from '../mirror-packages.mjs'

const npmjs = 'https://registry.npmjs.org'
const github = 'https://npm.pkg.github.com'
const manifest = { name: '@mitojs/node', version: '0.0.2' }
const spec = '@mitojs/node@0.0.2'
const source = { version: '0.0.2', 'dist-tags': { latest: '0.0.2' }, dist: { integrity: 'sha512-abc', shasum: '123' } }

// Only npm is external. Unexpected registry, command or package arguments fail immediately.
function registries(existing, upstream = source) {
	let current = existing
	const writes = []
	return {
		writes,
		npm(registry, command, ...args) {
			if (command === 'view' && args[0] === spec) {
				if (registry === npmjs) return upstream
				assert.equal(registry, github)
				if (current instanceof Error) throw current
				if (!current) throw Object.assign(new Error('Not found'), { code: 'E404' })
				return current
			}
			if (command === 'pack' && registry === npmjs && args[0] === spec) {
				return [{ filename: 'mitojs-node-0.0.2.tgz', ...upstream.dist }]
			}
			assert.equal(registry, github)
			writes.push([command, ...args])
			if (command === 'publish') {
				assert.equal(args[0], 'mitojs-node-0.0.2.tgz')
				assert.ok(args.includes('--tag=latest'))
				assert.ok(args.includes('--access=public'))
				current = structuredClone(upstream)
			} else {
				assert.deepEqual([command, ...args], ['dist-tag', 'add', spec, 'latest'])
				current['dist-tags'].latest = manifest.version
			}
		},
	}
}

test('publishes the exact upstream tarball once across retries', () => {
	const { npm, writes } = registries(null)
	mirrorPackage(manifest, 'latest', npm)
	mirrorPackage(manifest, 'latest', npm)
	assert.deepEqual(
		writes.map(([command]) => command),
		['publish']
	)
})

test('repairs the tag on an existing identical version even if only its shasum is available', () => {
	const existing = { ...source, dist: { shasum: '123' }, 'dist-tags': { latest: '0.0.1' } }
	const { npm, writes } = registries(existing)
	mirrorPackage(manifest, 'latest', npm)
	assert.deepEqual(writes, [['dist-tag', 'add', spec, 'latest']])
})

test('an immutable version with different bytes fails before either publish or retag', () => {
	const { npm, writes } = registries({ ...source, dist: { integrity: 'sha512-other', shasum: '123' } })
	assert.throws(() => mirrorPackage(manifest, 'latest', npm), /checksum/i)
	assert.deepEqual(writes, [])
})

test('a failed permissions check is never treated as a new package', () => {
	const { npm, writes } = registries(Object.assign(new Error('Access denied'), { code: 'E403' }))
	assert.throws(() => mirrorPackage(manifest, 'latest', npm), /Access denied/)
	assert.deepEqual(writes, [])
})

test('a stale checkout cannot move the upstream channel backwards', () => {
	const { npm, writes } = registries(null, { ...source, 'dist-tags': { latest: '0.0.3' } })
	assert.throws(() => mirrorPackage(manifest, 'latest', npm), /latest/)
	assert.deepEqual(writes, [])
})

test('a single-package beta cannot tag its stable sibling or promote a prerelease to latest', () => {
	const unexpected = () => assert.fail('contacted the registry for a version outside the selected channel')
	mirrorPackage(manifest, 'beta', unexpected)
	mirrorPackage({ ...manifest, version: '0.0.2-beta.1' }, 'latest', unexpected)
})
