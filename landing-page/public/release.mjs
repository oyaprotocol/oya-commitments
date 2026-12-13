const repository = 'oyaprotocol/oya-commitments'
const releases = `https://github.com/${repository}/releases`

// Match the stable tags and versioned archives produced by the node publisher.
export async function latestBundle(request = fetch) {
  try {
    const response = await request(`https://api.github.com/repos/${repository}/releases/latest`)
    if (!response.ok) return null
    const { tag_name: tag, draft, prerelease, assets, published_at } = await response.json()
    if (draft !== false || prerelease !== false || typeof tag !== 'string' ||
        !/^node-v(?:0|[1-9]\d*)(?:\.(?:0|[1-9]\d*)){2}$/.test(tag)) return null

    const name = `oya-${tag}.tar.gz`
    const download = `${releases}/download/${tag}/${name}`
    if (!Array.isArray(assets) || !assets.some(asset =>
      asset?.name === name && asset.state === 'uploaded' && asset.browser_download_url === download
    )) return null

    return { tag, version: tag.slice('node-'.length), download, notes: `${releases}/tag/${tag}`, published: published_at }
  } catch {
    // The static links still lead to GitHub when the API is unavailable.
    return null
  }
}

export function setupGuideUrl(url, tag) {
  return url.replace('/blob/main/', `/blob/${tag}/`)
}
