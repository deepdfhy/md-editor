// 所见即所得（ProseMirror）粘贴增强（Toast UI wysiwyg 插件）：
//
// 1) 粘贴「多行纯文本」：ProseMirror 默认会把每行折成独立段落（<p>），代码会被拆散。
//    这里用 handlePaste 拦截，手动插入一个 codeBlock 节点，保留全部换行与缩进。
//
// 2) 粘贴「本地图片」：从笔记里选中图片 Ctrl+C 再粘贴时，剪贴板 HTML 是
//    <img src="file:///.../attachments/xxx.jpg" alt="...">。Toast UI 的 image 节点
//    parseDOM 内部会再过一遍它自己的 DOMPurify（默认不允许 file: 协议），src 被清空，
//    于是粘贴出来变成 ![xxx]()（图裂）。这里在解析前把 file: src 临时改写成
//    普通字符不会被剥掉的占位符，解析后再还原成 file:/// 绝对路径。
//
// 3) 粘贴「被引用包裹的外部富文本」：不少网页/公众号复制的文字整段被 <blockquote>
//    包住，直接粘贴会变成 `> 你好`。当剪贴板 HTML 唯一顶层块就是一个不含
//    嵌套引用/代码/表格/列表的单层 blockquote，且纯文本本身没有 `>` 前缀时，
//    把它展开成普通段落。

import { Plugin } from 'prosemirror-state'
import { DOMParser as PMDOMParser, Slice, Fragment } from 'prosemirror-model'

// ---------- 本地图片占位符 ----------
// 占位符必须让 DOMPurify 的 URI 白名单放行：以 / 开头（非字母协议）最稳。
const KEEP_PREFIX = '/__mdkeep__/'

