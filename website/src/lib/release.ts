import { REPO, RELEASES_URL } from './site'

export type Platform = 'windows' | 'mac' | 'linux'

export interface Release {
  version?: string
  publishedAt?: string
  pageUrl: string
  downloads: Record<Platform, string>
}

interface GitHubRelease {
  tag_name: string
  html_url: string
  published_at: string
  draft: boolean
  assets: { name: string; browser_download_url: string }[]
}

// Releases also hold the command line executables, the portable Windows build and other Linux packages.
const APP_PREFIX = 'OrpheusApi-'
const SUFFIXES: Record<Platform, string> = {
  windows: '-win-x64.exe',
  mac: '.dmg',
  linux: '.deb',
}

const FALLBACK: Release = {
  pageUrl: RELEASES_URL,
  downloads: { windows: RELEASES_URL, mac: RELEASES_URL, linux: RELEASES_URL },
}

let cached: Promise<Release> | undefined

export function latestRelease(): Promise<Release> {
  cached ??= load()
  return cached
}

/** The latest stable release, or the newest pre-release while there is no stable one yet. */
async function load(): Promise<Release> {
  try {
    const release = await fetchStable() ?? await fetchNewest()
    return release ? toRelease(release) : FALLBACK
  } catch {
    return FALLBACK
  }
}

async function fetchStable(): Promise<GitHubRelease | undefined> {
  return await fetchJson<GitHubRelease>('releases/latest')
}

async function fetchNewest(): Promise<GitHubRelease | undefined> {
  const releases = await fetchJson<GitHubRelease[]>('releases?per_page=10')
  // GitHub doesn't list them strictly by date: beta.10 came after beta.9 from the same day.
  return releases
    ?.filter(release => !release.draft)
    .sort((a, b) => Date.parse(b.published_at) - Date.parse(a.published_at))[0]
}

async function fetchJson<T>(path: string): Promise<T | undefined> {
  const headers: Record<string, string> = { Accept: 'application/vnd.github+json' }
  if (process.env.GITHUB_TOKEN) headers.Authorization = `Bearer ${process.env.GITHUB_TOKEN}`
  const response = await fetch(`https://api.github.com/repos/${REPO}/${path}`, { headers })
  return response.ok ? await response.json() as T : undefined
}

function toRelease(data: GitHubRelease): Release {
  const downloads = { ...FALLBACK.downloads }
  for (const platform of Object.keys(SUFFIXES) as Platform[]) {
    const asset = data.assets.find(a => a.name.startsWith(APP_PREFIX) && a.name.endsWith(SUFFIXES[platform]))
    if (asset) downloads[platform] = asset.browser_download_url
  }
  return {
    version: data.tag_name.replace(/^v/, ''),
    publishedAt: data.published_at,
    pageUrl: data.html_url,
    downloads,
  }
}
