import { latestBundle, setupGuideUrl } from './release.mjs'

const theme = document.querySelector('.theme')
const choices = ['Auto', 'Light', 'Dark']
let current = 'Auto'
try {
  const saved = localStorage.getItem('oya-theme')
  if (choices.includes(saved)) current = saved
} catch {
  // Private browsing may disable storage.
}

function applyTheme() {
  document.documentElement.dataset.theme = current.toLowerCase()
  theme.textContent = `Theme: ${current}`
}

applyTheme()
theme.hidden = false
theme.addEventListener('click', () => {
  current = choices[(choices.indexOf(current) + 1) % choices.length]
  applyTheme()
  try {
    localStorage.setItem('oya-theme', current)
  } catch {
    // The selection still applies to this visit.
  }
})

const bundle = await latestBundle()
if (bundle) {
  for (const button of document.querySelectorAll('a.button')) {
    button.href = bundle.download
    button.textContent = `Download Oya Node ${bundle.version}`
  }
  document.querySelector('#notes').href = bundle.notes
  for (const link of document.querySelectorAll('a[data-guide]')) {
    link.href = setupGuideUrl(link.href, bundle.tag)
  }
  const date = new Date(bundle.published)
  const details = [`Version ${bundle.version.slice(1)}`]
  if (bundle.published && Number.isFinite(date.getTime())) {
    details.push(`released ${date.toLocaleDateString(undefined, { dateStyle: 'medium' })}`)
  }
  document.querySelector('#release').textContent = details.join(' · ')
}
