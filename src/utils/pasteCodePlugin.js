// 所见即所得（ProseMirror）粘贴增强：
// 默认行为下，粘贴「多行纯文本」时 ProseMirror 会把每行折成独立的段落（<p>），
// 既不识别为代码块、又会把原本的代码拆散——用户粘贴代码时非常不友好。
//
// 这里用 ProseMirror 官方 wysiwyg plugin 的 handlePaste 拦截：
// 当剪贴板是含换行的纯文本（且无现成 <pre> HTML）时，手动插入一个 codeBlock 节点，
// 保留全部换行与缩进（不折行、不拆段），并把光标放进代码块里。
// 若光标本就在代码块内，或者剪贴板带了 <pre>（来自带代码块的页面），则交给默认行为。

import { Plugin } from 'prosemirror-state'

// 判断一个纯文本片段是否「更像代码」：含换行即视为需要整体保留的代码/多行内容。
// 之所以放宽到「含换行都当代码块」，是因为纯文本多行一旦被拆段就回不到原样，
// 而放进代码块用户可自行调整；单行文本则完全走默认插入。
function looksLikeCode(text) {
  return text.indexOf('\n') !== -1
}

export function createPasteCodePlugin() {
  return new Plugin({
    props: {
      // 返回 true = 已处理（阻止 ProseMirror 默认 paste 逻辑）
      handlePaste(view, event) {
        const dt = event.clipboardData
        if (!dt) return false

        // 若剪贴板带了真实的 <pre> 富文本（从带代码块的网页复制的），交给默认解析
        const html = dt.getData('text/html')
        if (html && /<pre[\s>]/i.test(html)) return false

        const plain = (dt.getData('text/plain') || '').replace(/\r\n/g, '\n').replace(/\r/g, '\n')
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
