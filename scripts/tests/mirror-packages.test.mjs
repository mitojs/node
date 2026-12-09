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

test('publishes the exact upstream tarball once across retries', async () => {
	const { npm, writes } = registries(null)
	await mirrorPackage(manifest, 'latest', npm)
	await mirrorPackage(manifest, 'latest', npm)
	assert.deepEqual(
		writes.map(([command]) => command),
		['publish']
	)
})

test('repairs the tag on an existing identical version even if only its shasum is available', async () => {
	const existing = { ...source, dist: { shasum: '123' }, 'dist-tags': { latest: '0.0.1' } }
	const { npm, writes } = registries(existing)
	await mirrorPackage(manifest, 'latest', npm)
	assert.deepEqual(writes, [['dist-tag', 'add', spec, 'latest']])
})

test('an immutable version with different bytes fails before either publish or retag', async () => {
	const { npm, writes } = registries({ ...source, dist: { integrity: 'sha512-other', shasum: '123' } })
	await assert.rejects(async () => mirrorPackage(manifest, 'latest', npm), /checksum/i)
	assert.deepEqual(writes, [])
})

test('a failed permissions check is never treated as a new package', async () => {
	const { npm, writes } = registries(Object.assign(new Error('Access denied'), { code: 'E403' }))
	await assert.rejects(async () => mirrorPackage(manifest, 'latest', npm), /Access denied/)
	assert.deepEqual(writes, [])
})

test('a stale checkout cannot move the upstream channel backwards', async () => {
	const { npm, writes } = registries(null, { ...source, 'dist-tags': { latest: '0.0.3' } })
	await assert.rejects(async () => mirrorPackage(manifest, 'latest', npm, () => {}), /latest/)
	assert.deepEqual(writes, [])
})

test('a single-package beta cannot tag its stable sibling or promote a prerelease to latest', async () => {
	const unexpected = () => assert.fail('contacted the registry for a version outside the selected channel')
	await mirrorPackage(manifest, 'beta', unexpected)
	await mirrorPackage({ ...manifest, version: '0.0.2-beta.1' }, 'latest', unexpected)
})

test('waits for npm and GitHub version and tag propagation without repeating any write', async () => {
	const { npm, writes } = registries(null)
	const missed = () => {
		throw Object.assign(new Error('No match found for version 0.0.2'), { code: 'E404' })
	}
	const stale = { ...source, 'dist-tags': { latest: '0.0.1' } }
	const upstreamViews = [missed, () => stale]
	const mirrorViews = [missed, missed, () => stale]
	const delays = []
	const delayed = (registry, command, ...args) => {
		const views = registry === npmjs ? upstreamViews : mirrorViews
		if (command === 'view' && views.length) return views.shift()()
		return npm(registry, command, ...args)
	}
	await mirrorPackage(manifest, 'latest', delayed, (ms) => delays.push(ms))
	assert.equal(delays.length, 4)
	assert.ok(delays.every((ms) => ms > 0))
	assert.deepEqual(
		writes.map(([command]) => command),
		['publish']
	)
})

test('does not retry upstream permission errors', async () => {
	const denied = () => {
		throw Object.assign(new Error('Access denied'), { code: 'E403' })
	}
	await assert.rejects(
		async () => mirrorPackage(manifest, 'latest', denied, () => assert.fail('retried E403')),
		/Access denied/
	)
})

test('retries a temporarily unavailable upstream tarball before the single publish', async () => {
	const { npm, writes } = registries(null)
	let downloads = 0
	const delays = []
	const delayedTarball = (registry, command, ...args) => {
		if (registry === npmjs && command === 'pack' && ++downloads === 1) {
			throw Object.assign(new Error('tarball not found'), { code: 'E404' })
		}
		return npm(registry, command, ...args)
	}
	await mirrorPackage(manifest, 'latest', delayedTarball, (ms) => delays.push(ms))
	await mirrorPackage(manifest, 'latest', delayedTarball, (ms) => delays.push(ms))
	assert.equal(downloads, 2)
	assert.equal(delays.length, 1)
	assert.deepEqual(
		writes.map(([command]) => command),
		['publish']
	)
})
