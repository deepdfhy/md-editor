#!/usr/bin/env node
// 从 CHANGELOG.md 生成 GitHub Release 的更新说明。
//
// 两种用法：
//   node scripts/release-notes.cjs v0.1.21            → 把该版本的说明打印到 stdout
//   node scripts/release-notes.cjs v0.1.21 -o notes.md → 写到文件（release.yml 用这个）
//   node scripts/release-notes.cjs --update-all        → 用 GitHub API 回填已有 Release 的 body
//                                                      （需要 GH_TOKEN / GITHUB_TOKEN，GITHUB_REPOSITORY 可选）
'use strict'
const fs = require('fs')
const path = require('path')

const CHANGELOG_PATH = path.join(__dirname, '..', 'CHANGELOG.md')
const DEFAULT_REPO = 'deepdfhy/md-editor'

// Release 页面固定附带的安装说明（与原来的文案一致）
const INSTALL_TEXT = [
  '下载下面的 `MD 编辑器 Setup x.y.z.exe` 双击安装即可（标准 Windows 安装包）。',
  '',
  '- 首次安装可以自己选择安装目录',
  '- 后续升级会自动识别上次的安装目录并原地覆盖，不会装出多个副本',
  '- 升级时如果程序还在运行，安装器会提示是否强制关闭并继续'
].join('\n')

// 去掉 v 前缀，返回纯版本号：'v0.1.20' / '0.1.20' → '0.1.20'
function normalizeVersion(tag) {
  return String(tag || '').trim().replace(/^v/i, '')
}

// 解析 CHANGELOG.md → Map<version, sectionBody>（只认 `## [x.y.z]` 开头的标题）
function parseChangelog(md) {
  const map = new Map()
  const text = String(md || '')
  const re = /^## \[([^\]]+)\][^\n]*\n/gm
  const heads = []
  let m
  while ((m = re.exec(text))) {
    heads.push({ version: m[1].trim(), start: m.index, bodyStart: re.lastIndex })
  }
  for (let i = 0; i < heads.length; i++) {
    const end = i + 1 < heads.length ? heads[i + 1].start : text.length
    map.set(heads[i].version, text.slice(heads[i].bodyStart, end).trim())
  }
  return map
}

// 生成某个 tag 的 Release 说明：更新内容 + 分隔线 + 固定安装说明
function buildNotes(md, tag) {
  const v = normalizeVersion(tag)
  const map = parseChangelog(md)
  const section = map.get(v)
  const body = section || '- 暂无该版本的更新记录（可在 CHANGELOG.md 补充）'
  return ['## 更新内容', '', body, '', '---', '', INSTALL_TEXT].join('\n')
}

function findFullChangelogLine(body) {
  const line = String(body || '')
    .split('\n')
    .map((l) => l.trim())
    .find((l) => /^\*\*Full Changelog\*\*:/.test(l))
  return line || ''
}

async function updateExistingReleases(md, opts = {}) {
  const repo = opts.repo || process.env.GITHUB_REPOSITORY || DEFAULT_REPO
  const token = opts.token || process.env.GH_TOKEN || process.env.GITHUB_TOKEN
  if (!token) throw new Error('缺少 GH_TOKEN / GITHUB_TOKEN 环境变量')
  const filter = (opts.tags || []).map(normalizeVersion).filter(Boolean)
  const want = new Set(filter)
  const fetchImpl = opts.fetch || fetch
  const api = async (p, init = {}) => {
    const r = await fetchImpl('https://api.github.com' + p, {
      ...init,
      headers: {
        Authorization: 'Bearer ' + token,
        Accept: 'application/vnd.github+json',
        'User-Agent': 'md-editor-release-notes',
        ...(init.headers || {})
      }
    })
    if (!r.ok) throw new Error(p + ' -> HTTP ' + r.status + ' ' + (await r.text()))
    return r
  }

  // 拉全部 Release（分页）
  let page = 1
  let releases = []
  for (;;) {
    const r = await api(`/repos/${repo}/releases?per_page=100&page=${page}`)
    const arr = await r.json()
    if (!Array.isArray(arr) || !arr.length) break
    releases = releases.concat(arr)
    if (arr.length < 100) break
    page++
  }

  const updated = []
  for (const rel of releases) {
    const v = normalizeVersion(rel.tag_name)
    if (want.size && !want.has(v)) continue
    const notes = buildNotes(md, rel.tag_name)
    const keep = findFullChangelogLine(rel.body)
    const body = keep ? notes + '\n\n' + keep : notes
    if (body === rel.body) {
      console.log('不变: ' + rel.tag_name)
      continue
    }
    await api(`/repos/${repo}/releases/${rel.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ body })
    })
    console.log('已更新: ' + rel.tag_name)
    updated.push(rel.tag_name)
  }
  console.log('完成：更新 ' + updated.length + ' 个 Release' + (updated.length ? '（' + updated.join(', ') + '）' : ''))
  return updated
}

async function main() {
  const args = process.argv.slice(2)
  const md = fs.readFileSync(CHANGELOG_PATH, 'utf-8')

  if (args.includes('--update-all')) {
    const tags = args.filter((a) => !a.startsWith('-'))
    await updateExistingReleases(md, { tags })
    return
  }

  const outIdx = args.indexOf('-o')
  const outFile = outIdx >= 0 ? args[outIdx + 1] : ''
  const tag = args.find((a, i) => !a.startsWith('-') && !(outIdx >= 0 && i === outIdx + 1))
  if (!tag) {
    console.error('用法: node scripts/release-notes.cjs <tag> [-o 输出文件]')
    console.error('      node scripts/release-notes.cjs --update-all [tag...]')
    process.exit(1)
  }
  const notes = buildNotes(md, tag)
  if (outFile) {
    fs.writeFileSync(outFile, notes + '\n', 'utf-8')
    console.log('已写入 ' + outFile + '（' + normalizeVersion(tag) + '）')
  } else {
    process.stdout.write(notes + '\n')
  }
}

if (require.main === module) {
  main().catch((e) => {
    console.error('ERR: ' + ((e && e.message) || e))
    process.exit(1)
  })
}

module.exports = { parseChangelog, buildNotes, normalizeVersion, findFullChangelogLine, updateExistingReleases, INSTALL_TEXT }
