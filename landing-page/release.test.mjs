import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { latestBundle, setupGuideUrl } from './public/release.mjs'

const releases = 'https://github.com/oyaprotocol/oya-commitments/releases'

function fixture(tag) {
  const name = `oya-${tag}.tar.gz`
  return {
    tag_name: tag, draft: false, prerelease: false, published_at: '2026-03-01T18:00:00Z',
    assets: [
      { name: 'release.txt' },
      { name, state: 'uploaded', browser_download_url: `${releases}/download/${tag}/${name}` },
    ],
  }
}

test('each visit follows the current stable node release and its checksum', async () => {
  for (const version of ['v0.6.0', 'v12.10.3']) {
    const tag = `node-${version}`
    const bundle = await latestBundle(async url => {
      assert.equal(url, 'https://api.github.com/repos/oyaprotocol/oya-commitments/releases/latest')
      return Response.json(fixture(tag))
    })
    assert.deepEqual(bundle, {
      tag, version, download: `${releases}/download/${tag}/oya-${tag}.tar.gz`,
      notes: `${releases}/tag/${tag}`, published: '2026-03-01T18:00:00Z',
    })
  }
})

test('all setup links follow the selected tag and keep their section anchors', async () => {
  const html = await readFile(new URL('./public/index.html', import.meta.url), 'utf8')
  const links = Array.from(html.matchAll(/<a data-guide href="([^"]+)"/g), match => match[1])
  const guides = ref => [
    'deploy-with-agent.md',
    'run-locally.md',
    'deploy-with-agent.md#task-to-give-your-agent',
    'run-locally.md#4-submit-and-track-a-message',
  ].map(path => `https://github.com/oyaprotocol/oya-commitments/blob/${ref}/node/production/${path}`)

  assert.deepEqual(links, guides('main'))
  const bundle = await latestBundle(async () => Response.json(fixture('node-v12.10.3')))
  assert.deepEqual(links.map(url => setupGuideUrl(url, bundle.tag)), guides('node-v12.10.3'))
})

test('rejects drafts, prereleases, unrelated tags and incomplete or mismatched assets', async () => {
  const release = fixture('node-v1.2.3')
  const archive = release.assets[1]
  for (const change of [
    { draft: true }, { prerelease: true }, fixture('node-v1.2.3-rc1'), fixture('other-v1.2.3'),
    { assets: [] }, { assets: null }, { assets: fixture('node-v1.2.2').assets },
    { assets: [{ ...archive, state: 'starter' }] },
    { assets: [{ ...archive, browser_download_url: 'https://example.org/bundle.tar.gz' }] },
  ]) {
    assert.equal(await latestBundle(async () => Response.json({ ...release, ...change })), null)
  }
})

test('both buttons keep a working HTML fallback without a successful lookup', async () => {
  const html = await readFile(new URL('./public/index.html', import.meta.url), 'utf8')
  assert.equal(html.split(`class="button" href="${releases}/latest"`).length - 1, 2)
  assert.equal(await latestBundle(async () => new Response(null, { status: 403 })), null)
  assert.equal(await latestBundle(async () => new Response('unavailable')), null)
  assert.equal(await latestBundle(async () => { throw new Error('offline') }), null)
})
