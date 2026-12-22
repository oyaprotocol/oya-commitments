import assert from 'node:assert/strict'
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { runInNewContext } from 'node:vm'
import { buildSite } from './build.mjs'

const repo = 'https://github.com/oyaprotocol/oya-commitments'

function fixture(tag = 'node-v1.2.3') {
  const name = `oya-${tag}.tar.gz`
  return {
    tag_name: tag, draft: false, prerelease: false, published_at: '2026-03-01T00:05:00Z',
    assets: [
      { name: 'release.txt' },
      { name, state: 'uploaded', browser_download_url: `${repo}/releases/download/${tag}/${name}` },
    ],
  }
}

async function temporarySite(t) {
  const output = await mkdtemp(join(tmpdir(), 'oya-site-'))
  t.after(() => rm(output, { recursive: true, force: true }))
  return output
}

test('each build writes both downloads, the UTC date, checksum and tagged guide sections into HTML', async t => {
  const output = await temporarySite(t)
  for (const version of ['0.6.0', '12.10.3']) {
    const tag = `node-v${version}`
    const api = async path => {
      assert.equal(path, 'releases/latest')
      return fixture(tag)
    }
    await buildSite({ api, output, expectedTag: tag })
    const html = await readFile(join(output, 'index.html'), 'utf8')
    assert.doesNotMatch(html, /{{|api\.github\.com|fetch\(|<script[^>]*src=/)
    const content = html.replace(/<script>[^]*?<\/script>/g, '')
    const download = `${repo}/releases/download/${tag}/oya-${tag}.tar.gz`
    assert.equal(content.split(`href="${download}">Download Oya Node v${version}</a>`).length - 1, 2)
    assert.ok(content.includes(`Version ${version} · released Mar 1, 2026`))
    assert.ok(content.includes(`href="${repo}/releases/tag/${tag}">Release notes &amp; checksum`))
    const guides = Array.from(content.matchAll(/href="([^"]+\/node\/production\/[^"]+)"/g), m => m[1])
    assert.deepEqual(guides, [
      'deploy-with-agent.md',
      'run-locally.md',
      'deploy-with-agent.md#task-to-give-your-agent',
      'deploy-with-agent.md#keychain-and-runtime-secrets-are-different',
      'run-locally.md#4-submit-and-track-a-message',
    ].map(path => `${repo}/blob/${tag}/node/production/${path}`))

    const startup = content.split('docker compose up -d --wait --wait-timeout 120')
    assert.equal(startup.length, 2)
    assert.match(startup[0], /macOS Keychain.*skip the command below.*Keychain helper/is)
    assert.match(startup[0], /only if.*persistent local .*worker-secrets\.json/is)
  }
})

test('an unavailable or unexpected latest release leaves the previous page intact', async t => {
  const output = await temporarySite(t)
  const api = async () => fixture()
  await buildSite({ api, output })
  const previous = await readFile(join(output, 'index.html'), 'utf8')
  await assert.rejects(buildSite({ api, output, expectedTag: 'node-v1.2.4' }), /verified release/)
  const offline = async () => { throw new Error('offline') }
  await assert.rejects(buildSite({ api: offline, output }), /offline/)
  assert.equal(await readFile(join(output, 'index.html'), 'utf8'), previous)
})

test('rejects invalid dates, drafts, prereleases, unrelated tags and incomplete or mismatched assets', async t => {
  const output = await temporarySite(t)
  const release = fixture()
  const archive = release.assets[1]
  for (const change of [
    { published_at: null }, { published_at: 'invalid' }, { draft: true }, { prerelease: true },
    fixture('node-v1.2.3-rc1'), fixture('other-v1.2.3'), fixture('node-v1.2.3"><script>'),
    { assets: [] }, { assets: null }, { assets: fixture('node-v1.2.2').assets },
    { assets: [{ ...archive, state: 'starter' }] },
    { assets: [{ ...archive, browser_download_url: 'https://example.org/bundle.tar.gz' }] },
  ]) {
    await assert.rejects(buildSite({ api: async () => ({ ...release, ...change }), output }))
  }
  assert.deepEqual(await readdir(output), [])
})

test('the site ships local Lato fonts and their license', async t => {
  const output = await temporarySite(t)
  await buildSite({ api: async () => fixture(), output })
  const html = await readFile(join(output, 'index.html'), 'utf8')
  const css = await readFile(join(output, 'style.css'), 'utf8')
  assert.doesNotMatch(html + css, /fonts\.(googleapis|gstatic)\.com/)
  for (const weight of [400, 700, 900]) {
    const font = `fonts/lato-latin-${weight}-normal.woff2`
    assert.ok(css.includes(`url("./${font}")`))
    assert.equal((await readFile(join(output, font))).toString('ascii', 0, 4), 'wOF2')
  }
  assert.match(await readFile(join(output, 'fonts/OFL.txt'), 'utf8'), /SIL OPEN FONT LICENSE/)
})

test('the saved theme applies before styles load and falls back to Auto if storage is blocked', async t => {
  const output = await temporarySite(t)
  await buildSite({ api: async () => fixture(), output })
  const html = await readFile(join(output, 'index.html'), 'utf8')
  const script = html.match(/<script>([^]*?)<\/script>/)
  assert.ok(script.index < html.indexOf('<link rel="stylesheet"'))
  assert.match(html, /<button class="theme"[^>]+hidden/)
  for (const [saved, theme] of [['Light', 'light'], ['Dark', 'dark'], ['unknown', 'auto'], [null, 'auto']]) {
    const document = { documentElement: { dataset: {} }, addEventListener() {} }
    const localStorage = { getItem(key) {
      if (saved === null) throw new Error('Storage disabled')
      return key === 'oya-theme' ? saved : null
    } }
    runInNewContext(script[1], { document, localStorage })
    assert.equal(document.documentElement.dataset.theme, theme)
  }
})
