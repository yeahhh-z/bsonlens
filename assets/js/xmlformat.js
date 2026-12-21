// XML 字符串检测与格式化: DOMParser 校验, 保留声明/属性/命名空间/注释/CDATA, 混合内容不重排

export const XML_AUTO_FORMAT_LIMIT = 256 * 1024;

const XML_DECL_RE = /^\uFEFF?\s*(<\?xml[\s\S]*?\?>)/i;
const XML_UNSAFE_RE = /<!DOCTYPE\b|<!ENTITY\b/i;

function trimmedXmlSource(raw) {
  if (typeof raw !== 'string') return null;
  let s = raw.trim();
  if (s.charCodeAt(0) === 0xFEFF) s = s.slice(1).trimStart();
  if (s.length < 3 || s[0] !== '<' || s[s.length - 1] !== '>') return null;
  if (XML_UNSAFE_RE.test(s)) return null;
  return s;
}

export function looksLikeXmlString(raw) {
  const s = trimmedXmlSource(raw);
  return !!s && /^<([!?]|\/?[A-Za-z_])/.test(s);
}

function isXmlParserErrorElement(el) {
  if (!el) return false;
  const local = String(el.localName || el.nodeName || '').toLowerCase();
  if (local !== 'parsererror') return false;
  const ns = String(el.namespaceURI || '');
  if (/parsererror|newlayout\/xml/i.test(ns)) return true;
  return ns === 'http://www.w3.org/1999/xhtml';
}

function hasXmlParserError(doc) {
  const root = doc && doc.documentElement;
  if (!root) return true;
  if (isXmlParserErrorElement(root)) return true;
  try {
    const errors = doc.getElementsByTagNameNS ? doc.getElementsByTagNameNS('*', 'parsererror') : doc.getElementsByTagName('parsererror');
    for (let i = 0; i < errors.length; i++) {
      if (isXmlParserErrorElement(errors[i])) return true;
    }
  } catch (e) { /* ignore */ }
  return false;
}

function escXmlText(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function escXmlAttr(s) {
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/\t/g, '&#9;')
    .replace(/\n/g, '&#10;')
    .replace(/\r/g, '&#13;');
}

function serializeAttrs(el) {
  let out = '';
  const attrs = el.attributes || [];
  for (let i = 0; i < attrs.length; i++) {
    const attr = attrs[i];
    out += ` ${attr.name}="${escXmlAttr(attr.value)}"`;
  }
  return out;
}

function inlineXmlNode(node) {
  if (!node) return '';
  if (node.nodeType === 1) {
    const el = node;
    const name = el.nodeName;
    const attrs = serializeAttrs(el);
    const kids = el.childNodes || [];
    if (!kids.length) return `<${name}${attrs}/>`;
    let inner = '';
    for (let i = 0; i < kids.length; i++) inner += inlineXmlNode(kids[i]);
    return `<${name}${attrs}>${inner}</${name}>`;
  }
  if (node.nodeType === 3) return escXmlText(node.nodeValue || '');
  if (node.nodeType === 4) return `<![CDATA[${node.nodeValue || ''}]]>`;
  if (node.nodeType === 7) {
    const target = node.target || node.nodeName || '';
    const data = node.data || '';
    return data ? `<?${target} ${data}?>` : `<?${target}?>`;
  }
  if (node.nodeType === 8) return `<!--${node.nodeValue || ''}-->`;
  return '';
}

function formatXmlNode(node, depth) {
  const pad = '  '.repeat(depth);
  if (node.nodeType === 1) return formatXmlElement(node, depth, false);
  if (node.nodeType === 8) return `${pad}<!--${node.nodeValue || ''}-->`;
  if (node.nodeType === 7) {
    const target = node.target || node.nodeName || '';
    if (String(target).toLowerCase() === 'xml') return '';
    const data = node.data || '';
    return `${pad}<?${target}${data ? ' ' + data : ''}?>`;
  }
  if (node.nodeType === 3) {
    const text = node.nodeValue || '';
    return text.trim() ? `${pad}${escXmlText(text)}` : '';
  }
  if (node.nodeType === 4) return `${pad}<![CDATA[${node.nodeValue || ''}]]>`;
  return '';
}

function formatXmlElement(el, depth, preserveSpace) {
  const pad = '  '.repeat(depth);
  let preserve = preserveSpace;
  if (el.getAttribute) {
    const xmlSpace = el.getAttribute('xml:space');
    if (xmlSpace === 'preserve') preserve = true;
    else if (xmlSpace === 'default') preserve = false;
  }
  if (preserve) return pad + inlineXmlNode(el);

  const name = el.nodeName;
  const attrs = serializeAttrs(el);
  const open = `<${name}${attrs}>`;
  const close = `</${name}>`;
  const kids = Array.from(el.childNodes || []);
  if (!kids.length) return `${pad}<${name}${attrs}/>`;

  const hasElem = kids.some((n) => n.nodeType === 1);
  const hasText = kids.some((n) => n.nodeType === 4 || (n.nodeType === 3 && (n.nodeValue || '').trim() !== ''));
  const hasTextNode = kids.some((n) => n.nodeType === 3 || n.nodeType === 4);
  const hasMarkup = kids.some((n) => n.nodeType === 1 || n.nodeType === 7 || n.nodeType === 8);
  if (hasText || (hasTextNode && !hasMarkup && !hasElem)) {
    return pad + open + kids.map(inlineXmlNode).join('') + close;
  }

  const lines = [];
  for (const child of kids) {
    if (child.nodeType === 3 && !(child.nodeValue || '').trim()) continue;
    const line = formatXmlNode(child, depth + 1);
    if (line) lines.push(line);
  }
  if (!lines.length) return `${pad}<${name}${attrs}/>`;
  return `${pad}${open}\n${lines.join('\n')}\n${pad}${close}`;
}

function formatXmlDocument(doc, source) {
  const parts = [];
  const decl = source.match(XML_DECL_RE);
  if (decl) parts.push(decl[1].trim());
  const nodes = Array.from(doc.childNodes || []);
  for (const child of nodes) {
    if (child.nodeType === 7 && String(child.target || '').toLowerCase() === 'xml') continue;
    const line = formatXmlNode(child, 0);
    if (line) parts.push(line);
  }
  return parts.join('\n');
}

export function tryPrettyXmlString(raw, opts) {
  if (typeof raw !== 'string') return null;
  if (!(opts && opts.ignoreLimit) && raw.length > XML_AUTO_FORMAT_LIMIT) return null;
  const s = trimmedXmlSource(raw);
  if (!s) return null;
  if (typeof DOMParser === 'undefined') return null;
  try {
    const doc = new DOMParser().parseFromString(s, 'application/xml');
    if (!doc || !doc.documentElement || hasXmlParserError(doc)) return null;
    const out = formatXmlDocument(doc, s);
    return out && out.trim() ? out : null;
  } catch (e) {
    return null;
  }
}