export function hasLocalImageHtml(html) {
  return /<img\b[^>]*\bsrc\s*=\s*["']?file:/i.test(html || '')
}

// 把 <img src="file:///..."> 的 src 换成占位符（保留原值到编码里）
export function patchFileImageSrc(html) {
  let out = String(html || '')
  out = out.replace(
    /(<img\b[^>]*?\bsrc\s*=\s*)(["'])(file:[^"']*)\2/gi,
    (m, head, q, url) => head + q + KEEP_PREFIX + encodeURIComponent(url) + q
  )
  // 兜底：没有引号的 src=file:...
  out = out.replace(
    /(<img\b[^>]*?\bsrc\s*=\s*)(file:[^\s>]+)/gi,
    (m, head, url) => head + '"' + KEEP_PREFIX + encodeURIComponent(url) + '"'
  )
  return out
}

// 还原占位符 → 原 file URL
export function decodeKeepUrl(src) {
  const s = String(src || '')
  if (s.indexOf(KEEP_PREFIX) !== 0) return null
  try {
    return decodeURIComponent(s.slice(KEEP_PREFIX.length))
  } catch (_) {
    return null
  }
}

// 递归还原 Fragment 里 image 节点被占位过的 imageUrl
function restoreFileImages(fragment) {
  const out = []
  fragment.forEach((node) => {
    out.push(restoreNode(node))
  })
  return Fragment.fromArray(out)
}

function restoreNode(node) {
  if (node.type.name === 'image') {
    const fixed = decodeKeepUrl(node.attrs && node.attrs.imageUrl)
    if (fixed != null) {
      const attrs = Object.assign({}, node.attrs, { imageUrl: fixed })
      return node.type.create(attrs, node.content, node.marks)
    }
    return node
  }
  if (!node.isLeaf && node.childCount) {
    const children = restoreFileImages(node.content)
    return node.copy(children)
  }
  return node
}

// ---------- 外部富文本整段被 <blockquote> 包裹 → 展开 ----------
// 返回展开后的 HTML（字符串）或 null（不处理/不是这种结构）
export function unwrapSingleOuterQuoteHtml(html) {
  let div
  try {
    div = document.createElement('div')
    div.innerHTML = String(html || '')
  } catch (_) {
    return null
  }
  if (!div) return null
  const nodes = Array.from(div.childNodes).filter((n) => {
    if (n.nodeType === 3) return n.textContent.trim() !== ''
    if (n.nodeType === 1) return !/^(META|STYLE|LINK|TITLE|SCRIPT)$/i.test(n.tagName)
    return false // 注释节点等忽略
  })
  if (nodes.length !== 1) return null
  const root = nodes[0]
  if (root.nodeType !== 1 || root.tagName !== 'BLOCKQUOTE') return null
  if (root.querySelector('blockquote, pre, table, ul, ol')) return null
  const inner = root.innerHTML.trim()
  if (!inner) return null
  // 纯行内内容（没有块级标签）时补一层 <p>，避免解析成零散文本
  if (!/<(p|div|h[1-6]|section|article|li)\b/i.test(inner)) {
    return '<p>' + inner + '</p>'
  }
  return inner
}

function normalizePlain(s) {
  return String(s || '').replace(/\r\n/g, '\n').replace(/\r/g, '\n')
}

function looksLikeCode(text) {
  return text.indexOf('\n') !== -1
}

// 解析一段 HTML 并用 ProseMirror 的 Slice 插入到当前选区（保留粘贴上下文合并）
function insertHtmlSlice(view, html, restoreImages) {
  const { state } = view
  const schema = state.schema
  try {
    const container = document.createElement('div')
    container.innerHTML = html
    const doc = PMDOMParser.fromSchema(schema).parse(container)
    let content = doc.content
    if (restoreImages) content = restoreFileImages(content)
    if (!content || !content.childCount) return false
    const slice = Slice.maxOpen(content)
    const tr = state.tr.replaceSelection(slice)
    view.dispatch(tr.scrollIntoView())
    return true
  } catch (_) {
    return false
  }
}

export function createPasteCodePlugin() {
  return new Plugin({
    props: {
      // 返回 true = 已处理（阻止 ProseMirror 默认 paste 逻辑）
      handlePaste(view, event) {
        const dt = event.clipboardData
        if (!dt) return false

        const html = dt.getData('text/html') || ''
        const plain = normalizePlain(dt.getData('text/plain') || '')

        // 1) 本地图片（file: 协议）：先自己解析，保住图片路径
        if (html && hasLocalImageHtml(html)) {
          const patched = patchFileImageSrc(html)
          if (patched && insertHtmlSlice(view, patched, true)) {
            event.preventDefault()
            event.stopPropagation()
            return true
          }
        }

        // 若剪贴板带了真实的 <pre> 富文本（从带代码块的网页复制的），交给默认解析
        if (html && /<pre[\s>]/i.test(html)) return false

        // 2) 外部富文本整段被单个 blockquote 包裹 → 展开成普通段落（避免平白多出 >）
        //    纯文本本身带 `>` 行前缀时不动（用户明确复制的是引用文本）
        if (html && !/^\s*>/m.test(plain)) {
          const inner = unwrapSingleOuterQuoteHtml(html)
          if (inner && insertHtmlSlice(view, inner, false)) {
            event.preventDefault()
            event.stopPropagation()
            return true
          }
        }

        // 3) 多行纯文本 → 代码块（原有逻辑）
        if (!plain) return false
        if (!looksLikeCode(plain)) return false

        const { state } = view
        const schema = state.schema
        const codeBlockType = schema.nodes.codeBlock
        if (!codeBlockType) return false

        // 光标已经在代码块里 → 让 ProseMirror 默认处理（在块内继续插入文本即可）
        const sel = state.selection
        if (sel.$from.parent.type === codeBlockType) return false

        // 构造 codeBlock 节点：把多行文本塞进去（换行即硬换行，原样保留）
        let node = null
        try {
          const textNode = plain ? schema.text(plain) : null
          node = codeBlockType.create(null, textNode ? [textNode] : null)
        } catch (_) {
          node = null
        }
        if (!node) return false

        const { tr } = state
        const $from = sel.$from
        // 替换光标位置为空块 + 文本；block: 'start' 保证光标落在块首
        tr.replaceWith($from.pos, $from.pos, node)
        view.dispatch(tr)
        // 阻止默认粘贴（防 ProseMirror 再按段落拆一次）
        event.preventDefault()
        event.stopPropagation()
        return true
      }
    }
  })
}
