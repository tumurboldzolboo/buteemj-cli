// T3b WP-J: X0 (нэгдсэн илэрхийлэл) задлалт — серверийн expr::parse-тэй ижил (web/src/lib/expr.ts — C++ Expr.cpp-тэй нэг vector-оор шалгагдсан).
// Платформын эх хавтсанд л байна (CLI-ийн хуулбарт байхгүй бол шалгалтыг алгасна — false positive гаргахгүй).
// Top-level await-гүй (studio CJS build) — платформын ESM оролт regexp-loader.mjs-ийн loadRegexpCanonical()-аар ачаална.
let evaluate = null;
export function setX0Evaluate(fn) { evaluate = typeof fn === 'function' ? fn : null; }

export const x0Available = () => !!evaluate;
// задлалтын алдаа бол false (утгын/ажиллах үеийн алдаа хамаагүй)
export function x0Parses(expr) {
  if (!evaluate) return true;
  const r = evaluate(String(expr ?? ''), {});
  return r.ok || r.errorKind !== 'parse';
}

// Нэрээр бичсэн X0 («Нийт дүн», «QR нэхэмжлэл») — зайтай нэр бүрийг (литералаас гадна) нэг identifier-ээр орлуулна; cgi/src/expr/NamedExpr.h-тэй
// ижил (хоёуланг хамт өөрчилнө). Нэр = зайгаар залгасан үгс, дор хаяж нэг нь латин бус; түлхүүр үг нэрийг таслана, тооноос эхлэхгүй;
// зураасаар зөвхөн латин бус үгс залгагдана. Нэрийн шийдвэрлэлт серверт apply-д.
const WORDS = new Set(['and', 'or', 'not', 'in', 'is', 'null', 'true', 'false']);
const WIDE = /[^\x00-\x7F]/;
export function collapseNames(raw) {
  const e = String(raw ?? '');
  const wordEnd = (k) => { while (k < e.length && (/[A-Za-z0-9_]/.test(e[k]) || WIDE.test(e[k]))) k++; return k; };
  let out = '';
  for (let i = 0; i < e.length;) {
    if (e[i] === '"' || e[i] === "'") {
      let j = i + 1;
      while (j < e.length && e[j] !== e[i]) { if (e[j] === '\\') j++; j++; }
      out += e.slice(i, j + 1);
      i = j + 1;
      continue;
    }
    const first = wordEnd(i);
    if (first === i) { out += e[i++]; continue; }
    if (/[0-9]/.test(e[i])) { while (i < e.length && /[0-9]/.test(e[i])) out += e[i++]; continue; }
    let from = i, end = first, name = WIDE.test(e.slice(i, first));
    if (name || !WORDS.has(e.slice(i, first)))
      while (end + 1 < e.length) {
        const next = end + 1, stop = wordEnd(next);
        const joins = e[end] === ' ' ? stop > next && !WORDS.has(e.slice(next, stop)) : e[end] === '-' && WIDE.test(e[next]) && WIDE.test(e.slice(from, end));
        if (!joins) break;
        name ||= WIDE.test(e.slice(next, stop));
        from = next;
        end = stop;
      }
    out += name ? 'bjName' : e.slice(i, first);
    i = name ? end : first;
  }
  return out;
}
export const namedParses = (e) => x0Parses(collapseNames(e));
