'use strict';

(() => {
  function node(tag, className, content) {
    const element = document.createElement(tag);
    if (className) element.className = className;
    if (content != null) element.textContent = content;
    return element;
  }
  async function copyText(value) {
    if (navigator.clipboard?.writeText) return navigator.clipboard.writeText(value);
    const field = node('textarea'); field.value = value;
    field.className = 'clipboard-fallback'; document.body.append(field); field.select();
    try { if (!document.execCommand?.('copy')) throw Error('클립보드에 복사하지 못했습니다.'); }
    finally { field.remove(); }
  }
  function inline(container, source) {
    // Only create text and explicitly supported elements. Raw HTML never enters a parser.
    const pattern = /(!?\[[^\]\n]*\]\([^\)\n]*\)|`[^`\n]+`|\*\*[^*\n]+\*\*|__[^_\n]+__|\*[^*\n]+\*|~~[^~\n]+~~)/g;
    let cursor = 0;
    for (const match of source.matchAll(pattern)) {
      if (match.index > cursor) container.append(document.createTextNode(source.slice(cursor, match.index)));
      const token = match[0];
      if (token.startsWith('![')) {
        const alt = token.slice(2, token.indexOf(']'));
        container.append(node('span', 'markdown-image-label', `[이미지${alt ? ': ' + alt : ''}]`));
      } else if (token.startsWith('[')) {
        const divider = token.indexOf(']('); const label = token.slice(1, divider); const url = token.slice(divider + 2, -1);
        const link = node('span', 'markdown-link', label || url); link.title = url;
        // URLs remain text. Clicking model output cannot navigate or load external content.
        container.append(link);
        if (label && url) container.append(node('span', 'markdown-link-url', ` (${url})`));
      } else if (token.startsWith('`')) container.append(node('code', 'inline-code', token.slice(1, -1)));
      else if (token.startsWith('**') || token.startsWith('__')) container.append(node('strong', '', token.slice(2, -2)));
      else if (token.startsWith('~~')) container.append(node('del', '', token.slice(2, -2)));
      else container.append(node('em', '', token.slice(1, -1)));
      cursor = match.index + token.length;
    }
    if (cursor < source.length) container.append(document.createTextNode(source.slice(cursor)));
  }
  function codeBlock(language, content) {
    const wrap = node('div', 'code-block'); const header = node('div', 'code-block-header');
    header.append(node('span', 'code-language', language || 'text'));
    const copy = node('button', 'code-copy', '코드 복사'); copy.type = 'button';
    copy.addEventListener('click', async () => {
      try { await copyText(content); copy.textContent = '복사됨'; }
      catch (error) { copy.textContent = '복사 실패'; copy.title = error.message; }
    });
    header.append(copy); const pre = node('pre'); pre.append(node('code', '', content)); wrap.append(header, pre); return wrap;
  }
  function render(container, value) {
    const source = String(value ?? '').replace(/\r\n?/g, '\n');
    container.replaceChildren(); container.classList?.add('markdown-body');
    const lines = source.split('\n'); let index = 0;
    const paragraph = (text) => { const p = node('p'); inline(p, text); container.append(p); };
    while (index < lines.length) {
      const line = lines[index];
      if (!line.trim()) { index++; continue; }
      const fence = line.match(/^\s*(`{3,}|~{3,})([^\s`]*)\s*$/);
      if (fence) {
        const marker = fence[1][0], length = fence[1].length, body = []; index++;
        while (index < lines.length && !new RegExp(`^\\s*${marker === '`' ? '`' : '~'}{${length},}\\s*$`).test(lines[index])) body.push(lines[index++]);
        if (index < lines.length) index++;
        container.append(codeBlock(fence[2], body.join('\n'))); continue;
      }
      const heading = line.match(/^(#{1,6})\s+(.+)$/);
      if (heading) { const h = node('h' + heading[1].length); inline(h, heading[2]); container.append(h); index++; continue; }
      if (/^\s*(?:---+|\*\*\*+|___+)\s*$/.test(line)) { container.append(node('hr')); index++; continue; }
      if (/^\s*>/.test(line)) {
        const quote = node('blockquote'); const body = [];
        while (index < lines.length && /^\s*>/.test(lines[index])) body.push(lines[index++].replace(/^\s*>\s?/, ''));
        inline(quote, body.join('\n')); container.append(quote); continue;
      }
      const list = line.match(/^\s*(?:([-+*])|\d+[.)])\s+(.+)$/);
      if (list) {
        const ordered = !list[1]; const ul = node(ordered ? 'ol' : 'ul');
        while (index < lines.length) {
          const match = lines[index].match(/^\s*(?:([-+*])|\d+[.)])\s+(.+)$/);
          if (!match || (!match[1]) !== ordered) break;
          const li = node('li'); inline(li, match[2]); ul.append(li); index++;
        }
        container.append(ul); continue;
      }
      if (line.includes('|') && index + 1 < lines.length && /^\s*\|?\s*:?-{3,}:?\s*(?:\|\s*:?-{3,}:?\s*)+\|?\s*$/.test(lines[index + 1])) {
        const cells = (text) => text.trim().replace(/^\||\|$/g, '').split('|').map(cell => cell.trim());
        const wrap = node('div', 'markdown-table-wrap'), table = node('table'), head = node('thead'), row = node('tr');
        for (const cell of cells(line)) { const th = node('th'); inline(th, cell); row.append(th); } head.append(row); table.append(head); index += 2;
        const body = node('tbody');
        while (index < lines.length && lines[index].includes('|') && lines[index].trim()) {
          const tr = node('tr'); for (const cell of cells(lines[index++])) { const td = node('td'); inline(td, cell); tr.append(td); } body.append(tr);
        }
        table.append(body); wrap.append(table); container.append(wrap); continue;
      }
      const body = [line]; index++;
      while (index < lines.length && lines[index].trim() && !/^\s*(?:#{1,6}\s|`{3,}|~{3,}|>|[-+*]\s|\d+[.)]\s)/.test(lines[index])) {
        if (lines[index].includes('|') && lines[index + 1] && /---/.test(lines[index + 1])) break;
        body.push(lines[index++]);
      }
      paragraph(body.join('\n'));
    }
  }
  window.MydexMarkdown = Object.freeze({ render, copyText });
})();
