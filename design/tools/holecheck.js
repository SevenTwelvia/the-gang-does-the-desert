// Static runtime check: every {{ hole }} resolves from renderVals() (sc-for items included),
// every handler runs without throwing, and each state reached still resolves every hole.
const fs = require('fs');
const path = require('path');
const file = process.argv[2];
const src = fs.readFileSync(file, 'utf8');
const body = src.split('<x-dc>')[1].split('</x-dc>')[0];
const m = src.match(/<script type="text\/x-dc" data-dc-script data-props='([^']*)'>([\s\S]*?)<\/script>/);
const props = JSON.parse(m[1].replace(/&amp;/g, '&').replace(/&#39;/g, "'"));
const code = m[2];
class DCLogic { constructor(p) { this.props = p || {}; this.state = {}; } setState(s) { Object.assign(this.state, typeof s === 'function' ? s(this.state) : s); } forceUpdate() {} }
const Component = new Function('DCLogic', code + '\nreturn Component;')(DCLogic);
// loop vars: map var -> list path
const loops = {};
for (const mm of body.matchAll(/<sc-for\b[^>]*list="\{\{\s*([\w.$]+)\s*\}\}"[^>]*as="(\w+)"/g)) loops[mm[2]] = mm[1];
for (const mm of body.matchAll(/<sc-for\b[^>]*as="(\w+)"[^>]*list="\{\{\s*([\w.$]+)\s*\}\}"/g)) loops[mm[1]] = mm[2];
const holes = [...new Set([...body.matchAll(/\{\{\s*([^}]*?)\s*\}\}/g)].map((x) => x[1]))];
function resolve(v, h) {
  if (['true', 'false', 'null', '$index'].includes(h) || /^-?\d/.test(h)) return { ok: true };
  let parts = h.split('.');
  let base = v;
  if (loops[parts[0]]) {
    const list = resolve(v, loops[parts[0]]).val;
    if (!Array.isArray(list) || !list.length) return { ok: false, why: 'loop list empty/missing' };
    for (const item of list) {
      let cur = item;
      for (const p of parts.slice(1)) { if (cur == null || !(p in Object(cur))) return { ok: false, why: 'missing in some item' }; cur = cur[p]; }
    }
    return { ok: true };
  }
  for (const p of parts) { if (base == null || !(p in Object(base))) return { ok: false, why: 'missing ' + p }; base = base[p]; }
  if (base === undefined) return { ok: false, why: 'undefined' };
  return { ok: true, val: base };
}
const c = new Component({});
let problems = 0;
function checkAll(label) {
  const v = c.renderVals();
  for (const h of holes) {
    const r = resolve(v, h);
    if (!r.ok) { problems++; console.log(`  [${label}] hole {{ ${h} }}: ${r.why}`); }
  }
  return v;
}
let v = checkAll('initial');
// collect handlers (top-level and in arrays / one level of objects)
function handlers(v) {
  const out = [];
  for (const [k, val] of Object.entries(v)) {
    if (typeof val === 'function') out.push([k, val]);
    else if (Array.isArray(val)) val.forEach((it, i) => { if (it && typeof it === 'object') for (const [kk, vv] of Object.entries(it)) if (typeof vv === 'function') out.push([`${k}[${i}].${kk}`, vv]); });
    else if (val && typeof val === 'object') for (const [kk, vv] of Object.entries(val)) if (typeof vv === 'function') out.push([`${k}.${kk}`, vv]);
  }
  return out;
}
const init = JSON.parse(JSON.stringify(c.state));
for (const [name] of handlers(v)) {
  // fresh state each time, then call this handler twice (toggle-style) checking holes after each
  c.state = JSON.parse(JSON.stringify(init));
  for (let n = 0; n < 3; n++) {
    const hs = Object.fromEntries(handlers(c.renderVals()));
    const fn = hs[name];
    if (!fn) break;
    try { fn({ target: { value: 'typed' } }); } catch (e) { problems++; console.log(`  handler ${name} threw: ${e.message}`); break; }
    checkAll(name + '#' + (n + 1));
  }
}
// handler holes bound in markup must be functions
for (const mm of body.matchAll(/on[A-Z]\w*="\{\{\s*([\w.$]+)\s*\}\}"/g)) {
  const h = mm[1];
  c.state = JSON.parse(JSON.stringify(init));
  const vv = c.renderVals();
  const parts = h.split('.');
  if (loops[parts[0]]) {
    const list = resolve(vv, loops[parts[0]]).val || [];
    if (!list.every((it) => typeof parts.slice(1).reduce((a, p) => a && a[p], it) === 'function')) { problems++; console.log('  event hole not a function in items: ' + h); }
  } else if (typeof parts.reduce((a, p) => a && a[p], vv) !== 'function') { problems++; console.log('  event hole not a function: ' + h); }
}
// sc-if values should be booleans
for (const mm of body.matchAll(/<sc-if value="\{\{\s*([\w.$]+)\s*\}\}"/g)) {
  const h = mm[1];
  if (loops[h.split('.')[0]]) continue;
  const r = resolve(c.renderVals(), h);
  if (r.ok && typeof r.val !== 'boolean') { problems++; console.log('  sc-if not boolean: ' + h + ' = ' + JSON.stringify(r.val)); }
}
console.log(`${path.basename(file)}: ${holes.length} holes, ${problems} problems, preview ${props.$preview.width}x${props.$preview.height}`);
