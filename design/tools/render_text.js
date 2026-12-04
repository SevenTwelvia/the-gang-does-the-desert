// Render a .dc.html board's DEFAULT state to readable text (holes filled from renderVals(),
// sc-for expanded, sc-if false branches kept but marked ⟦hidden …⟧).
// Usage: node render_text.js <project_dir> <out_dir>
const fs = require('fs'), path = require('path');
const [proj, out] = process.argv.slice(2);
fs.mkdirSync(out, { recursive: true });
const idx = JSON.parse(fs.readFileSync(path.join(proj, 'canvas.json'), 'utf8'));
class DCLogic { constructor(p) { this.props = p || {}; this.state = {}; } setState(s) { Object.assign(this.state, typeof s === 'function' ? s(this.state) : s); } forceUpdate() {} }
const unesc = (s) => s.replace(/&amp;/g, '&').replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&nbsp;/g, ' ');
function parse(body) {
  const toks = body.split(/(<sc-if\b[^>]*>|<\/sc-if>|<sc-for\b[^>]*>|<\/sc-for>)/);
  const root = { kids: [] }, stack = [root];
  for (const t of toks) {
    if (!t) continue;
    let m;
    if ((m = t.match(/^<sc-if\b[^>]*value="\{\{\s*([^}]*?)\s*\}\}"/))) { const n = { type: 'if', cond: m[1], kids: [] }; stack.at(-1).kids.push(n); stack.push(n); }
    else if (/^<sc-if\b/.test(t)) { const n = { type: 'if', cond: 'true', kids: [] }; stack.at(-1).kids.push(n); stack.push(n); }
    else if (t === '</sc-if>' || t === '</sc-for>') { if (stack.length > 1) stack.pop(); }
    else if ((m = t.match(/^<sc-for\b/))) {
      const list = (t.match(/list="\{\{\s*([^}]*?)\s*\}\}"/) || [])[1], as = (t.match(/\bas="(\w+)"/) || [])[1];
      const n = { type: 'for', list, as, kids: [] }; stack.at(-1).kids.push(n); stack.push(n);
    } else stack.at(-1).kids.push({ type: 'text', s: t });
  }
  return root.kids;
}
function look(env, p) {
  if (p === 'true') return true; if (p === 'false') return false; if (p === 'null') return null;
  if (/^-?\d+(\.\d+)?$/.test(p)) return Number(p);
  const parts = p.split('.');
  let cur = env.find((e) => e && Object.prototype.hasOwnProperty.call(Object(e), parts[0]));
  cur = cur ? cur[parts[0]] : undefined;
  for (const k of parts.slice(1)) cur = cur == null ? cur : cur[k];
  return cur;
}
function show(v) { if (typeof v === 'function') return ''; if (v == null) return ''; if (typeof v === 'object') return JSON.stringify(v).slice(0, 80); return String(v); }
function render(nodes, env, hidden) {
  let s = '';
  for (const n of nodes) {
    if (n.type === 'text') s += n.s.replace(/\{\{\s*([^}]*?)\s*\}\}/g, (_, p) => show(look(env, p)));
    else if (n.type === 'if') {
      const on = !!look(env, n.cond);
      const inner = render(n.kids, env, hidden || !on);
      s += on ? inner : (toText(inner).trim() ? `\n⟦hidden unless ${n.cond}:\n${inner}\n⟧\n` : '');
    } else if (n.type === 'for') {
      const list = look(env, n.list);
      if (Array.isArray(list)) list.forEach((it, i) => { s += render(n.kids, [{ [n.as]: it, $index: i }, ...env], hidden); });
    }
  }
  return s;
}
function toText(h) {
  h = h.replace(/<(svg|style|script|helmet)\b[\s\S]*?<\/\1>/g, '');
  h = h.replace(/<img\b[^>]*?alt="([^"]*)"[^>]*>/g, ' [img: $1] ');
  h = h.replace(/<a\b([^>]*)>/g, (_, a) => { const href = (a.match(/href="([^"]*)"/) || [])[1] || ''; const lab = (a.match(/aria-label="([^"]*)"/) || [])[1]; return ` [→${href}${lab ? ' (aria: ' + lab + ')' : ''}] `; });
  h = h.replace(/<(input|textarea)\b([^>]*)>/g, (_, t, a) => ` [${t} ${((a.match(/placeholder="([^"]*)"/) || [])[1] || '')}${(a.match(/value="([^"]*)"/) || [])[1] ? ' = ' + a.match(/value="([^"]*)"/)[1] : ''}] `);
  h = h.replace(/<(button|div|section|nav|span|a)\b[^>]*?aria-label="([^"]*)"[^>]*>/g, (m, t, l) => `${m} (aria: ${l}) `);
  h = h.replace(/<\/?(div|p|li|section|header|footer|nav|main|button|h1|h2|h3|label|tr|ul|ol|br)\b[^>]*>/g, '\n');
  h = h.replace(/<[^>]+>/g, ' ');
  h = unesc(h);
  return h.split('\n').map((l) => l.replace(/[ \t]+/g, ' ').trim()).filter(Boolean).join('\n');
}
let n = 0;
for (const [f, b] of Object.entries(idx.boards)) {
  const src = fs.readFileSync(path.join(proj, f), 'utf8');
  const body = (src.split('<x-dc>')[1] || src).split('</x-dc>')[0];
  const m = src.match(/<script type="text\/x-dc" data-dc-script data-props='([^']*)'>([\s\S]*?)<\/script>/);
  let v = {}, err = '';
  if (m) {
    try {
      const propsDef = JSON.parse(unesc(m[1]));
      const props = {}; for (const [k, d] of Object.entries(propsDef)) if (d && typeof d === 'object' && 'default' in d) props[k] = d.default;
      const C = new Function('DCLogic', m[2] + '\nreturn Component;')(DCLogic);
      const c = new C(props); v = c.renderVals() || {};
    } catch (e) { err = String(e).slice(0, 200); }
  }
  const text = toText(render(parse(body), [v], false));
  const head = `# ${f} — "${b.title}" — page ${b.page} — ${b.w}x${b.h}${err ? ' — RENDER ERROR: ' + err : ''}\n(Default state. ⟦hidden unless X: …⟧ = text shown only in another state. [→File] = link target.)\n\n`;
  fs.writeFileSync(path.join(out, f.replace('.dc.html', '.txt')), head + text + '\n');
  n++;
}
console.log('rendered', n, 'boards to', out);
