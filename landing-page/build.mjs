import { cp, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { githubClient, releaseVersion, repository } from '../node/production/scripts/release-node.mjs'

const site = import.meta.dirname
const repo = `https://github.com/${repository}`

export async function buildSite({ api, expectedTag, output = join(site, 'public') }) {
  const latest = await api('releases/latest')
  if (latest?.draft !== false || latest.prerelease !== false ||
      typeof latest.tag_name !== 'string' || !latest.tag_name.startsWith('node-v')) {
    throw new Error('Expected a published stable node release.')
  }
  const { tag, version, archive } = releaseVersion(latest.tag_name.slice('node-v'.length))
  if (expectedTag && expectedTag !== tag) {
    throw new Error(`GitHub latest is ${tag}, which differs from the verified release.`)
  }

  // Only insert validated version data, constructed URLs and a formatted date into HTML.
  const download = `${repo}/releases/download/${tag}/${archive}`
  if (!Array.isArray(latest.assets) || !latest.assets.some(asset =>
    asset?.name === archive && asset.state === 'uploaded' && asset.browser_download_url === download
  )) throw new Error(`Missing or mismatched release archive for ${tag}.`)

  const published = new Date(latest.published_at)
  if (typeof latest.published_at !== 'string' || !Number.isFinite(published.getTime())) {
    throw new Error('Missing or invalid release date.')
  }
  const fields = {
    version, download,
    date: published.toLocaleDateString('en-US', { dateStyle: 'medium', timeZone: 'UTC' }),
    guides: `${repo}/blob/${tag}/node/production`,
    notes: `${repo}/releases/tag/${tag}`,
  }
  const template = await readFile(join(site, 'index.template.html'), 'utf8')
  const html = template.replace(/{{(\w+)}}/g, (_, key) => {
    if (!Object.hasOwn(fields, key)) throw new Error(`Unknown template field: ${key}`)
    return fields[key]
  })
  await cp(join(site, 'assets'), output, { recursive: true })
  await writeFile(join(output, 'index.html'), html)
  return tag
}

if (import.meta.main) {
  const tag = await buildSite({
    api: githubClient(process.env.GITHUB_TOKEN),
    expectedTag: process.env.EXPECTED_TAG,
  })
  console.log(`Built landing-page/public for ${tag}`)
}
