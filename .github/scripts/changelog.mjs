import { execFileSync } from 'node:child_process'

const [version, repo] = process.argv.slice(2)

const git = (...args) => execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()

const stable = !version.includes('-')

let previous = ''
try {
  const skipPrereleases = stable ? ['--exclude', 'v*-*'] : []
  previous = git('describe', '--tags', '--abbrev=0', '--match', 'v*', ...skipPrereleases, 'HEAD')
} catch {}

const range = previous ? [`${previous}..HEAD`] : ['HEAD']
const log = git('log', ...range, '--no-merges', '--pretty=format:%H%x09%s')

const sections = [
  { title: 'Features', types: ['feat'] },
  { title: 'Fixes', types: ['fix'] },
  { title: 'Performance', types: ['perf'] },
  { title: 'Changes', types: ['refactor', 'style'] },
  { title: 'Documentation', types: ['docs'] },
  { title: 'Build and CI', types: ['build', 'ci'] },
  { title: 'Other', types: [] },
]
const entries = new Map(sections.map(s => [s.title, []]))

for (const line of log ? log.split('\n') : []) {
  const [sha, subject] = line.split('\t')
  if (/^chore\(release\)/.test(subject)) continue
  const match = /^(\w+)(?:\(([^)]+)\))?(!)?:\s*(.+)$/.exec(subject)
  const type = match?.[1] ?? ''
  const scope = match?.[2]
  const text = match ? match[4] : subject
  const breaking = match?.[3] ? '**Breaking:** ' : ''
  const section = sections.find(s => s.types.includes(type)) ?? sections.at(-1)
  entries.get(section.title).push(`- ${breaking}${scope ? `**${scope}:** ` : ''}${text} (${sha.slice(0, 7)})`)
}

const out = []
for (const { title } of sections) {
  const items = entries.get(title)
  if (items.length) out.push(`### ${title}`, '', ...items, '')
}
if (!out.length) out.push('No changes since the last release.', '')

if (previous) out.push(`**Full changelog:** https://github.com/${repo}/compare/${previous}...v${version}`)
else out.push(`**Full changelog:** https://github.com/${repo}/commits/v${version}`)

console.log(out.join('\n'))
