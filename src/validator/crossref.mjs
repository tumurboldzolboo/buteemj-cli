// PLAN14 A5 (PLAN13 P12.2) — серверийн plan-ийн (SolutionDeploy.cpp planSolution) өгөгдлийн сангаас үл хамаарах хоорондын шалгалтууд.
// Код ба мессеж нь серверийнхтэй ижил (scripts/validate-parity.mjs харьцуулна). Хүснэгтийн нэрийн шалгалт зөвхөн `strict` үед
// (бүх `requires` уншигдсан) — эс бөгөөс суусан/цөмийн хүснэгт рүү заах боломжтой тул шалгахгүй.
//   ctx: {files, yaml, fileOf, listed, tables: Map<нэр, {orgScoped, columns}>, foreignTables, foreignLedgers, foreignContexts, hasTable, strict, machines, required, add}

import { checkCapacity } from '../capacity/model.mjs';
import { makeSchema, ledgerInfos, generatorError, metricErrors, layoutError } from './compile.mjs';
import { ledgerErrors, screenErrors, reportErrors, uiErrors, endpointErrors, screenOutline, extensionErrors, extensionAsScreen, listOutline, listExtensionErrors, listExtensionAsScreen, filterName } from './blocks.mjs';
import { parseRoles } from './parsers.mjs';
import { x0Parses } from './x0.mjs';
import { appsErrors } from './apps.mjs';

