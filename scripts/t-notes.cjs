// Release 说明生成脚本（scripts/release-notes.cjs）的自检：
// CHANGELOG 解析、按 tag 生成说明、找不到版本时的兜底、回填已有 Release（假 fetch）。
// 用法：node scripts/t-notes.cjs
'use strict'
const fs = require('fs')
const path = require('path')

let pass = 0
let fail = 0
function eq(actual, expected, label) {
  const a = JSON.stringify(actual)
  const b = JSON.stringify(expected)
  if (a === b) {
    pass++
    console.log('  ✓ ' + label)
  } else {
    fail++
    console.log('  ✗ ' + label + '\n      期望=' + b + '\n      实际=' + a)
  }
}
function ok(v, label) {
  eq(!!v, true, label)
}

const notes = require('./release-notes.cjs')
const md = fs.readFileSync(path.join(__dirname, '..', 'CHANGELOG.md'), 'utf-8')

;(async () => {
  console.log('\n[1] CHANGELOG 解析')
  const map = notes.parseChangelog(md)
  ok(map.size >= 10, '能解析出所有版本段落（当前 ' + map.size + ' 个）')
  ok(map.get('0.1.20') && map.get('0.1.20').includes('复制文件'), '0.1.20 段落包含「复制文件」')
  ok(map.get('0.1.16') && map.get('0.1.16').includes('代码块'), '0.1.16 段落包含「代码块」')
  ok(map.get('0.1.12') && map.get('0.1.12').includes('NSIS'), '0.1.12 段落包含「NSIS」')
  eq(notes.normalizeVersion('v0.1.20'), '0.1.20', 'v 前缀去掉')
  eq(notes.normalizeVersion('0.1.20'), '0.1.20', '不带前缀原样')

  console.log('\n[2] 生成某个 tag 的更新说明')
  const n20 = notes.buildNotes(md, 'v0.1.20')
  ok(n20.includes('## 更新内容'), '带「更新内容」标题')
  ok(n20.includes('复制文件'), '带 0.1.20 的内容')
  ok(n20.includes('双击安装'), '带固定安装说明')
  eq(notes.buildNotes(md, '0.1.20'), n20, '带不带 v 前缀结果一致')
  const n16 = notes.buildNotes(md, 'v0.1.16')
  ok(n16.includes('修复') && n16.includes('代码块'), '0.1.16 说明正确')
  ok(!n16.includes('复制文件'), '不同版本内容不串')

  console.log('\n[3] 找不到版本时兜底（不抛错）')
  const nUnknown = notes.buildNotes(md, 'v9.9.9')
  ok(nUnknown.includes('暂无该版本的更新记录'), '找不到段落给出占位文案')
  ok(nUnknown.includes('双击安装'), '兜底仍带安装说明')

  console.log('\n[4] Full Changelog 行提取')
  eq(
    notes.findFullChangelogLine('abc\n\n**Full Changelog**: https://github.com/a/b/compare/v1...v2\n'),
    '**Full Changelog**: https://github.com/a/b/compare/v1...v2',
    '能提取 Full Changelog 行'
  )
  eq(notes.findFullChangelogLine('没有这行'), '', '没有时返回空串')

  console.log('\n[5] --update-all 回填已有 Release（假 fetch）')
  const calls = []
  const releases = [
    { id: 101, tag_name: 'v0.1.20', body: '旧正文\n\n**Full Changelog**: https://github.com/deepdfhy/md-editor/compare/v0.1.19...v0.1.20' },
    { id: 102, tag_name: 'v0.1.19', body: '' }
  ]
  const fakeFetch = async (url, init = {}) => {
    calls.push({ url, method: init.method || 'GET', body: init.body || '' })
    if (url.includes('/releases?')) {
      return { ok: true, status: 200, json: async () => releases, text: async () => '' }
    }
    if (init.method === 'PATCH') {
      return { ok: true, status: 200, json: async () => ({}), text: async () => '' }
    }
    throw new Error('unexpected fetch: ' + url)
  }
  const updated = await notes.updateExistingReleases(md, {
    repo: 'deepdfhy/md-editor',
    token: 'test-token',
    fetch: fakeFetch,
    tags: ['v0.1.20']
  })
  eq(updated, ['v0.1.20'], '只更新指定 tag')
  const patch = calls.find((c) => c.method === 'PATCH')
  ok(patch, '发出了 PATCH 请求')
  ok(patch && patch.url.includes('/releases/101'), 'PATCH 到 v0.1.20 的 release id')
  const sentBody = patch ? JSON.parse(patch.body).body : ''
  ok(sentBody.includes('复制文件'), '新正文包含该版本更新内容')
  ok(sentBody.includes('**Full Changelog**'), '保留原有 Full Changelog 链接')
  eq(calls.filter((c) => c.method === 'PATCH').length, 1, '没有多余 PATCH')

  console.log('\n[6] 全部回填（不传 tags 时两个都更新）')
  const calls2 = []
  const fakeFetch2 = async (url, init = {}) => {
    calls2.push({ url, method: init.method || 'GET' })
    if (url.includes('/releases?')) return { ok: true, status: 200, json: async () => [{ id: 1, tag_name: 'v0.1.20', body: '' }, { id: 2, tag_name: 'v0.1.19', body: '' }], text: async () => '' }
    return { ok: true, status: 200, json: async () => ({}), text: async () => '' }
  }
  const upd2 = await notes.updateExistingReleases(md, { repo: 'a/b', token: 't', fetch: fakeFetch2 })
  eq(upd2.length, 2, '不指定 tag 时全部回填')

  console.log('\n[7] 缺 token 时报错（不静默）')
  let errMsg = ''
  try {
    await notes.updateExistingReleases(md, { repo: 'a/b', token: '', fetch: fakeFetch })
  } catch (e) {
    errMsg = e.message
  }
  ok(/GH_TOKEN/.test(errMsg), '缺 token 明确报错')

  console.log('\n结果：' + pass + ' 通过 / ' + fail + ' 失败\n')
  process.exit(fail ? 1 : 0)
})().catch((e) => {
  console.error('\n测试异常：', e)
  process.exit(1)
})