// T3b WP-R (G-19): нэрээр бичсэн X0 (зайтай кирилл нэр — «Нийт дүн») — нэрийг (литералаас гадна) нэг identifier-ээр орлуулаад задлана
// (SolutionDeploy.cpp namedParses-тай ижил; нэрийн шийдвэрлэлт серверт apply-д)
const namedParses = (e) => x0Parses(String(e ?? '').replace(/"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|[^\x00-\x7F](?:[^\x00-\x7F]|[0-9_])*(?:[ -](?=[^\x00-\x7F])(?:[^\x00-\x7F]|[0-9_])*)*/g, (m) => (m[0] === '"' || m[0] === "'" ? m : 'bjName')));

const asList = (v) => (v === null || v === undefined ? [] : Array.isArray(v) ? v : [v]);
const str = (v) => (typeof v === 'string' ? v.trim() : v === null || v === undefined ? '' : String(v));

// Package.cpp documentName: `<!-- name: … -->`, эс бөгөөс <title> ({{…}}-гүй), эс бөгөөс файлын нэр
export function documentName(html, file) {
  const n = /<!--\s*name:\s*([^>]*?)\s*-->/.exec(html);
  if (n) return n[1].trim() || file.split('/').pop();
  const t = /<title>([^<]*)<\/title>/i.exec(html);
  const name = t ? t[1].replace(/\{\{[\s\S]*?(\}\}|$)/g, '').trim() : '';
  return name || file.split('/').pop();
}
// SolutionDeploy.cpp htmlMeta
// T3b WP-P (N-16): <meta name="param" …> (cgi/src/doc/DocTemplate.cpp parseParams-тэй ижил дүрэм, мессеж)
const unescAttr = (v) => v.replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
export function docParams(html) {
  const out = [], seen = new Set();
  let error = '';
  const fail = (m) => { if (!error) error = m; };
  for (const [tag] of html.matchAll(/<meta\s+(?:[^>]*\s)?name\s*=\s*["']param["'][^>]*>/gi)) {
    const a = {};
    for (const m of tag.matchAll(/([A-Za-z][A-Za-z0-9-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) a[m[1].toLowerCase()] = unescAttr(m[2] ?? m[3] ?? '');
    const d = { name: (a.content ?? '').trim(), type: a['data-type'] !== undefined ? a['data-type'].trim() : 'text', table: (a['data-table'] ?? '').trim(), def: (a['data-default'] ?? '').trim() };
    if (!d.name || /[.{}"]/.test(d.name)) { fail('<meta name="param">: content (нэр) хоосон эсвэл . { } " агуулсан'); continue; }
    if (!['text', 'number', 'date', 'boolean', 'ref'].includes(d.type)) { fail(`Параметр «${d.name}»: data-type «${d.type}» — text | number | date | boolean | ref`); continue; }
    if (d.type === 'ref' && !d.table) { fail(`Параметр «${d.name}»: ref төрөлд data-table заавал`); continue; }
    if (seen.has(d.name)) { fail(`Параметр «${d.name}» давхардсан`); continue; }
    seen.add(d.name);
    out.push(d);
  }
  return { params: out, error };
}
// T3b WP-P: SolutionDeploy.cpp docTemplateIssues-тэй ижил — {{#each}}/{{#if}}/{{else}} тэнцвэр (document_if), {{barcode}} төрөл (document_barcode), параметр (document_param)
export function docTemplateIssues(htmlIn) {
  const out = [];
  const html = htmlIn.replace(/<!--[\s\S]*?-->/g, '');
  const st = [];
  let bad = false;
  for (const m of html.matchAll(/\{\{([\s\S]*?)\}\}/g)) {
    if (bad) break;
    const t = m[1].trim();
    if (t.startsWith('#each')) st.push(['each', false]);
    else if (t.startsWith('#if')) {
      if (!t.slice(3).trim()) { out.push(['document_if', '{{#if}} — нөхцөл хоосон']); bad = true; }
      st.push(['if', false]);
    } else if (t === 'else') {
      const top = st[st.length - 1];
      if (!top || top[0] !== 'if' || top[1]) { out.push(['document_if', '{{else}} — {{#if}}-ийн гадна эсвэл давхар']); bad = true; } else top[1] = true;
    } else if (t === '/each' || t === '/if') {
      const top = st[st.length - 1];
      if (!top || top[0] !== t.slice(1)) { out.push(['document_if', `{{${t}}} — тохирох {{#${t.slice(1)}}} алга`]); bad = true; } else st.pop();
    } else if (/^barcode( |$)/.test(t)) {
      const b = /^barcode\s+("[^"]*"|\S+)(?:\s+"([^"]*)")?\s*$/.exec(t);
      if (!b) out.push(['document_barcode', `{{${t}}} — {{barcode <Талбар> "ean13|ean8|upca|code128"}}`]);
      else if (b[2] !== undefined && !['ean13', 'ean8', 'upca', 'code128'].includes(b[2])) out.push(['document_barcode', `{{${t}}} — төрөл «${b[2]}»: ean13 | ean8 | upca | code128`]);
    }
  }
  if (!bad && st.length) { const k = st[st.length - 1][0]; out.push(['document_if', `{{#${k}}}-ийн {{/${k}}} алга`]); }
  const { error } = docParams(html);
  if (error) out.push(['document_param', error]);
  return out;
}
export const htmlMeta = (html, name) => (new RegExp(`<meta\\s+name="${name}"\\s+content="([^"]*)"\\s*/?>`, 'i').exec(html)?.[1] ?? '').trim();

// Серверийн lookup_like-ийн үгс (Тодугийн гаднын кейс: лавлах холбоос текст/тоо баганаар алдагдсан)
const LOOKUP_WORDS = ['төрөл', 'Төрөл', 'ангилал', 'Ангилал', 'аймаг', 'Аймаг', 'дүүрэг', 'Дүүрэг', 'хороо', 'Хороо', 'бүс', 'Бүс',
  'суваг', 'Суваг', 'загвар', 'Загвар', 'улс', 'Улс', 'нэгж', 'Нэгж'];
const LETTER = /[\p{L}\p{N}_]/u;
const hasWord = (name) => LOOKUP_WORDS.some((w) => {
  for (let p = name.indexOf(w); p >= 0; p = name.indexOf(w, p + 1)) {
    const e = p + w.length;
    if ((p === 0 || !LETTER.test(name[p - 1])) && (e >= name.length || !LETTER.test(name[e]))) return true;
  }
  return false;
});

// seed/reference/defaults — Package.cpp-тэй ижил: YAML-ийн дээд түвшний жагсаалтын түлхүүр, CSV-ийн файлын нэр = хүснэгт
function dataTables(ctx, dir) {
  const { files, yaml, listed } = ctx;
  let list = asList(listed[dir]).filter((f) => typeof f === 'string' && files[f] !== undefined);
  if (!list.length && listed[dir] === undefined) list = Object.keys(files).filter((f) => f.startsWith(`${dir}/`)).sort();
  if (dir === 'seed' && !asList(listed.seed).length && listed.seed === undefined) list = list.filter((f) => /\.ya?ml$/i.test(f));
  const out = [];
  for (const f of list) {
    if (/\.csv$/i.test(f)) { out.push({ table: f.split('/').pop().replace(/\.csv$/i, ''), file: f, line: 1 }); continue; }
    const v = yaml[f];
    if (!v || typeof v !== 'object' || Array.isArray(v)) continue;
    for (const [k, x] of Object.entries(v)) {
      if (dir === 'seed' && (k === 'organisations' || k === 'groups')) continue;
      if (Array.isArray(x)) out.push({ table: k, file: f, line: 0 });
    }
  }
  return out;
}

// ---- P-WP-1: цэсний мод (SolutionDeploy.cpp namespace menutree-тэй ижил дүрэм, мессеж)
export const menuItems = (doc) => (Array.isArray(doc?.menu) ? doc.menu : doc?.menu && typeof doc.menu === 'object' && Array.isArray(doc.menu.items) ? doc.menu.items : []);
export const menuErdHidden = (doc) => !!doc?.menu && typeof doc.menu === 'object' && !Array.isArray(doc.menu) && doc.menu.erdCategory === 'hidden';
const isNode = (x) => !!x && typeof x === 'object' && !Array.isArray(x) && 'items' in x;
const nodeName = (x) => str(x?.label) || str(x?.category);
const underPath = (x) => (Array.isArray(x?.under) ? x.under.map(str) : typeof x?.under === 'string' ? x.under.split('/').map((s) => s.trim()) : []).filter(Boolean);
const MENU_TARGETS = ['screen', 'table', 'page', 'report', 'url', 'platform']; // P-WP-33 (MENU-ADMPG): platform
// P-WP-33 (MENU-HOME): «/» — нүүр (AppMenu.cpp urlOk-тэй ижил)
const urlOk = (u) => (/^https?:\/\//.test(u) ? u.length > 8 && !/[ \t\n"<>]/.test(u) : u === '/' || (u.length > 1 && u[0] === '/' && u[1] !== '/' && !u.includes('\\') && !u.includes(':')));
// P-WP-33 (MENU-ADMPG): платформын хуудас — cgi/src/meta/AppMenu.cpp platformTarget-тэй ижил
const PLATFORM_USER = ['account', 'analytics', 'delegations', 'generators', 'imports', 'ledger-entries', 'metrics', 'reports', 'tasks', 'timetable', 'track'];
const PLATFORM_ORG_TABS = ['users', 'delegations', 'settings', 'modules', 'connectors', 'api', 'data'];
const PLATFORM_ADMIN = ['roles', 'permissions', 'impact', 'system-map', 'integrations', 'documents', 'pages', 'screens', 'appearance', 'sso', 'mail', 'organisations', 'packages', 'designer', 'modules', 'states', 'decisions', 'calculations', 'audit'];
const PLATFORM_PERM_TABS = ['matrix', 'objects', 'fields', 'rows', 'effective']; // P-WP-34: admin/permissions/<таб>
export const platformOk = (k) => PLATFORM_USER.includes(k) || k === 'org-admin' || (k.startsWith('org-admin/') && PLATFORM_ORG_TABS.includes(k.slice(10))) || k === 'admin'
  || (k.startsWith('admin/') && PLATFORM_ADMIN.includes(k.slice(6))) || (k.startsWith('admin/permissions/') && PLATFORM_PERM_TABS.includes(k.slice(18)));
// P-WP-40 (MENU-PLATROLES): навчны `need` — эрх-удирдах маск (AppMenu.cpp needMask/needError-тэй ижил)
const PLATFORM_PERM_ADMIN = ['admin/permissions', 'admin/audit', 'admin/permissions/matrix', 'admin/permissions/objects', 'admin/permissions/effective'];
const NEED_BITS = { view: 1, create: 2, edit: 4, Харах: 1, Үүсгэх: 2, Өөрчлөх: 4 };
export const needMask = (n) => {
  const parts = typeof n === 'string' ? n.split(',') : Array.isArray(n) && n.every((x) => typeof x === 'string') ? n : null;
  if (!parts) return 0;
  let m = 0;
  for (const p of parts) { const b = NEED_BITS[p.trim()]; if (!b) return 0; m |= b; }
  return m;
};
const needError = (x) => {
  if (x.need === undefined) return null;
  if (typeof x.platform !== 'string') return 'need — зөвхөн `platform:` (эрх-удирдах хуудас) навчинд';
  if (!PLATFORM_PERM_ADMIN.includes(x.platform)) return `need — зөвхөн эрх-удирдах хуудсанд (admin/permissions[/matrix|objects|effective], admin/audit); «${x.platform}»-д биш`;
  if (!needMask(x.need)) return 'need — view | create | edit (эсвэл Харах | Үүсгэх | Өөрчлөх), нэг эсвэл массив';
  return null;
};
const PLATFORM_TEXT = `${PLATFORM_USER.join(', ')}, org-admin[/${PLATFORM_ORG_TABS.join('|')}], admin[/<хуудас>], admin/permissions/<${PLATFORM_PERM_TABS.join('|')}>`;
// P-WP-33: platform (мэдэгдэх түлхүүр), view (зөвхөн screen-тэй) — SolutionDeploy.cpp leafExtraError
const leafExtra = (x, here) => {
  if (!x || typeof x !== 'object' || Array.isArray(x)) return null;
  if (x.platform !== undefined && !platformOk(str(x.platform))) return `menu «${here}»: platform «${str(x.platform)}» — мэдэгдэхгүй (боломжит: ${PLATFORM_TEXT})`;
  if (x.view !== undefined && (x.screen === undefined || !str(x.view))) return `menu «${here}»: view — зөвхөн screen (жагсаалт) зорилттой, хоосон биш`;
  const ne = needError(x); // P-WP-40
  if (ne) return `menu «${here}»: ${ne}`;
  return null;
};
// P-WP-41 (MENU-LEAFAPPS): мөрийн `apps` (ба `app`) — AppMenu.cpp appsOf/appsError/appsMeet-тэй ижил
export const menuAppsOf = (x) => (x && typeof x === 'object' && !Array.isArray(x)
  ? [...(x.app !== undefined ? [x.app] : []), ...(Array.isArray(x.apps) ? x.apps : [])].map((a) => (typeof a === 'string' ? a.trim() : a)) : []);
const appsError = (x) => {
  if (!x || typeof x !== 'object' || Array.isArray(x)) return null;
  if (x.apps !== undefined && (!Array.isArray(x.apps) || !x.apps.length)) return 'apps — апп id-ийн хоосон биш массив ([mgr, sls])';
  if (x.app !== undefined && typeof x.app !== 'string') return 'app — апп id (мөр)';
  for (const a of menuAppsOf(x)) if (typeof a !== 'string' || !/^[a-z0-9-]+$/.test(a)) return `apps — апп id латин [a-z0-9-] («${typeof a === 'string' ? a : JSON.stringify(a)}»)`;
  return null;
};
const appsMeet = (outer, own) => (!outer.length ? own : !own.length ? outer : own.filter((a) => outer.includes(a)));
const appsCheck = (x, inh, here, out) => {
  const e = appsError(x);
  if (e) { out.push(`menu «${here}»: ${e}`); return inh; }
  const m = appsMeet(inh, menuAppsOf(x));
  if (inh.length && menuAppsOf(x).length && !m.length) { out.push(`menu «${here}»: apps — эцгийн (зангилаа/under) apps ${JSON.stringify(inh)}-тэй огтлолцолгүй (хэзээ ч харагдахгүй)`); return inh; }
  return m;
};
export function menuIssues(list, at, root, inh = []) {
  const out = [];
  if (!Array.isArray(list)) return out;
  const targets = (x) => MENU_TARGETS.filter((k) => k in x);
  for (const x of list) {
    if (isNode(x)) {
      const under = x.under !== undefined;
      const name = under ? `under:${underPath(x).join('/')}` : nodeName(x);
      const here = at ? `${at} › ${name}` : name;
      const ks = targets(x);
      if (under && !root) out.push(`menu «${here}»: under зөвхөн дээд түвшинд`);
      else if (under && !underPath(x).length) out.push(`menu «${here}»: under — зангилааны зам («A/B») заавал`);
      else if (!under && !name) out.push(`menu «${at || '(дээд түвшин)'}»: зангилаанд label (эсвэл category) заавал`);
      // P-WP-11: зангилааны өөрийн зорилт (APEX — цэсний мөр өөрөө хуудас бөгөөд дэд мөртэй)
      if (under && ks.length) out.push(`menu «${here}»: under зангилаанд зорилт (${ks.join(', ')}) хориотой`);
      else if (ks.length > 1) out.push(`menu «${here}»: зангилаанд screen | table | page | report | url | platform-ийн нэгээс илүүгүй`);
      else if (ks[0] === 'url' && !urlOk(str(x.url))) out.push(`menu «${here}»: url — http(s)://… эсвэл '/'-ээр эхэлсэн дотоод зам ('//', '\\', ':' хориотой)`);
      else if (leafExtra(x, here)) out.push(leafExtra(x, here));
      let nodeApps = inh; // P-WP-41: зангилаа/under-ийн apps — доторх мөрт өвлөгдөнө
      if (!under && !str(x.label) && x.category !== undefined && (x.apps !== undefined || x.app !== undefined)) out.push(`menu «${here}»: apps — хуучин \`category:\` зангилаанд биш (label: хэлбэрээр)`);
      else nodeApps = appsCheck(x, inh, here, out);
      // P-WP-27 (A1-3/A2-6): зангилааны апп/үүргийн зорилт — `targets: [{app|apps, roles, screen|table|page|report|url}]` (under зангилаанд ч)
      if (x.targets !== undefined) {
        if (!Array.isArray(x.targets)) out.push(`menu «${here}»: targets массив байх ёстой`);
        else for (const t of x.targets) {
          const tk = t && typeof t === 'object' && !Array.isArray(t) ? targets(t) : [];
          const apps = t && typeof t === 'object' ? [t.app, ...(Array.isArray(t.apps) ? t.apps : [])].filter((a) => a !== undefined) : [];
          if (tk.length !== 1) out.push(`menu «${here}»: targets — мөр бүрт screen | table | page | report | url | platform-ийн яг нэг нь`);
          else if (tk[0] === 'url' && !urlOk(str(t.url))) out.push(`menu «${here}»: url — http(s)://… эсвэл '/'-ээр эхэлсэн дотоод зам ('//', '\\', ':' хориотой)`);
          else if (leafExtra(t, here)) out.push(leafExtra(t, here));
          else if (!apps.length && !(Array.isArray(t.roles) && t.roles.length)) out.push(`menu «${here}»: targets — app/apps эсвэл roles заавал (анхдагч зорилт — зангилааны өөрийнх)`);
          else if (apps.some((a) => !/^[a-z0-9-]+$/.test(str(a)))) out.push(`menu «${here}»: targets — app id латин [a-z0-9-]`);
          else if (nodeApps.length && apps.length && !appsMeet(nodeApps, apps.map(str)).length) out.push(`menu «${here}»: targets apps — зангилааны apps ${JSON.stringify(nodeApps)}-тэй огтлолцолгүй`); // P-WP-41
        }
      }
      if (!Array.isArray(x.items)) out.push(`menu «${here}»: items массив байх ёстой`);
      else out.push(...menuIssues(x.items, here, false, nodeApps));
      continue;
    }
    // P-WP-11: дээд түвшний навч (зангилаагүй) — зорилттой объект л; мөр (string) хэлбэр дээд түвшинд хориотой хэвээр
    if (root && (typeof x === 'string' || !x || typeof x !== 'object' || Array.isArray(x) || !targets(x).length)) { out.push('menu: дээд түвшний мөр зангилаа ({label|category|under, items}) эсвэл зорилттой навч ({screen|table|page|report|url|platform, label}) байх ёстой'); continue; }
    if (typeof x === 'string') continue;
    if (!x || typeof x !== 'object' || Array.isArray(x)) { out.push(`menu «${at}»: мөр буруу`); continue; }
    const ks = targets(x);
    const label = str(x.label);
    const here = `${at ? `${at} › ` : ''}${label || (ks.length === 1 ? str(x[ks[0]]) : JSON.stringify(x))}`;
    if (ks.length !== 1) out.push(`menu «${here}»: навчид screen | table | page | report | url | platform-ийн яг нэг нь заавал`);
    else if (ks[0] === 'url' && !label) out.push(`menu «${here}»: url навчид label заавал`);
    else if (ks[0] === 'url' && !urlOk(str(x.url))) out.push(`menu «${here}»: url — http(s)://… эсвэл '/'-ээр эхэлсэн дотоод зам ('//', '\\', ':' хориотой)`);
    else if (ks[0] === 'platform' && !label) out.push(`menu «${here}»: platform навчид label заавал`);
    else if (leafExtra(x, here)) out.push(leafExtra(x, here));
    else appsCheck(x, inh, here, out); // P-WP-41 (MENU-LEAFAPPS)
  }
  return out;
}
// P-WP-33 (MENU-VIEW): `view` — энэ багцын жагсаалтын дэлгэцийн харагдацын нэр (SolutionDeploy.cpp viewIssues-тэй ижил)
export function menuViewIssues(list, screens, at = '') {
  const out = [];
  if (!Array.isArray(list)) return out;
  const check = (x, here) => {
    if (!x || typeof x !== 'object' || x.view === undefined || x.screen === undefined) return;
    const id = str(x.screen), view = str(x.view);
    const sc = (screens ?? []).find((s) => s && typeof s === 'object' && str(s.id) === id);
    if (!sc) return;
    if ((sc.type ?? 'form') !== 'list') { out.push(`menu «${here}»: view — «${id}» жагсаалтын (list) дэлгэц биш`); return; }
    if (!(Array.isArray(sc.views) ? sc.views : []).some((v) => v && typeof v === 'object' && str(v.name) === view)) out.push(`menu «${here}»: view «${view}» — «${id}» дэлгэцийн views-д алга`);
  };
  for (const x of list) {
    if (!x || typeof x !== 'object' || Array.isArray(x)) continue;
    const name = x.under !== undefined ? `under:${underPath(x).join('/')}` : nodeName(x);
    const here = `${at ? `${at} › ` : ''}${name || str(x.label)}`;
    check(x, here);
    for (const t of Array.isArray(x.targets) ? x.targets : []) check(t, here);
    if (Array.isArray(x.items)) out.push(...menuViewIssues(x.items, screens, here));
  }
  return out;
}
// P-WP-40 (MENU-PLATROLES): цэсний `roles` (зангилаа, навч, targets) — known(нэр) худал бол «үүрэг олдсонгүй» (сервер — menu_skip, мөр бүх хэрэглэгчид)
export function menuRoleIssues(list, known, at = '') {
  const out = [];
  if (!Array.isArray(list)) return out;
  const check = (x, here) => { for (const r of Array.isArray(x?.roles) ? x.roles : []) if (typeof r === 'string' && !known(r)) out.push(`menu «${here}»: үүрэг «${r}» олдсонгүй (roles.csv / seed groups — энэ эсвэл төслийн өөр багц)`); };
  for (const x of list) {
    if (!x || typeof x !== 'object' || Array.isArray(x)) continue;
    const ks = MENU_TARGETS.filter((k) => k in x);
    const name = x.under !== undefined ? `under:${underPath(x).join('/')}` : nodeName(x) || str(x.label) || (ks.length === 1 ? str(x[ks[0]]) : '');
    const here = `${at ? `${at} › ` : ''}${name}`;
    check(x, here);
    for (const t of Array.isArray(x.targets) ? x.targets : []) check(t, here);
    if (Array.isArray(x.items)) out.push(...menuRoleIssues(x.items, known, here));
  }
  return out;
}
// P-WP-41: цэсний мөр/targets-ийн апп id — known(id) худал бол «апп алга» (SolutionDeploy.cpp plan menu_app-тай ижил мессеж)
export function menuAppIssues(list, known, at = '') {
  const out = [];
  if (!Array.isArray(list)) return out;
  const seen = new Set();
  for (const x of list) {
    if (!x || typeof x !== 'object' || Array.isArray(x)) continue;
    const here = `${at ? `${at} › ` : ''}${x.under !== undefined ? `under:${underPath(x).join('/')}` : str(x.label)}`;
    for (const r of [x, ...(Array.isArray(x.targets) ? x.targets : [])])
      for (const a of menuAppsOf(r)) if (typeof a === 'string' && a && !known(a) && !seen.has(`${here}|${a}`)) {
        seen.add(`${here}|${a}`);
        out.push(`menu «${here}»: апп «${a}» — apps.yaml/суусан аппуудад алга (тэр апп суутал энэ мөр аппын цэсэнд харагдахгүй)`);
      }
    if (Array.isArray(x.items)) out.push(...menuAppIssues(x.items, known, here));
  }
  return out;
}
// {name: <багцын нэр — ERD-ийн аппын ангилал>, menu: [дээд түвшний мөр]} — зам (шошгоор) байгаа эсэх
function menuHasPath(t, path) {
  if (path.length === 1 && path[0] === str(t.name)) return true;
  // P-WP-33 (MENU-HOME): дээд түвшний НАВЧ (зангилаа болж хадгалагддаг — `{url: /, label: Эхлэл}`) — шошгоор, ганц алхамтай зам
  if (path.length === 1 && (t.menu ?? []).some((x) => x && typeof x === 'object' && !Array.isArray(x) && !isNode(x) && MENU_TARGETS.some((k) => k in x) && str(x.label) === path[0])) return true;
  let level = (t.menu ?? []).filter((x) => isNode(x) && x.under === undefined);
  for (let i = 0; i < path.length; i++) {
    const n = level.find((x) => nodeName(x) === path[i]);
    if (!n) return false;
    level = (n.items ?? []).filter(isNode);
  }
  return true;
}

export function crossCheck(ctx) {
  const { files, yaml, fileOf, tables, hasTable, strict, machines, add } = ctx;

  // ---- seed/reference/defaults хүснэгт (seed_table, reference_table, defaults_table) ба хүрээ (reference_org, defaults_global)
  for (const dir of ['seed', 'reference', 'defaults']) {
    const seen = new Set();
    for (const d of dataTables(ctx, dir)) {
      if (seen.has(d.table)) continue;
      seen.add(d.table);
      if (strict && !hasTable(d.table)) { add('ref', 'error', `${dir}_table`, d.file, d.line, `${dir}: хүснэгт «${d.table}» ERD-д алга`); continue; }
      // T3b WP-J: байгууллагын хүрээтэй хүснэгтийн seed мөр — seed-д байгууллага (organisations) алга бол сервер алгасна (seed_skip)
      const tAny = tables.get(d.table) ?? ctx.foreignTables?.get(d.table);
      if (dir === 'seed' && tAny?.orgScoped && !Object.entries(yaml).some(([f, v]) => f.startsWith('seed') && Array.isArray(v?.organisations) && v.organisations.length))
        add('ref', 'error', 'seed_skip', d.file, d.line, `seed: «${d.table}» байгууллагын хүрээтэй боловч seed-д байгууллага алга`);
      const t = tables.get(d.table);
      if (!t) continue; // requires/цөмийн хүснэгтийн хүрээ сервер дээр л мэдэгдэнэ
      if (dir === 'reference' && t.orgScoped) add('ref', 'warning', 'reference_org', d.file, d.line, `reference: «${d.table}» байгууллагын хүрээтэй — системийн лавлах нь глобал (\`Note: 'orgScoped: false'\`) хүснэгтэд; байгууллага бүрийн анхны өгөгдлийг defaults/-д`);
      if (dir === 'defaults' && !t.orgScoped) add('ref', 'warning', 'defaults_global', d.file, d.line, `defaults: «${d.table}» глобал (\`orgScoped: false\`) хүснэгт — байгууллагад хуулах зүйлгүй; системийн лавлахыг reference/-д`);
    }
  }

  // ---- PLAN16 A22: хүлээгдэж буй ачаалал (manifest capacity)
  for (const x of checkCapacity(ctx.manifest?.capacity, { hasTable: (t) => hasTable(t) || !!ctx.foreignTables?.has(t) || !strict,
    transitionsOf: (t) => (tables.has(t) ? machines.filter((m) => m.table === t).flatMap((m) => m.transitions.map((y) => str(y.caption))) : null) })) add('ref', 'error', x.code, 'manifest.yaml', 0, x.message);

  // ---- PLAN16 A26: хадгалах хугацаа (jobs.yaml retention)
  const jobFile = fileOf('jobs', 'jobs.yaml');
  for (const r of asList(yaml[jobFile]?.retention)) {
    const t = tables.get(str(r?.table)), bad = (m) => add('ref', 'error', 'retention_ref', jobFile, 0, `retention «${str(r?.table)}»: ${m}`);
    if (!t) { if (strict && !hasTable(str(r?.table))) bad('хүснэгт ERD-д алга'); continue; }
    if (r.history === undefined && !r.records) bad('`history` эсвэл `records` заавал');
    if (r.records) {
      const c = t.columns.find((x) => x.name === str(r.records.date));
      if (!c || !/^(date|timestamp)/.test(c.type)) bad(`«${str(r.records.date)}» — огнооны багана биш`);
      const sts = new Set(machines.filter((m) => m.table === str(r.table)).flatMap((m) => m.states.map((s) => str(s.caption ?? s.name))));
      for (const s of asList(r.records.states)) if (!sts.has(str(s))) bad(`төлөв «${str(s)}» алга`);
    }
  }

  // ---- төлөвийн багана enum байж болохгүй: платформ төлөвийн КОД хадгалдаг тул enum-ийн нэрийн жагсаалт бичилт бүрийг унагана
  for (const m of machines) {
    const c = tables.get(m.table)?.columns.find((x) => x.name === m.column);
    if (c?.type === 'enum') add('ref', 'error', 'state_enum', fileOf('erd', 'erd.dbml') ?? 'erd.dbml', c.line ?? 0, `«${m.table}.${m.column}» — төлөвийн машины багана enum байж болохгүй; \`text(30)\` болго (утгыг states.mmd тодорхойлно)`);
  }

  // ---- PLAN16 A24: төхөөрөмжийн дугаарын муж — зөвхөн алгасалт зөвшөөрсөн, үүсгэхэд олгодог дугаарлалттай хүснэгтэд
  const offFile = fileOf('screens', 'screens.yaml'), offNum = fileOf('numbering', 'numbering.yaml');
  for (const s of asList(yaml[offFile]?.screens)) if (s?.offline?.numbers) {
    const own = asList(yaml[offNum]?.rules).filter((r) => r?.table === s.table && (r.when ?? 'create') === 'create');
    if (!own.some((r) => r.gaps === true)) add('ref', 'error', 'offline_numbers', offFile, 0, `offline.numbers: «${s.table}»-д numbering.yaml-ийн \`gaps: true\` дүрэм хэрэгтэй — урьдчилан олгосон ч ашиглаагүй дугаар алгасагдана`);
  }

  // ---- PLAN16 A6: үл нийцэх эрх (manifest permissions.conflicts) — SolutionDeploy.cpp §6b-тэй ижил
  const DUTY_OPS = new Set(['харах', 'үүсгэх', 'өөрчлөх', 'устгах', 'read', 'create', 'update', 'delete']);
  const dutyFile = Object.keys(files).find((f) => /(^|\/)manifest\.ya?ml$/i.test(f)) ?? 'manifest.yaml';
  const dutySeen = new Set();
  for (const d of asList(ctx.manifest?.permissions?.conflicts)) {
    if (!d || typeof d !== 'object') continue;
    const name = str(d.name), bad = (code, m) => add('ref', 'error', code, dutyFile, 0, `permissions.conflicts «${name}»: ${m}`);
    if (!name || dutySeen.has(name)) bad('duty_name', name ? 'нэр давхардсан' : '`name` заавал');
    dutySeen.add(name);
    if (!Array.isArray(d.between) || d.between.length !== 2) { bad('duty_between', '`between` нь яг хоёр тал'); continue; }
    for (const a of d.between.flat()) {
      const m = /^(.+): (.+)$/.exec(str(a));
      if (!m) { bad('duty_atom', `«${str(a)}» — «Хүснэгт: харах|үүсгэх|өөрчлөх|устгах|<Шилжилт>» хэлбэртэй бичнэ`); continue; }
      const tbl = m[1].trim(), op = m[2].trim();
      if (!hasTable(tbl) && !ctx.foreignTables?.has(tbl)) { if (strict) bad('duty_table', `хүснэгт «${tbl}» ERD-д алга`); continue; }
      if (DUTY_OPS.has(op)) continue;
      const own = machines.filter((x) => x.table === tbl);
      if ((own.length || tables.has(tbl)) && !own.some((x) => x.transitions.some((t) => str(t.caption) === op))) bad('duty_transition', `«${tbl}»-ийн шилжилт «${op}» states.mmd-д алга`);
    }
  }

  // ---- lookup_like (анхааруулга, ≤ 50): лавлах шиг нэртэй text/integer багана — ref/enum/state биш
  const erdFile = fileOf('erd', 'erd.dbml');
  if (erdFile) {
    const stateCols = new Set(machines.map((m) => `${m.table}.${m.column}`));
    let n = 0;
    for (const [tn, t] of tables) for (const c of t.columns) {
      if (c.pk || c.name.toLowerCase() === 'id') continue;
      let type = c.type;
      if (c.ref) {
        const target = tables.get(c.ref.table);
        const logical = c.ref.column && c.ref.column.toLowerCase() !== 'id' && !(target?.columns.some((x) => x.name === c.ref.column && x.pk));
        if (!logical) continue; // FK
        if (!type) type = 'text';
      }
      if ((type !== 'text' && type !== 'integer') || stateCols.has(`${tn}.${c.name}`) || (c.tags ?? []).some((g) => g.tag === 'enum' || g.tag === 'state')) continue;
      if (!hasWord(c.name)) continue;
      if (++n <= 50) add('ref', 'warning', 'lookup_like', erdFile, c.line, `«${tn}.${c.name}» нь лавлах утга шиг боловч ${type === 'text' ? 'текст' : 'тоо'} — хэрэглэгч утгыг гараар бичнэ. Лавлах хүснэгт рүү \`ref:\` (хамааралтай бол \`filter:\`) эсвэл \`enum(…)\` болгоно уу`);
    }
  }

  // ---- WP-T: computed-д user.* — мөрт хадгалагдах тооцоо хэрэглэгчээс хамаарахгүй (SolutionDeploy.cpp annotationSpec, annotation_skip)
  if (erdFile) for (const [, t] of tables) for (const c of t.columns) for (const g of c.tags ?? []) {
    if (g.tag !== 'computed') continue;
    const v = String(g.value ?? '').trim();
    if (/^calc\s/.test(v)) continue;
    const bare = v.replace(/'[^']*'|"[^"]*"/g, ' ');
    if (/(^|[^\p{L}\p{N}_.])user\./u.test(bare)) add('ref', 'error', 'annotation_skip', erdFile, c.line, `computed: «${v}» — user.* (хэрэглэгчийн утга) мөрт хадгалагдах тооцоонд хэрэглэгдэхгүй (дахин бодоход хэрэглэгч алга) — \`default:\` ашиглана уу`);
  }

  // ---- баримтын загвар (document_table, document_paper)
  const docList = asList(ctx.listed.documents).filter((f) => typeof f === 'string' && files[f] !== undefined);
  const docs = docList.length ? docList : Object.keys(files).filter((f) => /\.html$/i.test(f)).sort();
  const PAPERS = new Set(['A3', 'A4', 'A5', 'A6', 'Letter', '80mm', '58mm']);
  for (const f of docs) {
    const html = files[f];
    const name = documentName(html, f);
    let tbl = htmlMeta(html, 'table');
    if (!tbl) for (const m of machines) for (const tr of m.transitions) for (const a of tr.actions ?? []) if (a.name === 'generateDocument' && str(a.arg) === name) tbl = m.table;
    if (!tbl) {
      let best = 0;
      for (const [tn, t] of tables) {
        let hit = 0;
        for (const c of t.columns) if (html.includes(`{{${c.name}`) || html.includes(`"${c.name}"`)) hit++;
        if (hit > best) { best = hit; tbl = tn; }
      }
    }
    if (!tbl || (strict && !hasTable(tbl))) add('ref', 'error', 'document_table', f, 1, `Баримт «${name}»: хүснэгт тодорхойгүй`);
    const paper = htmlMeta(html, 'paper'), orient = htmlMeta(html, 'orientation');
    if (paper && !PAPERS.has(paper)) add('ref', 'error', 'document_paper', f, 1, `Баримт «${name}»: paper «${paper}» — A3 | A4 | A5 | A6 | Letter | 80mm | 58mm`);
    if (orient && orient !== 'portrait' && orient !== 'landscape') add('ref', 'error', 'document_paper', f, 1, `Баримт «${name}»: orientation «${orient}» — portrait | landscape`);
    for (const [code, msg] of docTemplateIssues(html)) add('ref', 'error', code, f, 1, `Баримт «${name}»: ${msg}`); // T3b WP-P
    if (strict) for (const pd of docParams(html).params) if (pd.type === 'ref' && !hasTable(pd.table)) add('ref', 'error', 'document_param', f, 1, `Баримт «${name}»: параметр «${pd.name}» data-table «${pd.table}» ERD-д алга`);
  }

  // ---- states.mmd generate(<нэр>) → generators.yaml (transition_generator; суусан генератор сервер дээр л мэдэгдэнэ — requires-гүй үед)
  const genFile = fileOf('generators', 'generators.yaml');
  const gens = new Set(asList(yaml[genFile]?.generators).map((g) => str(g?.name)).filter(Boolean));
  if (!ctx.required.length) for (const m of machines) for (const tr of m.transitions) for (const a of tr.actions ?? []) {
    if (a.name !== 'generate' || gens.has(str(a.arg))) continue;
    add('ref', 'warning', 'transition_generator', fileOf('states', 'states.mmd'), a.line ?? tr.line, `states.mmd «${m.table}» «${tr.caption}»: generate(${str(a.arg)}) — генератор (generators.yaml) алга`);
  }

  // ---- T4: states.mmd call(<нэр>) — integrations.yaml outbound (энэ эсвэл төслийн өөр багц — сервер ST1971.ST197115-аас, relinkOutboundCallers) эсвэл
  // ерөнхий `call(<endpoint> /<зам>)`. Зайтай боловч `/`-гүй нэр (outbound-ийн хэлбэр) аль ч багцад олдохгүй бол сервер «endpoint бүртгэлгүй» болгон
  // ерөнхий дуудлага болгож хөрвүүлнэ (ажиллахгүй) — transition_call.
  const igFile0 = fileOf('integrations', 'integrations.yaml');
  const outs = new Set([...(ctx.projectOutbounds ?? []), ...asList(yaml[igFile0]?.outbound).map((o) => str(o?.name).trim()).filter(Boolean)]);
  for (const m of machines) for (const tr of m.transitions) for (const a of tr.actions ?? []) {
    if (a.name !== 'call') continue;
    const x = str(a.arg).trim(), sp = x.indexOf(' ');
    if (outs.has(x) || sp < 0 || x.slice(sp + 1).trim().startsWith('/')) continue;
    add('ref', 'warning', 'transition_call', fileOf('states', 'states.mmd'), a.line ?? tr.line, `states.mmd «${m.table}» «${tr.caption}»: call(${x}) — outbound (integrations.yaml, энэ эсвэл төслийн багц) алга; ерөнхий дуудлага бол call(<endpoint> /<зам>)`);
  }

  // ---- reports.yaml эх (report_table, report_ledger, report_layout)
  const repFile = fileOf('reports', 'reports.yaml');
  const reportSrc = new Map();
  const ledFile = fileOf('ledgers', 'ledgers.yaml');
  const ledgerSrc = (ln) => asList(yaml[ledFile]?.ledgers).find((l) => str(l?.name) === ln && asList(l?.sources).length)?.sources[0]?.table ?? '';
  for (const r of asList(yaml[repFile]?.reports)) {
    if (!r || typeof r !== 'object') continue;
    const name = str(r.name);
    let src = str(r.source);
    let unresolvedLedger = false;
    if (!src && r.balance && typeof r.balance === 'object') {
      const ln = str(r.balance.ledger);
      src = str(ledgerSrc(ln));
      if (!src) { if (ctx.required.length) unresolvedLedger = true; else add('ref', 'error', 'report_ledger', repFile, 0, `reports.yaml: «${name}» ledger «${ln}» (ledgers.yaml) алга`); }
    }
    if (!src && !unresolvedLedger && r.layout && typeof r.layout === 'object') {
      for (const row of asList(r.layout.rows)) if (!src && typeof row?.each === 'string' && hasTable(row.each)) src = row.each;
      const txt = JSON.stringify(r.layout);
      const lm = /(?:balance|change)\(\s*([^,()]+?)\s*,/.exec(txt);
      if (!src && lm) { src = str(ledgerSrc(lm[1].trim())); if (!src && ctx.required.length) unresolvedLedger = true; }
      const tm = /(?:sumof|countof|avgof|minof|maxof)\(\s*([^,()]+?)\s*[,)]/.exec(txt);
      if (!src && !unresolvedLedger && tm) src = tm[1].trim();
      if (!src && !unresolvedLedger) add('ref', 'error', 'report_layout', repFile, 0, `reports.yaml: «${name}» layout — эх тодорхойгүй (\`source:\` заана уу)`);
    }
    if (unresolvedLedger) continue;
    if (src && hasTable(src)) reportSrc.set(r, src); // T3b WP-J: layout хөрвүүлэлт (серверт r.table шийдэгдсэн тайланд л)
    if (!src ? true : strict && !hasTable(src)) add('ref', 'error', 'report_table', repFile, 0, `reports.yaml: «${name}» эх хүснэгт «${src}» ERD-д алга`);
    // T3 WP-D G-T3-20: `join: [{table, on: "<Багана> == <Хүснэгт|as>.<Багана>", type, as}]` (серверийн report_join)
    for (const part of [r, ...asList(r.union).filter((u) => u && typeof u === 'object')]) for (const jn of asList(part.join)) {
      if (!jn || typeof jn !== 'object') continue;
      const jt = str(jn.table), as = str(jn.as ?? jt), on = str(jn.on), ty = jn.type === undefined ? 'left' : str(jn.type);
      let why = '';
      if (strict && !hasTable(jt)) why = `хүснэгт «${jt}» ERD-д алга`;
      else if (!['inner', 'left', 'full'].includes(ty)) why = 'type: inner | left | full';
      else {
        const eq = on.indexOf('==');
        const undate = (x) => { const dm = /^date\(\s*(.+?)\s*\)$/.exec(x); return dm ? dm[1].trim() : x; }; // T3b WP-O: date(<Багана>) аль ч талд
        const rhs = eq < 0 ? '' : undate(on.slice(eq + 2).trim());
        if (eq < 0 || !undate(on.slice(0, eq).trim()) || !rhs.startsWith(`${as}.`) || !rhs.slice(as.length + 1).trim()) why = `on: "<эх хүснэгтийн багана> == ${as}.<Багана>" хэлбэртэй байх ёстой (${on})`;
      }
      if (why) add('ref', 'error', 'report_join', repFile, 0, `reports.yaml: «${name}» join «${jt}»: ${why}`);
    }
  }

  // ---- T3 WP-E (G-T3-11): api.yaml — серверийн api_name/api_dup/api_source/api_field/api_transition/api_lines/api_report (SolutionDeploy.cpp 7e)
  const apiFile = fileOf('api', 'api.yaml');
  if (apiFile && yaml[apiFile] && typeof yaml[apiFile] === 'object') {
    const ad = yaml[apiFile];
    const defVer = typeof ad.version === 'string' ? ad.version.trim() : 'v1';
    const reports = new Set(asList(yaml[fileOf('reports', 'reports.yaml')]?.reports).map((r) => str(r?.name)));
    const cols = (t) => new Set((tables.get(t)?.columns ?? []).map((c) => c.name));
    const normFields = (f) => (Array.isArray(f) ? f.map((x) => ({ name: str(x), column: str(x) })) : f && typeof f === 'object' ? Object.entries(f).map(([k, v]) => ({ name: k, column: str(typeof v === 'object' && v ? v.column : v) })) : []);
    const seenNV = new Set(), seenVP = new Set();
    for (const a of asList(ad.apis)) {
      if (!a || typeof a !== 'object') continue;
      const name = str(a.name), ver = typeof a.version === 'string' ? a.version.trim() : defVer, path = typeof a.path === 'string' ? a.path.trim() : name;
      const bad = (code, msg) => add('ref', 'error', code, apiFile, 0, `api.yaml «${name}» ${ver}: ${msg}`);
      if (!/^[a-z][a-z0-9_-]{0,99}$/.test(name)) bad('api_name', '`name` — латин жижиг үсэг, тоо, _ - (эрхийн объект api:<нэр>, OAuth scope)');
      if (!/^[a-z0-9][a-z0-9_-]*(\/[a-z0-9][a-z0-9_-]*)*$/.test(path)) bad('api_path', '`path` — a-z0-9_- хэсгүүд «/»-ээр');
      if (seenNV.has(`${name}@${ver}`)) bad('api_dup', 'ижил нэр × хувилбар давхардсан');
      if (seenVP.has(`${ver}/${path}`)) bad('api_dup', 'ижил хувилбар × зам давхардсан');
      seenNV.add(`${name}@${ver}`); seenVP.add(`${ver}/${path}`);
      const isTable = a.table !== undefined, isReport = a.report !== undefined;
      if (isTable === isReport) bad('api_source', '`table` эсвэл `report`-ийн яг нэг нь');
      if (isTable) {
        const tbl = str(a.table), fields = normFields(a.fields);
        if (!fields.length) bad('api_field', '`fields` заавал (ил гаргах талбар — secure by default)');
        if (strict && !hasTable(tbl)) { bad('api_table', `хүснэгт «${tbl}» ERD-д алга`); continue; }
        if (tables.has(tbl)) for (const f of fields) if (!cols(tbl).has(f.column)) bad('api_field', `«${tbl}»-д «${f.column}» багана алга`);
        const aliases = new Set(fields.map((f) => f.name));
        for (const s of asList(a.sort)) { const sn = str(s).replace(/^-/, ''); if (!aliases.has(sn)) bad('api_field', `sort: талбар «${sn}» fields-д алга`); }
        const trs = new Set(machines.filter((m) => m.table === tbl).flatMap((m) => m.transitions.map((t) => str(t.caption))));
        if (machines.some((m) => m.table === tbl)) for (const t of asList(a.transitions)) if (!trs.has(str(t))) bad('api_transition', `шилжилт «${str(t)}» «${tbl}»-ийн машинд алга`);
        if (a.lines && typeof a.lines === 'object') for (const [ln, l] of Object.entries(a.lines)) {
          const ct = str(l?.table);
          if (strict && !hasTable(ct)) { bad('api_lines', `lines.${ln}: хүснэгт «${ct}» алга`); continue; }
          if (aliases.has(ln) || ln === 'id') bad('api_lines', `lines.${ln}: талбарын нэртэй давхцав`);
          const lf = normFields(l?.fields);
          if (!lf.length) bad('api_lines', `lines.${ln}.fields заавал`);
          if (tables.has(ct)) for (const f of lf) if (!cols(ct).has(f.column)) bad('api_field', `lines.${ln}: «${ct}»-д «${f.column}» багана алга`);
        }
      }
      if (isReport && strict && !reports.has(str(a.report))) bad('api_report', `тайлан «${str(a.report)}» reports.yaml-д алга`);
      // T3b WP-J: серверийн api_option (тайлангийн нөөц зөвхөн GET), api_filter (X0 задлалт; member()/in (…) серверт өргөтгөгддөг тул алгасна)
      if (isReport && !isTable) for (const k of ['operations', 'transitions', 'lines', 'filter', 'sort']) if (a[k] !== undefined) bad('api_option', `тайлангийн нөөцөд \`${k}\` хамаарахгүй (зөвхөн GET)`);
      const af = str(a.filter);
      if (isTable && af && !/member\s*\(|\bin\s*\(/.test(af) && !x0Parses(af)) bad('api_filter', `filter (X0) задлагдсангүй: ${af}`);
    }
  }

  // ---- T3b WP-J (integration G-18): integrations.yaml outbound `success`/`error` — X0 задлалт (серверийн outbound_expr)
  const igFile = fileOf('integrations', 'integrations.yaml');
  for (const o of asList(yaml[igFile]?.outbound)) {
    if (!o || typeof o !== 'object') continue;
    for (const k of ['success', 'error']) if (typeof o[k] === 'string' && !namedParses(o[k]))
      add('ref', 'error', 'outbound_expr', igFile, 0, `integrations.yaml outbound «${str(o.name)}»: ${k} «${o[k]}» — X0 задлагдсангүй`);
    // T3b WP-R (N-18): each/where (хүү мөр бүрт дуудлага), path-ийн ${X0}, headers-ийн {{X0}} — серверийн outbound_each/outbound_expr
    const pre = `integrations.yaml outbound «${str(o.name)}»: `;
    if (o.each !== undefined && (typeof o.each !== 'string' || (strict && !hasTable(o.each)))) add('ref', 'error', 'outbound_each', igFile, 0, `${pre}each «${str(o.each)}» — хүснэгт ERD-д алга`);
    if (o.where !== undefined && o.each === undefined) add('ref', 'error', 'outbound_each', igFile, 0, `${pre}where нь зөвхөн each-тэй`);
    if (o.where !== undefined && (typeof o.where !== 'string' || !namedParses(o.where))) add('ref', 'error', 'outbound_expr', igFile, 0, `${pre}where — X0 задлагдсангүй`);
    if (o.each !== undefined && o.response && typeof o.response === 'object' && o.response.children !== undefined) add('ref', 'error', 'outbound_each', igFile, 0, `${pre}response.children нь each-тэй хамт хэрэглэгдэхгүй`);
    for (const m of String(o.path ?? '').matchAll(/\$\{([^}]*)(\}|$)/g)) if (!m[2] || !namedParses(m[1])) { add('ref', 'error', 'outbound_expr', igFile, 0, `${pre}path «${o.path}» — \${…} X0 задлагдсангүй`); break; }
    for (const [hn, hv] of Object.entries(o.headers && typeof o.headers === 'object' ? o.headers : {}))
      for (const m of String(hv ?? '').matchAll(/\{\{([\s\S]*?)(\}\}|$)/g)) if (!m[2] || !x0Parses(m[1])) { add('ref', 'error', 'outbound_expr', igFile, 0, `${pre}headers «${hn}» — {{…}} X0 задлагдсангүй`); break; }
  }
  // ---- T3b WP-R (N-18): inbound `when`, `lookups` — серверийн hook_when/hook_lookup
  const reservedAs = new Set(['payload', 'query', 'path', 'headers', 'now', 'today', 'lookup', 'record', 'id', 'status', 'error', 'secret', 'user', 'endpoint', 'org', 'skipped']);
  for (const h of asList(yaml[igFile]?.inbound)) {
    if (!h || typeof h !== 'object') continue;
    const pre = `integrations.yaml «${str(h.name)}»: `;
    if (h.when !== undefined && (typeof h.when !== 'string' || !x0Parses(h.when))) add('ref', 'error', 'hook_when', igFile, 0, `${pre}when X0 задлагдсангүй`);
    if (h.lookups === undefined) continue;
    if (!Array.isArray(h.lookups)) { add('ref', 'error', 'hook_lookup', igFile, 0, `${pre}lookups: [{as, table, where, required}] массив`); continue; }
    const seen = new Set();
    for (const l of h.lookups) {
      const as = str(l?.as);
      if (!/^[A-Za-z_][A-Za-z0-9_]{0,39}$/.test(as) || reservedAs.has(as) || seen.has(as)) add('ref', 'error', 'hook_lookup', igFile, 0, `${pre}lookups: \`as\` «${as}» — давтагдаагүй латин нэр (payload, query, lookup, record … нөөц нэр биш)`);
      seen.add(as);
      const w = l?.where;
      if (!l || typeof l !== 'object' || (strict && !hasTable(str(l.table))) || !str(l.table) || !w || typeof w !== 'object' || Array.isArray(w) || !Object.keys(w).length)
        add('ref', 'error', 'hook_lookup', igFile, 0, `${pre}lookups «${as}»: {as, table: <ERD-ийн хүснэгт>, where: {<Багана>: <X0>}} заавал`);
      else for (const [k, v] of Object.entries(w)) if (typeof v !== 'string' || !x0Parses(v)) add('ref', 'error', 'hook_lookup', igFile, 0, `${pre}lookups «${as}».where «${k}» X0 задлагдсангүй`);
    }
  }

  // ---- T3 WP-D G-T3-19: generators.yaml `type: refs` (table заавал) ба `from: param.<Нэр>` (refs параметр) — серверийн generator_param
  for (const g of asList(yaml[genFile]?.generators)) {
    if (!g || typeof g !== 'object') continue;
    const name = str(g.name);
    const refs = new Set();
    for (const p of asList(g.params)) {
      if (p && typeof p === 'object' && p.type === 'rows') refs.add(str(p.name)); // T3b WP-N (N-12): ledger/тайлангийн мөр
      if (!p || typeof p !== 'object' || p.type !== 'refs') continue;
      const pt = str(p.table);
      if (!pt || (strict && !hasTable(pt))) add('ref', 'error', 'generator_param', genFile, 0, `generators.yaml «${name}»: параметр «${str(p.name)}»: type refs — table (сонгох мөрийн хүснэгт) ${pt ? `«${pt}» ERD-д алга` : 'заавал'}`);
      refs.add(str(p.name));
    }
    for (const gr of [...asList(g.lines), ...(g.rows ? [g.rows] : [])]) {
      const from = typeof gr?.from === 'string' ? gr.from.trim() : '';
      if (from.startsWith('param.') && !refs.has(from.slice(6).trim())) add('ref', 'error', 'generator_param', genFile, 0, `generators.yaml «${name}»: from: ${from} — \`type: refs\` эсвэл \`type: rows\` параметр алга (сонгосон мөрүүдийн эх)`);
    }
  }

  // ---- T3b WP-J (N-01): plan-ийн generator_name/generator_table/generator_body, metric_value ба apply үеийн хөрвүүлэлт
  //      (generator_compile, metric_compile, metric_notify, report_compile) — серверийн DeployCalc.inc-тэй ижил мессеж (compile.mjs)
  const blockedGen = new Set(), seenGen = new Set();
  for (const g of asList(yaml[genFile]?.generators)) {
    if (!g || typeof g !== 'object') continue;
    const name = str(g.name);
    const bad = (code, msg) => { blockedGen.add(g); add('ref', 'error', code, genFile, 0, `generators.yaml «${name}»: ${msg}`); };
    if (!name) { blockedGen.add(g); add('ref', 'error', 'generator_name', genFile, 0, 'generators.yaml: `name` заавал'); continue; }
    if (seenGen.has(name)) bad('generator_name', 'нэр давхардсан');
    seenGen.add(name);
    for (const t of ['target', 'on']) if (g[t] !== undefined && strict && !hasTable(str(g[t]))) bad('generator_table', `${t}: хүснэгт «${str(g[t])}» ERD-д алга`);
    if (g.lines === undefined && g.rows === undefined && g.update === undefined && g.delete === undefined && !(g.target !== undefined && g.header !== undefined) && g.require === undefined) bad('generator_body', 'lines, rows, update, delete, target + header эсвэл require заавал');
    // T3b WP-M (N-14): үйл явдлын генератор — trigger.table ERD-д (requires-ийн дагуу доод багцынх ч); plan info generator_trigger (далд зан төлөв ил)
    if (g.trigger !== undefined) {
      const tt = str(g.trigger?.table);
      if (!tt || (strict && !hasTable(tt))) bad('generator_table', `trigger.table: хүснэгт «${tt}» ERD-д алга`);
      else add('ref', 'info', 'generator_trigger', genFile, 0, `generators.yaml «${name}»: «${tt}»-ийн үйл явдалд (${[].concat(g.trigger.on ?? []).join(', ')}${g.trigger.transitions ? ` (${[].concat(g.trigger.transitions).join(', ')})` : ''}) өлгөгдсөн — бичилттэй нэг transaction-д${g.require !== undefined ? ', шаардлага биелэхгүй бол бичилт буцна' : ''}`);
    }
    for (const p of asList(g.params)) if (p && typeof p === 'object' && p.type === 'refs' && (!str(p.table) || (strict && !hasTable(str(p.table))))) blockedGen.add(g);
    for (const gr of [...asList(g.lines), ...(g.rows ? [g.rows] : [])]) if (typeof gr?.from === 'string' && gr.from.trim().startsWith('param.')) {
      const pn = gr.from.trim().slice(6).trim();
      if (!asList(g.params).some((p) => (p?.type === 'refs' || p?.type === 'rows') && str(p.name) === pn)) blockedGen.add(g); // P-WP-32: rows параметр ч (өмнө нь rows-оос эхтэй генератор шалгагдалгүй алгасагддаг байв)
    }
  }
  const metFile = fileOf('metrics', 'metrics.yaml');
  const seenMet = new Set(), okMetrics = [];
  for (const m of asList(yaml[metFile]?.metrics)) {
    if (!m || typeof m !== 'object') continue;
    const name = str(m.name);
    if (!name) { add('ref', 'error', 'metric_name', metFile, 0, 'metrics.yaml: `name` заавал'); continue; }
    if (seenMet.has(name)) { add('ref', 'error', 'metric_name', metFile, 0, `metrics.yaml «${name}»: нэр давхардсан`); continue; }
    seenMet.add(name);
    if (!str(m.value)) { add('ref', 'error', 'metric_value', metFile, 0, `metrics.yaml «${name}»: \`value\` (илэрхийлэл) заавал`); continue; }
    okMetrics.push(m);
  }
  // PLAN16 A20: templates.yaml — слотын лавлагаа, биетийн `$слот`
  const tplFile = fileOf('templates', 'templates.yaml'), seenTpl = new Set();
  for (const t of asList(yaml[tplFile]?.templates)) {
    if (!t || typeof t !== 'object') continue;
    const id = `${str(t.id)}@${t.version}`, bad = (m) => add('ref', 'error', 'template_slot', tplFile, 0, `templates.yaml «${id}»: ${m}`);
    if (seenTpl.has(id)) bad('ижил id, хувилбар давхардсан');
    seenTpl.add(id);
    const slots = new Map();
    for (const s of asList(t.slots)) {
      if (!s || typeof s !== 'object') continue;
      if (slots.has(str(s.slot))) bad(`слот «${str(s.slot)}» давхардсан`);
      for (const k of ['parent', 'of']) if (s[k] && !slots.has(str(s[k]))) bad(`слот «${str(s.slot)}»: ${k} «${str(s[k])}» — өмнө нь зарласан слот байх ёстой`);
      for (const w of asList(s.without)) if (!slots.has(str(w))) bad(`слот «${str(s.slot)}»: without «${str(w)}» — өмнө нь зарласан слот байх ёстой`);
      if (['column', 'columns'].includes(str(s.kind)) && !s.of) bad(`слот «${str(s.slot)}»: \`of\` (хүснэгтийн слот) заавал`);
      slots.set(str(s.slot), s);
    }
    if (!asList(t.screens).length && !asList(t.blocks).length) bad('`screens` эсвэл `blocks` заавал');
    const walk = (n) => {
      if (typeof n === 'string') { for (const m of n.matchAll(/^\$([A-Za-z]\w*)$|\$\{(\w+)(?:\.slug)?\}/g)) { const k = m[1] ?? m[2]; if (k !== 'item' && !slots.has(k)) bad(`«$${k}» — ийм слот алга`); } return; }
      if (Array.isArray(n)) { n.forEach(walk); return; }
      if (n && typeof n === 'object') for (const [k, v] of Object.entries(n)) { if (['$if', '$unless', '$each', '$map'].includes(k)) { if (!slots.has(str(v))) bad(`${k}: «${str(v)}» — ийм слот алга`); } else walk(v); }
    };
    walk(t.screens); walk(t.blocks); walk(t.menu);
  }
  // PLAN16 A8: imports.yaml — алхмын хүснэгт, багана, таних/тулгах багана (DeployCalc.inc imports()-тай ижил)
  const impFile = fileOf('imports', 'imports.yaml'), seenImp = new Set();
  for (const g of asList(yaml[impFile]?.imports)) {
    if (!g || typeof g !== 'object') continue;
    const name = str(g.name), bad = (code, m) => add('ref', 'error', code, impFile, 0, `imports.yaml «${name}»: ${m}`);
    if (!name || seenImp.has(name)) bad('import_name', name ? 'нэр давхардсан' : '`name` заавал');
    seenImp.add(name);
    const seenStep = new Set();
    for (const s of asList(g.steps)) {
      if (!s || typeof s !== 'object') continue;
      const sn = str(s.name), cols = s.columns && typeof s.columns === 'object' ? s.columns : {};
      if (!sn || seenStep.has(sn)) bad('import_step', 'алхмын `name` заавал, давхардахгүй');
      seenStep.add(sn);
      const t = tables.get(str(s.table)) ?? ctx.foreignTables?.get(str(s.table));
      if (!t) { if (strict) bad('import_table', `алхам «${sn}»: хүснэгт «${str(s.table)}» ERD-д алга`); continue; }
      for (const [c, v] of Object.entries(cols)) {
        if (Array.isArray(t.columns) && !t.columns.some((x) => x.name === c)) bad('import_column', `алхам «${sn}»: «${str(s.table)}»-д «${c}» багана алга`);
        if (machines.some((m) => m.table === str(s.table) && m.column === c)) bad('import_column', `алхам «${sn}»: «${c}» төлөв — бичлэг анхны төлвөөр үүснэ`);
        if (v && typeof v === 'object' && (v.from !== undefined) === (v.value !== undefined)) bad('import_column', `алхам «${sn}» «${c}»: \`from\` эсвэл \`value\` — яг нэг нь`);
      }
      for (const k of ['match', 'sum']) for (const c of asList(s[k])) if (!(str(c) in cols)) bad('import_column', `алхам «${sn}» ${k}: «${str(c)}» нь columns-д байх ёстой`);
      if (s.onMatch && s.onMatch !== 'error' && !asList(s.match).length) bad('import_step', `алхам «${sn}»: onMatch-д \`match\` заавал`);
      if (g.distribute) for (const x of asList(yaml[fileOf('generators', 'generators.yaml')]?.generators)) // A28: багцаар идэвхждэг — мөр бүрийн үйл явдал гарахгүй
        if (str(x?.trigger?.table) === str(s.table)) add('ref', 'warning', 'import_distribute', impFile, 0, `imports.yaml «${name}»: «${str(s.table)}»-ийн үйл явдлын генератор «${str(x.name)}» түгээлт идэвхжихэд ажиллахгүй`);
    }
  }
  if (!strict) return;
  const all = new Map([...(ctx.foreignTables ?? new Map()), ...tables]);
  const own = new Set(tables.keys());
  // ledger-ийн plan алдаа эхэлж: хаагдсан ledger үүсэхгүй — түүнийг лавласан генератор/үзүүлэлт серверт «ledger алга» болно
  const ledErrs = ledgerErrors(makeSchema(all, new Map()), yaml[ledFile], own, ledgerInfos(ctx.foreignLedgers ?? []));
  const ownLedgers = ledgerInfos([yaml[ledFile]]);
  for (const n of ledErrs.blocked) ownLedgers.delete(n);
  const S = makeSchema(all, new Map([...ledgerInfos(ctx.foreignLedgers ?? []), ...ownLedgers]));
  // T3b WP-L: context.yaml (энэ багц + requires) — генераторын user.<контекст>[.<Багана>], params default: user.<Нэр>
  const contexts = new Map();
  for (const d of [...(ctx.foreignContexts ?? []), yaml[fileOf('context', 'context.yaml')]]) for (const x of asList(d?.context)) {
    const nm = str(x?.name);
    if (nm && !contexts.has(nm)) contexts.set(nm, str(x?.table));
  }
  for (const g of asList(yaml[genFile]?.generators)) {
    if (!g || typeof g !== 'object' || blockedGen.has(g)) continue;
    const e = generatorError(S, g, all, contexts);
    if (e) add('ref', 'error', 'generator_compile', genFile, 0, `generators.yaml «${str(g.name)}»: ${e}`);
  }
  for (const x of metricErrors(S, okMetrics)) add('ref', 'error', x.code, metFile, 0, x.message);
  for (const r of asList(yaml[repFile]?.reports)) {
    if (!r || typeof r !== 'object' || !r.layout || typeof r.layout !== 'object' || !reportSrc.has(r)) continue;
    const e = layoutError(S, r);
    if (e) add('ref', 'error', 'report_compile', repFile, 0, `reports.yaml «${str(r.name)}» layout: ${e}`);
  }
  // блокуудын баганын нэр (blocks.mjs): ledgers.yaml, screens.yaml, reports.yaml
  for (const x of ledErrs) add('ref', 'error', x.code, ledFile, 0, x.message);
  for (const x of endpointErrors(yaml[igFile])) add('ref', 'error', x.code, igFile, 0, x.message);
  const scrFile = fileOf('screens', 'screens.yaml');
  const scr = yaml[scrFile]?.screens;
  const scrList = Array.isArray(scr) ? scr : scr && typeof scr === 'object' ? Object.entries(scr).map(([id, v]) => ({ id, ...v })) : [];
  // P-WP-50 (R-PDEFUSER): тайлан/хуудасны params[].default `user.<Нэр>` — code | userCode | org | orgCode | name | role | context.yaml (энэ + requires);
  // үл мэдэгдэх нэр → анхааруулга (сервер анхдагчгүй болгоно — тайлан null зан төлөвөөр)
  const userDefOk = (dv) => {
    let n = dv.trim().slice(5).trim();
    if (n.length >= 2 && n.startsWith('`') && n.endsWith('`')) n = n.slice(1, -1).trim();
    return ['code', 'userCode', 'org', 'orgCode', 'name', 'role'].includes(n) || contexts.has(n);
  };
  const userDefWarn = (file, where, p) => {
    if (!p || typeof p !== 'object' || typeof p.default !== 'string' || !p.default.trim().startsWith('user.') || userDefOk(p.default)) return;
    add('ref', 'warning', 'param_default_user', file, 0, `${where}: параметр «${str(p.name)}»-ийн анхдагч «${p.default.trim()}» — user.code | orgCode | name | role эсвэл context.yaml-ийн контекст (анхдагчгүй болно)`);
  };
  for (const r of asList(yaml[repFile]?.reports)) if (r && typeof r === 'object') for (const p of asList(r.params)) userDefWarn(repFile, `reports.yaml «${str(r.name)}»`, p);
  for (const sc of scrList) if (sc && typeof sc === 'object' && sc.type === 'page') for (const p of asList(sc.params)) userDefWarn(scrFile, `screens.yaml «${str(sc.id)}»`, p);
  // бүлгүүд (SolutionDeploy.cpp §4): roles.csv үүрэг ∪ seed groups ∪ seed хэрэглэгчийн roles ∪ states `хэн` (үүсгэх шилжилтээс бусад)
  const groups = new Set();
  const addG = (n) => { const t = str(n).toLowerCase(); if (t && t !== 'процесс' && t !== 'process') groups.add(t); };
  const rolesFile = fileOf('roles', 'roles.csv');
  if (rolesFile) for (const r of parseRoles(files[rolesFile]).roles) addG(r.role);
  for (const [f, v] of Object.entries(yaml)) if (f.startsWith('seed/') && v && typeof v === 'object') {
    for (const g of asList(v.groups)) addG(g?.name);
    for (const o of asList(v.organisations)) for (const u of asList(o?.users)) for (const x of asList(u?.roles)) addG(x);
  }
  for (const m of machines) for (const tr of m.transitions) if (!tr.create) for (const w of String(tr.who ?? '').split(',')) addG(w);
  for (const g of asList(yaml[impFile]?.imports)) for (const r of asList(g?.distribute?.approvers)) // A28
    if (!groups.has(str(r).toLowerCase())) add('ref', 'error', 'import_role', impFile, 0, `imports.yaml «${str(g.name)}»: distribute.approvers — үүрэг «${str(r)}» энэ багцад алга (roles.csv)`);
  // WP-T: `extends: <дэлгэц>` — requires-ийн багцын form дэлгэц; нэр (талбар, хүү grid, үүрэг) эзэмшигчийн хүснэгт + энэ багц + requires-ээр
  const extScreens = [], extLists = [];
  const seenExt = new Set();
  for (const e of scrList.filter((x) => x && typeof x === 'object' && x.extends !== undefined)) {
    const ref = str(e.extends);
    const bad = (code, m) => add('ref', 'error', code, scrFile, 0, `screens.yaml extends «${ref}»: ${m}`);
    if (!asList(e.tabs).length && !asList(e.sections).length && !asList(e.fields).length && !asList(e.actions).length && !asList(e.columns).length && !asList(e.filters).length) { bad('screen_extends', 'tabs, sections, fields, actions (list: columns, filters, actions)-ийн аль нэг заавал'); continue; }
    const r = ctx.resolveExtends?.(ref, scrList);
    if (!r) { if (ctx.requiresResolved) bad('screen_extends', 'дэлгэц алга (эзэмшигч багц requires-д, эхлээд суусан байх ёстой)'); continue; }
    if (r.own) { bad('screen_extends', 'энэ багцын дэлгэц — extends нь өөр (requires-ийн) багцын дэлгэцэд; өөрийнхөө дэлгэцийг шууд засна'); continue; }
    if (!r.required) { bad('screen_extends', `«${r.key}» багцын дэлгэц — тэр багц requires-д алга`); continue; }
    const otype = r.screen.type ?? 'form';
    if (otype !== 'form' && otype !== 'list') { bad('screen_extends', 'зөвхөн form ба list дэлгэцийг өргөтгөнө'); continue; }
    if (otype === 'form' && (asList(e.columns).length || asList(e.filters).length)) { bad('screen_extends', 'form дэлгэцэд columns/filters биш — tabs, sections, fields, actions'); continue; }
    if (otype === 'list' && asList(e.fields).length) { bad('screen_extends', 'list дэлгэцэд fields биш — columns, filters, actions, tree, back'); continue; } // P-WP-51
    const id = str(r.screen.id);
    if (seenExt.has(id)) { bad('screen_extends', 'нэг дэлгэцийг багц нэг л удаа өргөтгөнө (нэг мөрт нэгтгэнэ үү)'); continue; }
    seenExt.add(id);
    if (otype === 'list') { // P-WP-27 (A2-8): list — багана/шүүлт/товч
      const lo = listOutline(r.screen);
      for (const f of ctx.foreignScreens ?? []) if (f.required && f.key !== r.key) for (const o of f.screens) if (o && o.extends !== undefined && (str(o.extends) === id || str(o.extends) === str(r.screen.title))) listExtensionErrors(o, lo);
      for (const x of listExtensionErrors(e, lo)) add('ref', 'error', x.code, scrFile, 0, x.message);
      extLists.push(listExtensionAsScreen(e, id, str(r.screen.table), asList(r.screen.filters).filter((f) => f && typeof f === 'object').map(filterName).filter(Boolean)));
      continue;
    }
    const outline = screenOutline(r.screen);
    // requires-ийн бусад багцын ижил дэлгэцийн өргөтгөл (сервер дээр аль хэдийн нийлсэн) — байрлал/давхцалд
    for (const f of ctx.foreignScreens ?? []) if (f.required && f.key !== r.key) for (const o of f.screens) if (o && o.extends !== undefined && (str(o.extends) === id || str(o.extends) === str(r.screen.title))) extensionErrors(o, outline);
    for (const x of extensionErrors(e, outline)) add('ref', 'error', x.code, scrFile, 0, x.message);
    extScreens.push(extensionAsScreen(e, id, str(r.screen.table)));
  }
  // P-WP-29: form дэлгэцийн хүснэгт (childGrid/list `form`, G-ALTFORM/G-LISTFORM) ба аппын id (хувилбарын `apps`, G-APPFORM) — энэ + requires багц
  const formTableOf = (id) => {
    const isForm = (x) => x && typeof x === 'object' && x.extends === undefined && str(x.id) === id;
    const o = scrList.find(isForm);
    if (o) return (o.type ?? 'form') === 'form' ? str(o.table) : null;
    for (const f of ctx.foreignScreens ?? []) { const x = f.screens.find(isForm); if (x) return f.required && (x.type ?? 'form') === 'form' ? str(x.table) : null; }
    return ctx.requiresResolved ? null : undefined; // undefined — requires уншигдаагүй (сервер шалгана)
  };
  const appIds = new Set([...asList(yaml[fileOf('apps', 'apps.yaml')]?.apps).map((a) => str(a?.id)), ...(ctx.foreignScreens ?? []).flatMap((f) => f.apps ?? [])].filter(Boolean));
  const appKnown = (id) => appIds.has(id) || (!ctx.requiresResolved ? undefined : false);
  for (const x of screenErrors(S, [...scrList.filter((x) => !(x && typeof x === 'object' && x.extends !== undefined)), ...extScreens, ...extLists], groups, contexts, { formTableOf, appKnown })) add('ref', x.severity ?? 'error', x.code, scrFile, 0, x.message);
  for (const x of reportErrors(S, asList(yaml[repFile]?.reports), asList(yaml[ledFile]?.ledgers))) add('ref', 'error', x.code, repFile, 0, x.message);
  // P-WP-5/6: жагсаалтын filters/tree/actions, хуудасны params ба report блокийн params (SolutionDeploy.cpp translateListUi/translatePageScreen)
  for (const x of uiErrors(S, [...scrList, ...extLists], asList(yaml[repFile]?.reports), (ctx.foreignScreens ?? []).filter((f) => f.required), asList(yaml[genFile]?.generators))) add('ref', x.severity ?? 'error', x.code, scrFile, 0, x.message);

  // ---- T4: формын таб `block: report` (params-гүй) — тайланд формын хүснэгт рүү заасан ref параметр заавал (SolutionDeploy screens: screen_skip)
  const ownReports = new Map(asList(yaml[repFile]?.reports).filter((r) => r && typeof r === 'object').map((r) => [str(r.name).trim().toLowerCase(), r]));
  for (const sc of scrList) {
    if (!sc || typeof sc !== 'object' || (sc.type !== undefined && sc.type !== 'form')) continue;
    const tbl = S.table(str(sc.table));
    if (!tbl) continue;
    for (const t of asList(sc.layout?.tabs)) {
      if (!t || typeof t !== 'object' || t.block !== 'report' || t.params !== undefined) continue;
      const r = ownReports.get(str(t.report).trim().toLowerCase());
      if (!r) continue; // requires-ийн тайлан — сервер дээр
      if (!asList(r.params).some((p) => p && p.type === 'ref' && S.table(str(p.table)) === tbl))
        add('ref', 'error', 'screen_skip', scrFile, 0, `screens.yaml «${str(sc.id)}»: таб «${str(t.title)}»: тайлан «${str(t.report)}»-д «${str(sc.table)}» руу заасан ref параметр алга — шүүлтгүй харагдана`);
    }
  }
  // ---- T4: inbound lookup.where / lookups[].where-ийн түлхүүр — хүснэгтийн багана эсвэл `id` (SolutionDeploy hooks: integration_skip)
  for (const h of asList(yaml[igFile]?.inbound)) {
    if (!h || typeof h !== 'object') continue;
    const parts = [...(h.lookup && typeof h.lookup === 'object' ? [['lookup', h.lookup]] : []), ...asList(h.lookups).filter((l) => l && typeof l === 'object').map((l) => [`lookups «${str(l.as)}»`, l])];
    for (const [what, l] of parts) {
      const lt = S.table(str(l.table));
      if (!lt || S.opaque?.(lt) || !l.where || typeof l.where !== 'object' || Array.isArray(l.where)) continue;
      for (const k of Object.keys(l.where)) if (k !== 'id' && !S.column(lt, k))
        add('ref', 'error', 'integration_skip', igFile, 0, `integrations.yaml «${str(h.name)}»: ${what}.where «${k}» — багана алга`);
    }
  }
  // ---- P-WP-2/3/7: apps.yaml (app_id, app_home, breadcrumb_target, branding_logo) ба branding.yaml лого
  appsErrors({ files, yaml, fileOf, hasTable, strict, screens: scrList, foreignScreens: ctx.foreignScreens, add,
    knownRole: ctx.requiresResolved !== false ? (r) => groups.has(str(r).toLowerCase()) || (ctx.foreignRoles ?? new Set()).has(str(r).toLowerCase()) : null, // P-WP-43
    reports: new Set(asList(yaml[fileOf('reports', 'reports.yaml')]?.reports).map((r) => str(r?.name)).filter(Boolean)) });

  // ---- P-WP-1: screens.yaml `menu` — модны бүтэц (menu_item), `under:` (menu_under), erdCategory (menu_erd_hidden) — SolutionDeploy.cpp menutree
  const scrDoc = yaml[scrFile];
  if (scrDoc && typeof scrDoc === 'object' && scrDoc.menu !== undefined) {
    const list = menuItems(scrDoc);
    for (const m of menuIssues(list, '', true)) add('ref', 'error', 'menu_item', scrFile, 0, `screens.yaml ${m}`);
    for (const m of menuViewIssues(list, asList(scrDoc.screens))) add('ref', 'error', 'menu_item', scrFile, 0, `screens.yaml ${m}`); // P-WP-33 (MENU-VIEW)
    // P-WP-41 (MENU-LEAFAPPS): цэсний apps — энэ эсвэл төслийн өөр багцын apps.yaml-д алга бол анхааруулга (сервер: menu_app)
    for (const m of menuAppIssues(list, (id) => appIds.has(id))) add('ref', 'warning', 'menu_app', scrFile, 0, `screens.yaml ${m}`);
    // P-WP-40: цэсний үүрэг — энэ багцын бүлгүүд ∪ төслийн бусад багцын roles.csv (сервер суусан бүх бүлгээр шийддэг); requires уншигдаагүй бол алгасна
    if (ctx.requiresResolved !== false) {
      const known = (r) => groups.has(str(r).toLowerCase()) || (ctx.foreignRoles ?? new Set()).has(str(r).toLowerCase());
      for (const m of menuRoleIssues(list, known)) add('ref', 'error', 'menu_skip', scrFile, 0, `screens.yaml ${m}`);
    }
    const hidden = menuErdHidden(scrDoc), own = str(ctx.manifest?.name);
    for (const mc of list) {
      if (!mc || typeof mc !== 'object' || Array.isArray(mc)) continue;
      if (mc.under !== undefined) {
        const path = underPath(mc);
        if (!path.length || !ctx.requiresResolved) continue; // requires-ийн багц уншигдаагүй — сервер дээр
        const where = (menus) => menus.some((t) => menuHasPath(t, path));
        let m = null;
        if (where([{ name: own, menu: list }])) m = null; // P-WP-11: энэ багцын (label) зангилаа — deploy зангилааг үүсгэсний дараа нэмнэ
        else {
          const req = (ctx.foreignMenus ?? []).find((f) => f.required && where([f]));
          const other = (ctx.foreignMenus ?? []).find((f) => !f.required && where([f]));
          if (!req) m = other ? `«${other.key}» багцын зангилаа — тэр багц requires-д алга` : 'цэсний зангилаа алга (эзэмшигч багц requires-д, эхлээд суусан байх ёстой)';
        }
        if (m) add('ref', 'error', 'menu_under', scrFile, 0, `screens.yaml menu under «${path.join('/')}»: ${m}`);
      } else if (hidden && nodeName(mc) === own) add('ref', 'error', 'menu_erd_hidden', scrFile, 0, `screens.yaml menu «${nodeName(mc)}»: erdCategory: hidden үед аппын (ERD) ангилал (багцын нэр)-д мөр байршуулахгүй — өөр нэр өгнө үү`);
    }
  }
}
