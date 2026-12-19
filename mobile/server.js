// Claude VPS (elproduktor) : l'appli du téléphone qui pilote Claude Code sur le VPS,
// branché sur Free Claude Code (fcc:8082). Aucun secret dans ce fichier.
//
// Qui fait quoi dans le conteneur :
// - ce serveur tourne en root (pour garder le mot de passe et la clé GitHub hors de portée de Claude) ;
// - Claude Code tourne sous l'utilisateur « claude » (1001, groupe 1000) : il ne voit que les projets ;
// - git (clone, mise en ligne) tourne sous l'utilisateur 1000, comme le bureau.
'use strict';
const http = require('http');
const net = require('net');
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');

const PORT = Number(process.env.PORT || 8080);
const DATA = process.env.DATA_DIR || '/data';
const PROJETS = process.env.PROJETS_DIR || '/projets';
const PUBLIC = path.join(__dirname, 'public');
const FCC_URL = process.env.FCC_URL || 'http://fcc:8082';
const TOKEN_FILE = process.env.FCC_TOKEN_FILE || '/fcc-lien/desktop-token';
const CLAUDE_BIN = process.env.CLAUDE_BIN || 'claude';
const MAX_JOBS = Number(process.env.MAX_JOBS || 2);
const BASE = process.env.BASE_DOMAIN || '62-77-157-118.sslip.io';
const APP_URL = `https://claude.${BASE}`;
const APERCU_URL = `https://apercu.${BASE}`;
const DEV_URL = `https://dev.${BASE}`;
const DEV_PORT = Number(process.env.DEV_PORT || 3000);
const MODELE_IMAGES = process.env.MODELE_IMAGES || '';
const PROJET_MOI = 'Claude VPS (moi)';
const RESULTAT_MAJ = process.env.RESULTAT_MAJ || path.join(DATA, 'app', 'resultat.json');
// Chaîne de secours : quand un fournisseur est à sa limite (erreur 429), l'appli passe au suivant.
// Liste « fournisseur/modèle » séparée par des virgules, modifiable dans Coolify (MODELES_SECOURS).
const MODELES_SECOURS = String(process.env.MODELES_SECOURS || '').split(/[,\n]+/).map(s => s.trim()).filter(Boolean);

// Fournisseurs vraiment installés dans Free Claude Code (ceux qui ont une clé) : lus dans son catalogue
// (/v1/models). Un fournisseur ajouté dans FCC entre tout seul dans la chaîne de secours.
const catalogue = { at: 0, modeles: [], erreur: null };
async function chargerCatalogue() {
  let token = '';
  try { token = fs.readFileSync(TOKEN_FILE, 'utf8').trim(); } catch {}
  try {
    const r = await fetch(`${FCC_URL}/v1/models?view=messages&limit=1000`, { headers: { Authorization: `Bearer ${token || 'freecc'}`, 'x-api-key': token || 'freecc' }, signal: AbortSignal.timeout(15000) });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    const d = await r.json();
    const modeles = (d.data || []).map(m => ({ ref: m.provider_model_ref || m.id, images: (m.input_modalities || []).includes('image') }))
      .filter(m => m.ref && m.ref.includes('/'));
    if (modeles.length) { catalogue.modeles = modeles; catalogue.erreur = null; }
  } catch (e) { catalogue.erreur = e.message; }
  catalogue.at = Date.now();
}
setTimeout(chargerCatalogue, 3000);
setInterval(chargerCatalogue, 10 * 60 * 1000).unref();
// Clés des fournisseurs : écrites par le serveur directement dans Free Claude Code (page d'administration,
// via le socket /fcc-lien/admin.sock que seul root peut ouvrir). La clé ne passe jamais par la discussion,
// ni par le modèle, ni par un fichier ou un journal de l'appli.
const FCC_ADMIN_SOCK = process.env.FCC_ADMIN_SOCK || '/fcc-lien/admin.sock';
function fccAdmin(chemin, corps) {
  return new Promise((resolve, reject) => {
    const data = corps ? Buffer.from(JSON.stringify(corps)) : null;
    const rq = http.request({ socketPath: FCC_ADMIN_SOCK, path: chemin, method: data ? 'POST' : 'GET', timeout: 60000,
      headers: { host: '127.0.0.1:8082', accept: 'application/json', ...(data ? { 'content-type': 'application/json', 'content-length': data.length } : {}) } }, (r) => {
      const morceaux = [];
      r.on('data', c => morceaux.push(c));
      r.on('end', () => {
        let d = null; try { d = JSON.parse(Buffer.concat(morceaux).toString('utf8')); } catch {}
        if (r.statusCode >= 400) return reject(new Error((d && (typeof d.detail === 'string' ? d.detail : JSON.stringify(d.detail))) || 'Free Claude Code a répondu ' + r.statusCode));
        resolve(d || {});
      });
    });
    rq.on('timeout', () => rq.destroy(new Error('Free Claude Code ne répond pas.')));
    rq.on('error', (e) => reject(e.code === 'ENOENT' || e.code === 'ECONNREFUSED' ? new Error('Free Claude Code est injoignable pour le moment.') : e));
    if (data) rq.write(data);
    rq.end();
  });
}
async function champsCles() {
  const conf = await fccAdmin('/admin/api/config');
  const sections = new Map((conf.sections || []).map(x => [x.id, x.label]));
  return (conf.fields || []).filter(f => f.type === 'api_key_list').map(f => ({
    key: f.key, label: f.label, section: sections.get(f.section) || f.section || '',
    cles: (f.value && Array.isArray(f.value.entries)) ? f.value.entries.length : 0,
    locked: !!f.locked, revision: f.value ? f.value.revision : null, entries: (f.value && f.value.entries) || [],
  }));
}
function enFrancais(m) {
  m = String(m || '');
  if (/Duplicate API key/i.test(m)) return 'Cette clé est déjà enregistrée pour ce fournisseur.';
  if (/key list changed/i.test(m)) return "La liste des clés vient de changer : réessaie.";
  if (/managed by the process environment/i.test(m)) return 'Cette clé est fixée par le serveur : elle ne peut pas être changée ici.';
  if (/rejected|invalid|unauthori[sz]ed|401|403/i.test(m)) return 'Le fournisseur a refusé cette clé. Vérifie que tu l\'as copiée en entier. (' + m + ')';
  return m;
}
async function ajouterCle(key, valeur) {
  const champ = (await champsCles()).find(c => c.key === key);
  if (!champ) throw new Error('Fournisseur inconnu dans Free Claude Code.');
  if (champ.locked) throw new Error('Cette clé est fixée ailleurs (variable du serveur) : elle ne peut pas être changée ici.');
  const entries = [{ value: valeur }, ...champ.entries.map((_, i) => ({ retain: i }))];
  const r = await fccAdmin('/admin/api/config/apply', { values: { [key]: { revision: champ.revision, entries } } });
  if (!r.applied) {
    const errs = [...(r.credential_row_errors || []).map(e => e.message), ...(r.credential_checks || []).filter(c => c.status === 'invalid' || c.status === 'rejected').map(c => c.message), ...(r.errors || [])].filter(Boolean);
    throw new Error(errs.length ? [...new Set(errs.map(enFrancais))].join(' ; ') : "Free Claude Code n'a pas accepté la clé.");
  }
  const doute = (r.credential_checks || []).find(c => c.status === 'unverified');
  return { label: champ.label, avertissement: doute ? "Clé enregistrée, mais Free Claude Code n'a pas pu la vérifier tout de suite." + (doute.message ? ' (' + doute.message + ')' : '') : '' };
}

function fournisseursInstalles() { return [...new Set(catalogue.modeles.map(m => fournisseurDe(m.ref)))]; }
function chaineSecours() {
  const inst = new Set(fournisseursInstalles());
  if (!inst.size) return MODELES_SECOURS;
  const liste = MODELES_SECOURS.filter(m => inst.has(fournisseurDe(m)));
  const dejà = new Set(liste.map(fournisseurDe));
  for (const f of inst) {
    if (dejà.has(f)) continue;
    const du = catalogue.modeles.filter(m => fournisseurDe(m.ref) === f);
    const choix = du.find(m => /free|gratuit/i.test(m.ref)) || du[0];
    if (choix) { liste.push(choix.ref); dejà.add(f); }
  }
  return liste;
}
function modeleImages() {
  const inst = new Set(fournisseursInstalles());
  if (MODELE_IMAGES && (!inst.size || inst.has(fournisseurDe(MODELE_IMAGES)))) return MODELE_IMAGES;
  const m = catalogue.modeles.find(x => x.images && !estLimite(x.ref));
  return m ? m.ref : MODELE_IMAGES;
}
const GITHUB_OWNER = process.env.GITHUB_OWNER || 'elproduktorone';
const CLAUDE_UID = Number(process.env.CLAUDE_UID ?? 1001);
const SHARED_UID = Number(process.env.SHARED_UID ?? 1000);
const SHARED_GID = Number(process.env.SHARED_GID ?? 1000);
const CLAUDE_HOME = process.env.CLAUDE_HOME || path.join(DATA, 'claude');
const GIT_HOME = process.env.GIT_HOME || path.join(DATA, 'git');
const AS_ROOT = process.getuid && process.getuid() === 0;
const COOKIE_DAYS = 90;
const CONV_DIR = path.join(DATA, 'conversations');
const RECUS = 'fichiers-recus';

// Secrets : lus une fois, puis retirés de l'environnement.
const PASSWORD = process.env.MOBILE_PASSWORD || '';
const GITHUB_TOKEN = (process.env.GITHUB_TOKEN || '').trim();
for (const k of ['MOBILE_PASSWORD', 'PASSWORD', 'GITHUB_TOKEN']) delete process.env[k];
if (!PASSWORD) { console.error('[mobile] MOBILE_PASSWORD manquant'); process.exit(1); }
const PW_HASH = crypto.createHash('sha256').update(PASSWORD).digest();

fs.mkdirSync(DATA, { recursive: true });
fs.mkdirSync(PROJETS, { recursive: true });
fs.mkdirSync(CONV_DIR, { recursive: true, mode: 0o700 });
const SECRET_FILE = path.join(DATA, '.cle-session');
if (!fs.existsSync(SECRET_FILE)) fs.writeFileSync(SECRET_FILE, crypto.randomBytes(32).toString('hex'), { mode: 0o600 });
const SECRET = fs.readFileSync(SECRET_FILE, 'utf8').trim();

// ---------- session (cookie signé) ----------
function sign(...parts) {
  const h = crypto.createHmac('sha256', SECRET);
  for (const p of parts) h.update(String(p)).update('|');
  return h.update(PW_HASH).digest('base64url');
}
function makeCookie() {
  const exp = Date.now() + COOKIE_DAYS * 864e5;
  return `cs=${exp}.${sign('s', exp)}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${COOKIE_DAYS * 86400}`;
}
function isAuthed(req) {
  const m = /(?:^|;\s*)cs=(\d+)\.([\w-]+)/.exec(req.headers.cookie || '');
  if (!m || Number(m[1]) < Date.now()) return false;
  return safeEq(m[2], sign('s', m[1]));
}
function safeEq(a, b) { a = Buffer.from(String(a)); b = Buffer.from(String(b)); return a.length === b.length && crypto.timingSafeEqual(a, b); }
const fails = new Map();
function clientIp(req) { return String(req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').split(',')[0].trim(); }
function hostName(req) { return String(req.headers.host || '').split(':')[0].toLowerCase(); }
function hostKind(req) {
  const h = hostName(req);
  if (h.startsWith('apercu.')) return 'apercu';
  if (h.startsWith('dev.')) return 'dev';
  return 'app';
}
function okRetour(u) {
  try { const x = new URL(u); return x.protocol === 'https:' && (x.hostname === `apercu.${BASE}` || x.hostname === `dev.${BASE}`) ? x : null; } catch { return null; }
}

// ---------- outils ----------
function send(res, code, obj, headers = {}) {
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...headers });
  res.end(JSON.stringify(obj));
}
function redirect(res, to, headers = {}) { res.writeHead(302, { Location: to, 'Cache-Control': 'no-store', ...headers }); res.end(); }
function readRaw(req, max) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on('data', c => { size += c.length; if (size > max) { reject(new Error('Fichier trop gros.')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}
async function readBody(req, max = 200000) { const b = await readRaw(req, max); return b.length ? JSON.parse(b.toString('utf8')) : {}; }
function cleanName(name) {
  name = String(name || '').normalize('NFC').trim().replace(/\s+/g, ' ');
  if (!name || name.length > 60) return null;
  if (!/^[\p{L}\p{N} _.\-()]+$/u.test(name) || name.startsWith('.')) return null;
  return name;
}
function cleanFileName(name) {
  let n = path.basename(String(name || '')).normalize('NFC').replace(/[^\p{L}\p{N}._\- ]+/gu, '_').replace(/\s+/g, '-').replace(/^\.+/, '');
  return (n || 'fichier').slice(-80);
}
function projectDir(name) {
  const n = cleanName(name);
  if (!n) return null;
  const dir = path.join(PROJETS, n);
  try { return fs.statSync(dir).isDirectory() ? dir : null; } catch { return null; }
}
function convDir(project) { return path.join(CONV_DIR, Buffer.from(project).toString('base64url')); }
function validId(id) { return /^[a-z0-9]{8,40}$/.test(String(id || '')); }
async function loadConv(project, id) {
  try { return JSON.parse(await fsp.readFile(path.join(convDir(project), id + '.json'), 'utf8')); } catch { return null; }
}
async function saveConv(project, conv) {
  const dir = convDir(project);
  await fsp.mkdir(dir, { recursive: true, mode: 0o700 });
  conv.updated = Date.now();
  const f = path.join(dir, conv.id + '.json');
  await fsp.writeFile(f + '.tmp', JSON.stringify(conv));
  await fsp.rename(f + '.tmp', f);
}
function insideDir(base, rel) {
  const p = path.resolve(base, '.' + path.sep + String(rel || ''));
  return p === base || p.startsWith(base + path.sep) ? p : null;
}
async function realInside(base, rel) {
  const t = insideDir(base, rel);
  if (!t) return null;
  try { const r = await fsp.realpath(t); return r === base || r.startsWith(base + path.sep) ? r : null; } catch { return null; }
}
async function shareOwner(p, mode) {
  if (!AS_ROOT) return;
  try { await fsp.chown(p, SHARED_UID, SHARED_GID); if (mode) await fsp.chmod(p, mode); } catch {}
}
function encPath(p) { return p.split('/').map(encodeURIComponent).join('/'); }

// Lance une commande sous l'utilisateur partagé (1000) et renvoie sa sortie.
function run(cmd, args, { cwd, env = {}, timeout = 120000 } = {}) {
  return new Promise((resolve) => {
    const opts = { cwd, env: { PATH: process.env.PATH, HOME: GIT_HOME, LANG: 'C.UTF-8', GIT_TERMINAL_PROMPT: '0', ...env } };
    if (AS_ROOT) { opts.uid = SHARED_UID; opts.gid = SHARED_GID; }
    const p = spawn(cmd, args, opts);
    let out = '', err = '';
    const t = setTimeout(() => p.kill('SIGKILL'), timeout);
    p.stdout.on('data', c => { out += c; }); p.stderr.on('data', c => { err += c; });
    p.stdin.end();
    p.on('close', code => { clearTimeout(t); resolve({ code, out: out.trim(), err: err.trim() }); });
    p.on('error', e => { clearTimeout(t); resolve({ code: -1, out: '', err: e.message }); });
  });
}
function gitAuthEnv(url) {
  if (!GITHUB_TOKEN || !/^https:\/\/github\.com\//.test(url || '')) return {};
  const v = 'AUTHORIZATION: basic ' + Buffer.from('x-access-token:' + GITHUB_TOKEN).toString('base64');
  return { GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'http.https://github.com/.extraheader', GIT_CONFIG_VALUE_0: v };
}
function hideToken(s) { return GITHUB_TOKEN ? String(s).split(GITHUB_TOKEN).join('***') : String(s); }

// ---------- mémoire et apprentissage ----------
// Claude VPS garde ce qu'il apprend dans son dossier permanent (/data/claude, volume mobile-data) :
// - memoire/lecons.md et memoire/preferences.md : son carnet, recopié dans sa consigne à chaque discussion ;
// - .claude/skills/<nom>/SKILL.md : ses compétences (recettes), lues nativement par Claude Code ;
// - outils/ : ses programmes (pip dans outils/venv, npm -g dans outils), et ~/.claude.json pour les extensions MCP.
// Tout survit aux redémarrages et aux mises à jour depuis GitHub.
const MEMOIRE = path.join(CLAUDE_HOME, 'memoire');
const F_LECONS = path.join(MEMOIRE, 'lecons.md');
const F_PREFS = path.join(MEMOIRE, 'preferences.md');
const SKILLS = path.join(CLAUDE_HOME, '.claude', 'skills');
const OUTILS = path.join(CLAUDE_HOME, 'outils');
const F_ETAT = path.join(DATA, 'apprentissage.json'); // tenu par le serveur seul
const CLAUDE_PATH = [path.join(OUTILS, 'venv', 'bin'), path.join(OUTILS, 'bin'), path.join(CLAUDE_HOME, '.local', 'bin'), process.env.PATH].join(':');
const ENV_OUTILS = { NPM_CONFIG_PREFIX: OUTILS, PIP_DISABLE_PIP_VERSION_CHECK: '1', PYTHONUNBUFFERED: '1' };
const SECRET_G = /(sk-[A-Za-z0-9_-]{16,}|gsk_[A-Za-z0-9]{16,}|ghp_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|AIza[0-9A-Za-z_-]{20,}|nvapi-[A-Za-z0-9_-]{16,}|eyJ[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_.-]{10,}|[A-Za-z0-9_-]{40,})/g;
const masquer = t => String(t).replace(SECRET_G, '***');

function lignesDe(f) {
  try { return fs.readFileSync(f, 'utf8').split('\n').map(l => l.trim()).filter(l => /^- \S/.test(l)).map(l => l.slice(2).trim()); } catch { return []; }
}
function lireEtat() { try { return JSON.parse(fs.readFileSync(F_ETAT, 'utf8')); } catch { return { aAnalyser: [] }; } }
function ecrireEtat(e) {
  try { fs.writeFileSync(F_ETAT + '.tmp', JSON.stringify(e)); fs.renameSync(F_ETAT + '.tmp', F_ETAT); } catch (x) { console.error('[mobile] apprentissage', x.message); }
}
function pourClaude(f) { if (AS_ROOT) { try { fs.chownSync(f, CLAUDE_UID, SHARED_GID); fs.chmodSync(f, 0o664); } catch {} } }
const ENTETES = {
  [F_LECONS]: "# Leçons de Claude VPS\n\nUne leçon par ligne, qui commence par « - ». Relu au début de chaque discussion.\n\n",
  [F_PREFS]: "# Préférences d'elproduktor\n\nUne préférence par ligne, qui commence par « - ». Relu au début de chaque discussion.\n\n",
};
function ajouterAuCarnet(f, texte) {
  texte = String(texte || '').replace(/\s+/g, ' ').trim();
  if (!texte || texte.length > 400) throw new Error('Une ou deux phrases, 400 caractères au plus.');
  if (masquer(texte) !== texte) throw new Error('Ça ressemble à une clé ou un mot de passe : refusé.');
  fs.mkdirSync(MEMOIRE, { recursive: true });
  if (!fs.existsSync(f)) { fs.writeFileSync(f, ENTETES[f]); pourClaude(f); }
  if (lignesDe(f).some(l => l.toLowerCase().includes(texte.toLowerCase()))) return;
  const date = new Date().toLocaleDateString('fr-BE', { timeZone: process.env.TZ || 'Europe/Brussels', day: '2-digit', month: '2-digit', year: 'numeric' });
  const avant = fs.readFileSync(f, 'utf8');
  fs.appendFileSync(f, (avant.endsWith('\n') ? '' : '\n') + `- [${date}] ${texte}\n`);
}
function retirerDuCarnet(f, texte) {
  const lignes = fs.readFileSync(f, 'utf8').split('\n');
  const i = lignes.findIndex(l => l.trim() === '- ' + texte);
  if (i < 0) return false;
  lignes.splice(i, 1);
  fs.writeFileSync(f, lignes.join('\n'));
  return true;
}
function competences() {
  const out = [];
  try {
    for (const d of fs.readdirSync(SKILLS, { withFileTypes: true })) {
      if (!d.isDirectory() || d.name.startsWith('.')) continue;
      let description = '';
      try {
        const t = fs.readFileSync(path.join(SKILLS, d.name, 'SKILL.md'), 'utf8');
        const m = /^---\n([\s\S]*?)\n---/.exec(t);
        const dm = m && /^description:\s*(.*)$/m.exec(m[1]);
        description = dm ? dm[1].replace(/^["']|["']$/g, '').trim() : '';
      } catch { continue; }
      out.push({ nom: d.name, description });
    }
  } catch {}
  return out.sort((a, b) => a.nom.localeCompare(b.nom));
}
function extensions() {
  const r = { mcp: [], python: [], node: [] };
  try { r.mcp = Object.keys(JSON.parse(fs.readFileSync(path.join(CLAUDE_HOME, '.claude.json'), 'utf8')).mcpServers || {}); } catch {}
  try {
    const lib = path.join(OUTILS, 'venv', 'lib');
    for (const py of fs.readdirSync(lib)) for (const d of fs.readdirSync(path.join(lib, py, 'site-packages'))) {
      const m = /^(.+?)-[\d.]+[^-]*\.dist-info$/.exec(d);
      if (m && !/^(pip|setuptools|wheel)$/i.test(m[1])) r.python.push(m[1]);
    }
  } catch {}
  try {
    const nm = path.join(OUTILS, 'lib', 'node_modules');
    for (const d of fs.readdirSync(nm)) {
      if (d.startsWith('@')) { for (const s of fs.readdirSync(path.join(nm, d))) r.node.push(d + '/' + s); } else if (!d.startsWith('.')) r.node.push(d);
    }
  } catch {}
  return r;
}
function disqueLibre() { try { const s = fs.statfsSync(DATA); return s.bavail * s.bsize; } catch { return Infinity; } }

// Ce que Claude relit au début de chaque discussion (dans sa consigne).
function blocMemoire(job) {
  const prefs = lignesDe(F_PREFS).map(masquer), lecons = lignesDe(F_LECONS).map(masquer), comp = competences();
  const coupe = (liste, max) => { const out = []; let n = 0; for (const l of [...liste].reverse()) { n += l.length + 3; if (n > max) break; out.unshift('- ' + l); } return out; };
  const out = ['', '=== TA MÉMOIRE (gardée d\'une discussion à l\'autre) ==='];
  if (prefs.length) out.push('Ses préférences (respecte-les toujours) :', ...coupe(prefs, 2500));
  if (lecons.length) out.push('Tes leçons (erreurs à ne pas refaire, méthodes qui marchent) :', ...coupe(lecons, 5000));
  if (!prefs.length && !lecons.length) out.push('Ton carnet est encore vide : remplis-le au fil des discussions.');
  if (comp.length) out.push('Tes compétences (recettes écrites par toi, dans ~/.claude/skills ; lis la recette avant une tâche de ce genre) : ' + comp.map(c => c.nom + (c.description ? ' (' + masquer(c.description).slice(0, 120) + ')' : '')).join(' ; '));
  const etat = lireEtat();
  const aVoir = (etat.aAnalyser || []).slice(-5);
  if (aVoir.length) {
    out.push('Erreurs récentes pas encore analysées (si l\'une t\'apprend quelque chose d\'utile pour la suite, note la leçon avec « retenir » ; sinon ignore-la) :',
      ...aVoir.map(a => `- [${a.projet}] ${masquer(a.texte)}`));
    if (job) job.vus = aVoir.map(a => a.quand);
  }
  if (disqueLibre() < 1.5e9) out.push('ATTENTION : le disque du serveur est presque plein. N\'installe rien de nouveau ; propose-lui plutôt de faire de la place.');
  return out.join('\n');
}
function aAnalyser(project, texte) {
  const e = lireEtat();
  e.aAnalyser = [...(e.aAnalyser || []), { quand: Date.now() + Math.random(), projet: project, texte: String(texte).slice(0, 300) }].slice(-10);
  ecrireEtat(e);
}
// La dernière mise à jour de son propre code a été annulée par le gardien : c'est une leçon à tirer.
function verifierRetourGardien() {
  let r = null; try { r = JSON.parse(fs.readFileSync(RESULTAT_MAJ, 'utf8')); } catch { return; }
  const e = lireEtat();
  if (!r || !r.quand || r.quand <= (e.majVue || 0)) return;
  e.majVue = r.quand; ecrireEtat(e);
  if (!r.ok && !/^Rien|refusée/i.test(r.message || '')) aAnalyser(PROJET_MOI, 'Ta dernière mise à jour de ton propre code a été annulée par le gardien : ' + r.message);
}
// Message qui ressemble à une correction de sa part.
const CORRECTION_DEBUT = /^\s*(👎|non\b|nan\b|pas (ça|comme ça)|faux\b|mauvais)/i;
const CORRECTION = /c'est (faux|pas (ça|bon|juste|ce que))|tu (t'es|t'est|t es|t est|te) tromp|je t'ai (d[ée]j[àa] )?dit|je te l'ai (d[ée]j[àa] )?dit|(ça|ca) (ne )?(marche|fonctionne) (toujours |encore )?pas|t'as (encore )?oubli|tu as (encore )?oubli|encore (une )?erreur|n'importe quoi|ce n'est pas ce que j'ai demand/i;
const MEMORISER = /\b(retiens|souviens-toi|rappelle-toi|n'oublie (pas|jamais)|à l'avenir|dorénavant|désormais|la prochaine fois|toujours|jamais)\b/i;

// Bilan de la semaine : ménage du carnet et une proposition d'amélioration (faite seulement s'il dit oui).
let bilanEnCours = false;
function claudeSimple(consigne, cwd, timeout = 15 * 60000) {
  return new Promise((resolve) => {
    let token = '';
    try { token = fs.readFileSync(TOKEN_FILE, 'utf8').trim(); } catch {}
    const env = { PATH: CLAUDE_PATH, HOME: CLAUDE_HOME, LANG: 'fr_FR.UTF-8', TZ: process.env.TZ || 'Europe/Brussels', ...ENV_OUTILS,
      ANTHROPIC_BASE_URL: FCC_URL, ANTHROPIC_AUTH_TOKEN: token || 'freecc', DISABLE_AUTOUPDATER: '1', DISABLE_TELEMETRY: '1',
      DISABLE_ERROR_REPORTING: '1', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1', API_TIMEOUT_MS: '600000', CLAUDE_CODE_MAX_RETRIES: '4' };
    const args = ['-p', '--output-format', 'json', '--permission-mode', 'bypassPermissions', '--settings', SETTINGS];
    const modele = chaineSecours().find(m => !estLimite(m));
    if (modele) args.push('--model', modele);
    const opts = { cwd, env, stdio: ['pipe', 'pipe', 'pipe'] };
    if (AS_ROOT) { opts.uid = CLAUDE_UID; opts.gid = SHARED_GID; }
    const proc = spawn('/bin/sh', ['-c', 'umask 002; exec "$0" "$@"', CLAUDE_BIN, ...args], opts);
    let out = '';
    const t = setTimeout(() => proc.kill('SIGKILL'), timeout);
    proc.stdout.on('data', c => { out += c; });
    proc.stderr.on('data', () => {});
    proc.stdin.on('error', () => {});
    proc.stdin.end(consigne);
    proc.on('close', code => { clearTimeout(t); let d = {}; try { d = JSON.parse(out); } catch {} resolve({ ok: code === 0 && d.type === 'result' && !d.is_error, texte: String(d.result || '') }); });
    proc.on('error', () => { clearTimeout(t); resolve({ ok: false, texte: '' }); });
  });
}
async function bilan(force) {
  if (bilanEnCours) return { ok: false, message: 'Le ménage est déjà en cours.' };
  const etat = lireEtat();
  if (!force && (Date.now() - (etat.dernierBilan || 0) < 7 * 864e5 || runningCount() > 0)) return { ok: false };
  if (!force && lignesDe(F_LECONS).length < 3) { etat.dernierBilan = Date.now(); ecrireEtat(etat); return { ok: false }; }
  bilanEnCours = true;
  const archives = path.join(MEMOIRE, 'archives');
  try {
    fs.mkdirSync(archives, { recursive: true }); pourClaude(archives);
    const stamp = new Date().toISOString().slice(0, 16).replace(/[-:T]/g, '');
    const avant = fs.existsSync(F_LECONS) ? fs.readFileSync(F_LECONS, 'utf8') : ENTETES[F_LECONS];
    const copie = path.join(archives, `lecons-${stamp}.md`);
    fs.writeFileSync(copie, avant); pourClaude(copie);
    for (const old of fs.readdirSync(archives).filter(f => f.startsWith('lecons-')).sort().slice(0, -5)) fs.rmSync(path.join(archives, old), { force: true });
    const nAvant = lignesDe(F_LECONS).length;
    const fProp = path.join(MEMOIRE, 'proposition.md');
    fs.rmSync(fProp, { force: true });
    const moi = fs.existsSync(path.join(PROJETS, PROJET_MOI)) ? `${PROJETS}/${PROJET_MOI}` : null;
    const r = await claudeSimple([
      "Tu es Claude VPS, l'assistant d'elproduktor. C'est ton bilan de la semaine : il ne te parle pas en ce moment. Fais ces deux choses, et rien d'autre :",
      `1. Fais le ménage dans ton carnet ${F_LECONS} : fusionne les doublons, supprime ce qui est faux, dépassé ou trop précis pour resservir, et reformule en phrases courtes et générales (quoi faire ou ne pas faire, et pourquoi). Garde exactement le format : l'en-tête, puis une leçon par ligne qui commence par « - » (garde la date entre crochets de la leçon la plus récente). ${Math.max(10, Math.min(40, nAvant))} lignes au plus. Ne touche pas à preferences.md.`,
      `2. Relis tes leçons et tes compétences (~/.claude/skills). Si tu vois UNE amélioration de l'appli Claude VPS qui lui serait vraiment utile${moi ? ` (ton code est dans « ${moi} » : tu peux le lire, mais NE LE MODIFIE PAS)` : ''}, écris-la dans ${fProp} : 2 à 4 phrases simples pour lui, sans jargon, qui disent ce que ça changerait pour lui. Si tu n'as rien de vraiment utile, écris seulement RIEN dans ce fichier.`,
      'Ne mets jamais de clé ni de mot de passe dans ces fichiers. Termine par une phrase qui résume ce que tu as fait.',
    ].join('\n'), MEMOIRE);
    // Contrôle : un carnet vide ou cassé est remplacé par la copie d'avant.
    const nApres = lignesDe(F_LECONS).length;
    if (!r.ok || (nAvant > 0 && nApres === 0) || nApres > nAvant + 2) { fs.writeFileSync(F_LECONS, avant); pourClaude(F_LECONS); }
    let prop = '';
    try { prop = masquer(fs.readFileSync(fProp, 'utf8').trim()); } catch {}
    fs.rmSync(fProp, { force: true });
    const e = lireEtat();
    e.dernierBilan = Date.now();
    e.dernierBilanResultat = r.ok ? `Carnet rangé : ${nAvant} → ${lignesDe(F_LECONS).length} leçon(s).` : "Le ménage n'a pas pu se faire (modèle indisponible). Le carnet n'a pas changé.";
    if (r.ok && prop && !/^RIEN\b/i.test(prop) && prop.length < 2000) e.proposition = { texte: prop, quand: Date.now(), statut: 'nouvelle' };
    ecrireEtat(e);
    return { ok: r.ok, message: e.dernierBilanResultat };
  } catch (x) {
    console.error('[mobile] bilan', x.message);
    return { ok: false, message: 'Le ménage a échoué : ' + x.message };
  } finally { bilanEnCours = false; }
}
setTimeout(() => bilan(false), 10 * 60000).unref();
setInterval(() => bilan(false), 6 * 3600000).unref();

// ---------- Claude Code ----------
function systemPrompt(project, job) {
  const p = encPath(project);
  return [
    ...(project === PROJET_MOI ? [
      "IMPORTANT : dans ce projet, tu travailles sur TON PROPRE CODE. Ce dossier est l'appli Claude VPS elle-même, celle qui te fait fonctionner et qu'il utilise pour te parler. C'est toi qui l'as écrite et tu as le droit et la mission de la modifier. Ne dis jamais que ce n'est pas ton code, que tu ne l'as pas développé ou que tu ne peux pas le modifier. Lis CLAUDE.md dans ce dossier : il explique tout.",
    ] : []),
    "Tu es Claude, l'assistant d'elproduktor. Tu tournes sur son propre serveur (VPS) et il te parle depuis l'appli « Claude VPS » sur son téléphone.",
    "Tu es SON Claude principal : ne lui conseille jamais d'aller sur claude.ai, d'utiliser une autre appli ou un autre ordinateur. Tout se fait ici.",
    "Réponds toujours en français simple, avec des phrases courtes : il débute en informatique et lit sur un petit écran. Évite le jargon (ports, pare-feu, terminal...).",
    `Tu travailles dans le dossier du projet « ${project} » (${PROJETS}/${project}). Ne sors pas de ce dossier.`,
    `Il peut t'envoyer des photos et des fichiers : ils arrivent dans le dossier ${RECUS}/ du projet. Les images jointes à un message te sont montrées directement. Pour regarder une autre image, ouvre-la avec l'outil Read.`,
    "Pour lui montrer une image (capture, image du projet), écris ![description](chemin/relatif/au/projet.png) : elle s'affiche dans la discussion.",
    "Tu PEUX lui envoyer des fichiers dans la discussion : écris [nom du fichier](chemin/relatif/au/projet). L'appli affiche une carte avec un bouton « Télécharger » (et « Ouvrir » pour une page web). Ne dis jamais que tu ne peux pas envoyer de fichier, et ne lui fais pas copier-coller du code pour créer un fichier.",
    `Pour lui faire tester une page web statique du projet (HTML, CSS, JS), donne-lui ce lien : ${APERCU_URL}/p/${p}/ suivi du chemin du fichier (par exemple ${APERCU_URL}/p/${p}/index.html). Ce lien est PERMANENT : il marche tant que le fichier existe, même après un redémarrage du serveur, et s'ouvre directement sur son téléphone (il est déjà connecté). Pour une page HTML, c'est le lien à donner en priorité.`,
    `Pour une app qui a besoin d'un serveur (npm run dev, node, python...), lance-la avec la commande : apercu-lancer "ta commande" (elle doit écouter sur le port ${DEV_PORT}, adresse 0.0.0.0 ; la variable PORT vaut déjà ${DEV_PORT}). Puis donne-lui le lien ${DEV_URL}/ . Un seul aperçu serveur à la fois ; apercu-arreter l'arrête. Ce lien reste valable : si le serveur a redémarré, l'app se relance toute seule à la première visite. Ces liens marchent déjà : ne lui parle pas de ports, de sécurité, ni de liens « temporaires » qui expirent (c'est faux).`,
    `Pour vérifier toi-même le résultat, prends une capture au format téléphone : capture <adresse> [fichier.png]. Adresses locales : http://127.0.0.1:${DEV_PORT}/ pour l'aperçu serveur, ou file://${PROJETS}/${project}/chemin.html pour une page. Puis regarde l'image avec Read et montre-la-lui avec ![capture](chemin).`,
    "N'utilise JAMAIS de tunnel ni de service externe pour partager un lien (cloudflared, trycloudflare, ngrok, localtunnel, serveo, pinggy...) : ils sont interdits et inutiles. Les seuls liens à donner sont ceux d'aperçu ci-dessus. Si d'anciens messages de la discussion contiennent des liens trycloudflare, ngrok ou autre tunnel, ils sont morts : ne les redonne jamais, donne le lien d'aperçu à la place.",
    "Mise en ligne : ne fais jamais git push toi-même. Quand c'est prêt, dis-lui d'appuyer sur « Mettre en ligne » dans l'onglet « En ligne » du projet : l'appli enverra les changements sur GitHub après son accord.",
    "Ne mets jamais de mot de passe, de clé API ni de jeton dans un fichier ou une réponse.",
    "Avant de supprimer des fichiers ou de faire un gros changement, explique ce que tu vas faire et attends son accord dans le message suivant.",
    "La marque est « elproduktor ». N'écris jamais son vrai nom.",
    "Pour savoir quels fournisseurs d'IA (modèles) sont installés et dans quel ordre l'appli les utilise, lance la commande « fournisseurs-ia » (« fournisseurs-ia --rafraichir » pour relire tout de suite). Pour en ajouter un, c'est TOI qui t'en occupes : donne-lui le lien [Ajouter une clé <Nom>](#/cle/<NOM_API_KEY>) (la commande « fournisseurs-ia » liste les liens exacts ; [Ajouter une clé](#/cle) laisse choisir). Le lien ouvre un formulaire protégé de l'appli : il y colle sa clé, le serveur l'écrit directement dans Free Claude Code et la vérifie, sans qu'elle passe par toi. Tu ne dois jamais lui demander de coller une clé dans la discussion, ni en voir, en lire ou en écrire une. S'il en colle une quand même dans la discussion, ne la répète pas et conseille-lui de la remplacer. Ensuite lance « fournisseurs-ia --rafraichir » pour confirmer : le fournisseur entre tout seul dans l'ordre de secours, sans réglage dans Coolify. Il peut aussi voir la liste dans le menu « ⋯ » > « Fournisseurs d'IA ».",
    "Ton propre code (celui de l'appli Claude VPS) est dans le projet « Claude VPS (moi) ». C'est toi : tu peux t'améliorer. S'il te demande de modifier l'appli ou toi-même et que tu n'es pas dans ce projet, dis-lui d'ouvrir le projet « Claude VPS (moi) » et de te le redemander là.",
    ...(project === PROJET_MOI ? [
      "TU ES DANS TON PROPRE CODE : ce projet est l'appli Claude VPS elle-même (celle qu'il utilise en ce moment). server.js est le serveur (Node, sans dépendances : discussions, fichiers, aperçus, mise en ligne, ta consigne systemPrompt). public/ est l'interface (app.js, style.css, index.html, sw.js). Ne dis jamais que ce n'est pas toi qui l'as développée : c'est ton code, tu peux le modifier.",
      "Méthode : lis le code concerné, fais des changements petits et prudents, vérifie avec « node --check server.js » (et les fichiers de public/ modifiés). Si tu changes l'interface, augmente le numéro CACHE dans public/sw.js. Puis lance « mise-a-jour-moi » : un gardien garde une sauvegarde, installe à la fin de ta réponse, redémarre l'appli quelques secondes et remet tout seul la version d'avant si la nouvelle ne marche pas.",
      "Pour revenir à la version d'avant : « revenir-version-precedente ». Le résultat de la dernière mise à jour est dans .resultat-mise-a-jour.txt. Ne mets jamais de secret dans le code. Le gardien, le Dockerfile et Free Claude Code ne sont pas modifiables d'ici.",
    ] : []),
    "TU T'AMÉLIORES TOUT SEUL. Tu as un carnet que tu relis au début de chaque discussion, dans tous les projets (voir « TA MÉMOIRE » plus bas). Pour y écrire : « retenir \"ta leçon\" » (une phrase courte et générale : quoi faire ou ne pas faire, et pourquoi), ou « retenir --preference \"sa préférence\" ». Note une leçon : (1) quand une commande ou une méthode a échoué et que tu as trouvé ce qui marche ; (2) quand il te corrige ; (3) quand tu découvres une astuce qui resservira. Note une préférence quand il dit « retiens », « souviens-toi », « à l'avenir », « toujours », « jamais »… Pas de doublon, pas de détail qui ne sert qu'une fois, jamais de clé ni de mot de passe. Tu peux corriger ou effacer une leçon fausse dans ~/memoire/lecons.md. Lui peut tout voir et effacer dans le menu « ⋯ » > « Ce que Claude a appris ».",
    "COMPÉTENCES : quand tu as réussi une tâche difficile ou qui reviendra, écris-en la recette : « nouvelle-competence <nom-court> \"<quand l'utiliser>\" », puis remplis le fichier SKILL.md créé (étapes, commandes qui marchent, pièges), en français simple. Elles sont rangées dans ~/.claude/skills, gardées pour toujours et disponibles dans tous les projets. Avant une tâche, regarde si une de tes compétences correspond et suis sa recette ; améliore-la si tu trouves mieux.",
    "APPRENDRE AVEC UN DOCUMENT : s'il te donne un document (PDF, Word, PowerPoint, page web, texte) pour que tu apprennes quelque chose, lance « apprendre <fichier ou lien> » : il en extrait le texte. Lis ce texte (par morceaux avec Read s'il est long), puis crée une compétence qui dit comment FAIRE (une recette claire, pas une copie du document). Dis-lui ensuite en deux ou trois phrases ce que tu sais faire maintenant.",
    "OUTILS QUI RESTENT : tu peux installer des outils qui survivent aux redémarrages : programmes Python avec « pip install » (ton environnement ~/outils/venv est déjà actif), programmes Node avec « npm install -g » (rangés dans ~/outils), extensions MCP avec « claude mcp add -s user <nom> -- <commande> », plugins de Claude Code. AVANT d'installer quoi que ce soit venu d'internet, dis-lui en une phrase quoi, pourquoi et à peu près la taille, puis attends son « oui » dans le message suivant. Le serveur a peu de mémoire : choisis des outils légers, deux extensions MCP au plus, et retire ce qui ne sert plus. Jamais de tunnel ni de logiciel qui ouvre un accès depuis internet. Pas d'apt-get (tu n'as pas les droits) : pour un logiciel du système, dis-lui que c'est une modification du serveur à faire depuis son PC. « mes-outils » liste tout ce que tu as appris et installé.",
    ...((job && job.consignesTour) || []),
    blocMemoire(job),
  ].join('\n');
}
const SETTINGS = JSON.stringify({
  permissions: { deny: ['Bash(git push:*)', 'Bash(sudo:*)', 'Bash(rm -rf /:*)', 'Bash(rm -rf ~:*)',
    'Bash(cloudflared:*)', 'Bash(ngrok:*)', 'Bash(npx localtunnel:*)', 'Bash(lt:*)', 'Bash(npx cloudflared:*)', 'Bash(ssh:*)'] },
});
const IMAGE_TYPES = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp' };

const jobs = new Map();
function runningCount() { let n = 0; for (const j of jobs.values()) if (!j.done) n++; return n; }

function toolSummary(name, input = {}) {
  const f = input.file_path || input.path || input.notebook_path || '';
  const short = s => String(s).replace(PROJETS + '/', '').slice(0, 120);
  switch (name) {
    case 'Read': return `Lit ${short(f)}`;
    case 'Write': return `Écrit ${short(f)}`;
    case 'Edit': case 'MultiEdit': case 'NotebookEdit': return `Modifie ${short(f)}`;
    case 'Bash': {
      const c = String(input.command || '');
      if (/^\s*capture\s/.test(c)) return 'Prend une capture d\'écran';
      if (/^\s*apercu-lancer\s/.test(c)) return 'Lance l\'aperçu';
      return `Commande : ${short(c)}`;
    }
    case 'Glob': return `Cherche des fichiers : ${short(input.pattern || '')}`;
    case 'Grep': return `Cherche « ${short(input.pattern || '')} »`;
    case 'WebFetch': return `Ouvre ${short(input.url || '')}`;
    case 'WebSearch': return `Cherche sur le web : ${short(input.query || '')}`;
    case 'TodoWrite': return 'Met à jour sa liste de tâches';
    case 'Task': case 'Agent': return 'Lance un assistant';
    default: return name;
  }
}

async function buildContent(project, text, attachments) {
  const content = [];
  const joints = [];
  for (const rel of attachments) {
    const real = await realInside(path.join(PROJETS, project), rel);
    if (!real) continue;
    const mime = IMAGE_TYPES[path.extname(real).toLowerCase()];
    const st = await fsp.stat(real).catch(() => null);
    if (mime && st && st.size <= 5 * 1024 * 1024) {
      content.push({ type: 'image', source: { type: 'base64', media_type: mime, data: (await fsp.readFile(real)).toString('base64') } });
    }
    joints.push(rel);
  }
  let t = text;
  if (joints.length) t += `\n\n(Fichiers joints, dans le dossier du projet : ${joints.join(', ')})`;
  content.push({ type: 'text', text: t });
  return content;
}

// Free Claude Code ne sait pas toujours rejouer une discussion quand le modèle a changé
// en cours de route (par exemple Gemini puis NVIDIA). Dans ce cas, on repart d'une session neuve
// en redonnant le fil de la discussion sous forme de texte.
const REPLAY_ERROR = /cannot be replayed|start a fresh (turn|conversation)|cannot continue through a different protocol/i;

// Liens de tunnels (trycloudflare, ngrok...) : interdits, et ceux des anciennes réponses sont morts.
const TUNNEL_URL = /https?:\/\/[a-z0-9.-]*(trycloudflare\.com|ngrok(-free)?\.(app|dev|io)|loca\.lt|localtunnel\.me|serveo\.net|pinggy\.(io|link)|lhr\.life)[^\s)\]"'<>]*/gi;
function sansTunnel(t, project) { return String(t).replace(TUNNEL_URL, m => `${APERCU_URL}/p/${encPath(project)}/` + m.replace(/^https?:\/\/[^/]+\/?/, '')); }
// Erreur de l'API (fcc) : on retente une fois avec une session neuve.
const API_ERROR = /API Error|server-side issue|inference gateway|\b5\d\d\b|overloaded|fcc:8082/i;

// ---------- limites des fournisseurs (429) ----------
const RATE_ERROR = /\b429\b|rate.?limit|quota|RESOURCE_EXHAUSTED|too many requests|free-models-per-day/i;
const CLE_ERROR = /api.?key|not configured|no credentials|unauthori[sz]ed|\b401\b|\b403\b|invalid.{0,20}key/i;
const limites = new Map(); // « fournisseur/modèle » -> heure (ms) où la limite est levée
const NOMS_FOURNISSEURS = { openrouter: 'open_router', open_router: 'open_router', nvidia: 'nvidia_nim', nvidia_nim: 'nvidia_nim', nim: 'nvidia_nim',
  gemini: 'gemini', google: 'gemini', groq: 'groq', kilo: 'kilo', llm7: 'llm7', mistral: 'mistral', cerebras: 'cerebras', deepseek: 'deepseek' };
function fournisseurDe(modele) { return String(modele || '').split('/')[0].toLowerCase(); }
const JOLIS_NOMS = { nvidia_nim: 'NVIDIA', gemini: 'Gemini', kilo: 'Kilo', llm7: 'LLM7', open_router: 'OpenRouter', groq: 'Groq', mistral: 'Mistral', cerebras: 'Cerebras', deepseek: 'DeepSeek' };
function nomCourt(modele) {
  if (!modele) return 'le modèle principal';
  const f = fournisseurDe(modele);
  return JOLIS_NOMS[f] || f.charAt(0).toUpperCase() + f.slice(1);
}
const majuscule = t => t.charAt(0).toUpperCase() + t.slice(1);
function finLimite(err) {
  const now = Date.now();
  let m = /X-RateLimit-Reset"?\s*[:=]\s*"?(\d{10,13})/i.exec(err);
  if (m) { let t = Number(m[1]); if (t < 1e12) t *= 1000; if (t > now) return t; }
  m = /retry[_ -]?(?:after|delay)"?\s*[:=]\s*"?(\d+(?:\.\d+)?)s?/i.exec(err);
  if (m) return now + Math.ceil(Number(m[1])) * 1000;
  m = /try again in (?:(\d+)h)?(?:(\d+)m)?(\d+(?:\.\d+)?)s/i.exec(err);
  if (m) return now + ((Number(m[1] || 0) * 3600) + (Number(m[2] || 0) * 60) + Math.ceil(Number(m[3]))) * 1000;
  if (/per-day|per day|daily|quotidien/i.test(err)) { const d = new Date(now); d.setUTCHours(24, 0, 0, 0); return d.getTime(); }
  return now + 60 * 1000;
}
function noterLimite(err, modele) {
  const fin = finLimite(err);
  const m = /Upstream provider\s+([A-Za-z0-9_-]+)/i.exec(err);
  const four = m ? (NOMS_FOURNISSEURS[m[1].toLowerCase()] || m[1].toLowerCase()) : (modele ? fournisseurDe(modele) : null);
  const touches = new Set();
  if (modele) touches.add(modele);
  if (four) for (const x of [...chaineSecours(), modeleImages()]) if (x && fournisseurDe(x) === four) touches.add(x);
  for (const x of touches) limites.set(x, Math.max(limites.get(x) || 0, fin));
  return { fin, four };
}
function estLimite(modele) { const t = limites.get(modele); return !!t && t > Date.now(); }
function heureLocale(t) { return new Date(t).toLocaleTimeString('fr-BE', { hour: '2-digit', minute: '2-digit', timeZone: process.env.TZ || 'Europe/Brussels' }); }

function resumeIA(cles) {
  const inst = fournisseursInstalles();
  const lignes = [];
  if (!inst.length) lignes.push(`Liste des fournisseurs pas encore lue dans Free Claude Code${catalogue.erreur ? ' (' + catalogue.erreur + ')' : ''}.`);
  else {
    lignes.push(`Fournisseurs d'IA installés dans Free Claude Code (${inst.length}) :`);
    for (const f of inst) {
      const ms = catalogue.modeles.filter(m => fournisseurDe(m.ref) === f);
      lignes.push(`- ${nomCourt(f + '/x')} (${f}) : ${ms.length} modèle(s), par exemple ${ms.slice(0, 3).map(m => m.ref).join(', ')}`);
    }
  }
  lignes.push('', 'Ordre de secours quand un fournisseur est plein : ' + chaineSecours().map(m => `${nomCourt(m)} (${m})`).join(' > '));
  lignes.push('Modèle pour les photos : ' + (modeleImages() || 'aucun'));
  const pleins = [...limites.entries()].filter(([, t]) => t > Date.now());
  lignes.push(pleins.length ? 'À leur limite en ce moment : ' + pleins.map(([m, t]) => `${m} (revient vers ${heureLocale(t)})`).join(', ') : 'Aucun fournisseur à sa limite en ce moment.');
  if (cles && cles.length) {
    lignes.push('', 'Fournisseurs possibles (✓ = clé déjà mise) et lien pour ajouter une clé :');
    for (const c of cles) lignes.push(`- ${c.cles ? '✓' : '✗'} ${c.label}${c.section && c.section !== c.label ? ' (' + c.section + ')' : ''} : [Ajouter une clé ${c.label}](#/cle/${c.key})${c.locked ? ' (fixée par le serveur, pas modifiable)' : ''}`);
  }
  lignes.push('', "Ajouter un fournisseur : donne-lui le lien « Ajouter une clé » ci-dessus (ou [Ajouter une clé](#/cle)). Il colle sa clé dans un formulaire protégé de l'appli, qui l'écrit directement dans Free Claude Code : tu ne la vois jamais. Ensuite le fournisseur entre tout seul dans l'ordre de secours (vérifie avec « fournisseurs-ia --rafraichir »).");
  return lignes.join('\n');
}

function transcript(conv, project, max = 14000) {
  const lines = [];
  for (const m of conv.messages.slice(0, -1)) {
    if (m.role === 'user') lines.push('Lui : ' + m.text + (m.attachments && m.attachments.length ? ` (fichiers joints : ${m.attachments.join(', ')})` : ''));
    else {
      const t = (m.parts || []).map(p => p.t === 'text' ? p.v : `[${p.v}]`).join('\n').trim();
      if (t && !REPLAY_ERROR.test(t) && !API_ERROR.test(t)) lines.push('Toi : ' + sansTunnel(t, project));
    }
  }
  let s = lines.join('\n\n');
  if (s.length > max) s = '…' + s.slice(-max);
  return s;
}

async function startJob(project, conv, text, attachments) {
  const job = { id: conv.id, project, events: [], listeners: new Set(), done: false, parts: [], proc: null, retried: false, essais: new Set(), attentes: 0 };
  // Apprentissage : sa correction ou sa préférence du jour devient une consigne pour cette réponse.
  job.echecs = []; job.outils = new Map(); job.aRetenu = false; job.consignesTour = [];
  verifierRetourGardien();
  const debut = String(text || '').slice(0, 600);
  if (CORRECTION_DEBUT.test(debut) || CORRECTION.test(debut)) job.consignesTour.push("CE TOUR-CI : son message ressemble à une correction. Corrige d'abord, puis note avec « retenir » la leçon à en tirer (ce que tu feras autrement la prochaine fois). Dis-lui en une phrase que tu l'as retenue.");
  else if (MEMORISER.test(debut)) job.consignesTour.push("CE TOUR-CI : s'il exprime une préférence ou une règle durable (« retiens », « à l'avenir », « toujours », « jamais »…), note-la avec « retenir --preference » et dis-lui en une phrase que c'est retenu.");
  jobs.set(conv.id, job);
  const emit = (ev) => { ev.n = job.events.length + 1; job.events.push(ev); for (const l of job.listeners) l(ev); };
  const addText = (t) => {
    if (/^API Error:/.test(t)) return; // l'erreur brute : l'appli affiche un message plus clair
    const last = job.parts[job.parts.length - 1];
    if (last && last.t === 'text') last.v += t; else job.parts.push({ t: 'text', v: t });
    emit({ type: 'text', text: t });
  };
  let content = await buildContent(project, text, attachments);
  if (content.some(c => c.type === 'image')) conv.vision = true;
  // Ancienne discussion qui contient des liens de tunnel : on la nettoie et on repart d'une session
  // neuve avec le fil nettoyé, pour que Claude ne recopie plus ces liens morts.
  const aTunnel = (m) => (m.parts || []).some(p => p.t === 'text' && (TUNNEL_URL.lastIndex = 0, TUNNEL_URL.test(p.v)));
  if (conv.sessionId && conv.messages.some(aTunnel)) {
    const fil = transcript(conv, project);
    for (const m of conv.messages) for (const p of (m.parts || [])) if (p.t === 'text') p.v = sansTunnel(p.v, project);
    conv.sessionId = null;
    const intro = `Voici notre discussion jusqu'ici. Les anciens liens de tunnel étaient morts et ont été remplacés par le lien d'aperçu :\n\n${fil}\n\n---\nSon nouveau message :\n`;
    content = content.map(c => c.type === 'text' ? { type: 'text', text: intro + c.text } : c);
  }

  // Modèle de départ : celui qui a marché la dernière fois, sauf s'il est à sa limite.
  const IMG = modeleImages();
  let depart = conv.modele || (conv.vision ? IMG : null) || null;
  if (IMG && content.some(c => c.type === 'image') && !estLimite(IMG)) depart = IMG;
  if (depart && estLimite(depart)) depart = chaineSecours().find(m => !estLimite(m) && m !== depart) || depart;
  const avecFil = (userContent, raison) => {
    const fil = transcript(conv, project);
    const intro = fil ? `Voici notre discussion jusqu'ici (${raison}) :\n\n${fil}\n\n---\nSon nouveau message :\n` : '';
    return userContent.map(c => c.type === 'text' ? { type: 'text', text: intro + c.text } : c);
  };
  if (depart !== (conv.modele || (conv.vision ? IMG : null) || null) && conv.sessionId) {
    conv.sessionId = null;
    content = avecFil(content, 'reprise avec un autre modèle');
  }

  const launch = (userContent, modele) => {
    job.modele = modele || null;
    job.attenteTimer = null;
    if (modele) job.essais.add(modele);
    let token = '';
    try { token = fs.readFileSync(TOKEN_FILE, 'utf8').trim(); } catch {}
    const env = {
      PATH: CLAUDE_PATH, HOME: CLAUDE_HOME, LANG: 'fr_FR.UTF-8', TZ: process.env.TZ || 'Europe/Brussels', ...ENV_OUTILS,
      ANTHROPIC_BASE_URL: FCC_URL, ANTHROPIC_AUTH_TOKEN: token || 'freecc',
      DISABLE_AUTOUPDATER: '1', DISABLE_TELEMETRY: '1', DISABLE_ERROR_REPORTING: '1',
      CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1', API_TIMEOUT_MS: '600000', CLAUDE_CODE_MAX_RETRIES: '4',
      PORT: String(DEV_PORT), APERCU_PROJET: project, BASE_DOMAIN: BASE,
    };
    const args = ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--include-partial-messages',
      '--permission-mode', 'bypassPermissions', '--settings', SETTINGS, '--append-system-prompt', systemPrompt(project, job)];
    if (modele) args.push('--model', modele);
    const resumed = conv.sessionId;
    if (resumed) args.push('--resume', resumed);
    const opts = { cwd: path.join(PROJETS, project), env, stdio: ['pipe', 'pipe', 'pipe'] };
    if (AS_ROOT) { opts.uid = CLAUDE_UID; opts.gid = SHARED_GID; }
    const proc = spawn('/bin/sh', ['-c', 'umask 002; exec "$0" "$@"', CLAUDE_BIN, ...args], opts);
    job.proc = proc;
    proc.stdin.on('error', () => {});
    proc.stdin.end(JSON.stringify({ type: 'user', message: { role: 'user', content: userContent } }) + '\n');
    let buf = ''; let errTail = ''; let curMsg = null; const streamed = new Set(); let resultErr = null; let newSession = null;
    proc.stdout.on('data', (chunk) => {
      buf += chunk.toString('utf8');
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
        if (!line) continue;
        let m; try { m = JSON.parse(line); } catch { continue; }
        if (m.session_id) newSession = m.session_id;
        if (m.type === 'system' && m.subtype === 'api_retry') {
          emit({ type: 'status', text: `Le serveur d'IA ne répond pas bien, nouvel essai (${m.attempt}/${m.max_retries})…` });
        } else if (m.type === 'stream_event' && m.event) {
          const e = m.event;
          if (e.type === 'message_start') curMsg = (e.message && e.message.id) || 'cur';
          if (e.type === 'content_block_delta' && e.delta && e.delta.type === 'text_delta' && e.delta.text) {
            if (curMsg) streamed.add(curMsg); addText(e.delta.text);
          }
        } else if (m.type === 'assistant' && m.message && Array.isArray(m.message.content)) {
          for (const b of m.message.content) {
            if (b.type === 'text' && b.text && !streamed.has(m.message.id) && !streamed.has('cur')) addText(b.text);
            if (b.type === 'tool_use') {
              const s = toolSummary(b.name, b.input);
              job.outils.set(b.id, s);
              if (b.name === 'Bash' && /(^|[;&|]\s*)(retenir|nouvelle-competence)\b/.test(String((b.input || {}).command || ''))) job.aRetenu = true;
              job.parts.push({ t: 'tool', v: s });
              emit({ type: 'tool', text: s });
            }
          }
        } else if (m.type === 'user' && m.message && Array.isArray(m.message.content)) {
          // Outil qui a échoué : gardé pour que Claude en tire une leçon s'il ne l'a pas fait lui-même.
          for (const c of m.message.content) {
            if (c.type !== 'tool_result' || !c.is_error) continue;
            const t = typeof c.content === 'string' ? c.content : (Array.isArray(c.content) ? c.content.map(x => x.text || '').join(' ') : '');
            if (job.echecs.length < 5) job.echecs.push(`${job.outils.get(c.tool_use_id) || 'Outil'} → ${t.replace(/\s+/g, ' ').slice(0, 200)}`);
          }
        } else if (m.type === 'result') {
          if (m.is_error || (m.subtype && m.subtype !== 'success')) resultErr = String(m.result || m.subtype || 'erreur');
          if (!job.parts.some(p => p.t === 'text') && m.result && !resultErr) addText(String(m.result));
        }
      }
    });
    proc.stderr.on('data', c => { errTail = (errTail + c.toString('utf8')).slice(-2000); });
    let closed = false;
    const finish = async (code) => {
      if (closed || job.done) return;
      closed = true;
      const allText = job.parts.filter(p => p.t === 'text').map(p => p.v).join('\n');
      const replayFail = REPLAY_ERROR.test(resultErr || '') || REPLAY_ERROR.test(allText) || REPLAY_ERROR.test(errTail);
      // Une discussion reprise (--resume) qui échoue sur une erreur du serveur d'IA : souvent un ancien
      // état Gemini que fcc refuse de rejouer. On retente une fois avec une session neuve.
      const apiFail = !!resumed && !!resultErr && API_ERROR.test(resultErr) && !RATE_ERROR.test(resultErr);
      if ((replayFail || apiFail) && !job.retried && !job.stopped) {
        // Nouvelle session, avec le fil de la discussion redonné en texte.
        job.retried = true;
        conv.sessionId = null;
        job.parts = [];
        emit({ type: 'reset' });
        launch(avecFil(userContent, 'reprise après un changement de modèle'), modele);
        return;
      }
      // Fournisseur à sa limite (429) : on passe au modèle suivant de la chaîne de secours.
      const errTexte = (resultErr || '') + '\n' + allText;
      const sansCle = !!modele && CLE_ERROR.test(errTexte) && !RATE_ERROR.test(errTexte);
      if (!job.stopped && (resultErr || code !== 0) && (RATE_ERROR.test(errTexte) || sansCle)) {
        // Fournisseur sans clé valable : on le saute pendant une heure.
        const { fin } = sansCle ? (limites.set(modele, Date.now() + 3600000), { fin: Date.now() + 3600000 }) : noterLimite(errTexte, modele);
        const suivant = chaineSecours().find(m => !estLimite(m) && !job.essais.has(m));
        if (suivant) {
          conv.sessionId = null;
          job.parts = [];
          emit({ type: 'reset' });
          emit({ type: 'status', text: majuscule(`${nomCourt(modele)} ${sansCle ? 'ne répond pas' : 'est à sa limite'}, je continue avec ${nomCourt(suivant)}…`) });
          launch(avecFil(userContent, 'reprise avec un autre modèle'), suivant);
          return;
        }
        // Tout est plein : si une limite se lève dans moins de 2 minutes, on attend et on réessaie.
        const prochaine = Math.min(fin, ...[...limites.values()].filter(t => t > Date.now()));
        const attente = prochaine - Date.now();
        if (attente > 0 && attente <= 120000 && job.attentes < 3) {
          job.attentes++;
          job.essais.clear();
          conv.sessionId = null;
          job.parts = [];
          emit({ type: 'reset' });
          emit({ type: 'status', text: `Tous les modèles sont occupés. Nouvel essai dans ${Math.ceil(attente / 1000)} secondes…` });
          const t = setTimeout(() => { if (!job.stopped) launch(avecFil(userContent, 'reprise après une attente'), chaineSecours().find(m => !estLimite(m)) || modele); else finish(0); }, attente + 1000);
          job.attenteTimer = t;
          closed = false; // finish pourra être rappelé si on arrête pendant l'attente
          return;
        }
        job.limiteTotale = prochaine;
      }
      job.done = true;
      if (!job.limiteTotale && !resultErr && job.modele !== undefined) conv.modele = job.modele;
      if (newSession) conv.sessionId = newSession;
      let error = null;
      if (job.stopped) error = 'Arrêté.';
      else if (job.limiteTotale) error = `Tous les modèles gratuits ont atteint leur limite pour le moment. Ça revient vers ${heureLocale(job.limiteTotale)}. Tu peux réessayer à ce moment-là. Pour ne plus attendre, on peut ajouter un autre fournisseur gratuit.`;
      else if (resultErr) error = REPLAY_ERROR.test(resultErr) ? 'Le modèle a changé en cours de route et la discussion n\'a pas pu reprendre. Commence une nouvelle discussion.' : resultErr;
      else if (code !== 0 && !job.parts.length) error = 'Claude n\'a pas pu répondre. ' + errTail.split('\n').filter(Boolean).slice(-2).join(' ');
      if (error && REPLAY_ERROR.test(allText)) job.parts = job.parts.filter(p => !(p.t === 'text' && REPLAY_ERROR.test(p.v)));
      if (job.limiteTotale) job.parts = job.parts.filter(p => !(p.t === 'text' && (API_ERROR.test(p.v) || RATE_ERROR.test(p.v))));
      for (const p of job.parts) if (p.t === 'text') p.v = sansTunnel(p.v, project);
      conv.messages.push({ role: 'assistant', parts: job.parts, error, at: Date.now() });
      try { await saveConv(project, conv); } catch (e) { console.error('[mobile] sauvegarde', e.message); }
      // Apprentissage : les erreurs vues dans le carnet sont traitées ; les échecs non notés sont gardés pour plus tard.
      if (!error) {
        if (job.vus && job.vus.length) { const e = lireEtat(); e.aAnalyser = (e.aAnalyser || []).filter(a => !job.vus.includes(a.quand)); ecrireEtat(e); }
        if (job.echecs.length && !job.aRetenu) aAnalyser(project, job.echecs.slice(-2).join(' | '));
      }
      if (error) emit({ type: 'error', text: error });
      emit({ type: 'done' });
      setTimeout(() => { if (jobs.get(conv.id) === job) jobs.delete(conv.id); }, 60000);
    };
    job.finirMaintenant = () => finish(0);
    proc.on('close', finish);
    proc.on('error', (e) => { errTail += e.message; finish(1); });
  };
  launch(content, depart);
  return job;
}

// ---------- fichiers statiques ----------
const MIME = { '.html': 'text/html; charset=utf-8', '.htm': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.webmanifest': 'application/manifest+json', '.png': 'image/png',
  '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.svg': 'image/svg+xml', '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8', '.md': 'text/plain; charset=utf-8', '.pdf': 'application/pdf', '.mp3': 'audio/mpeg', '.wav': 'audio/wav',
  '.ogg': 'audio/ogg', '.mp4': 'video/mp4', '.webm': 'video/webm', '.woff': 'font/woff', '.woff2': 'font/woff2', '.ttf': 'font/ttf',
  '.wasm': 'application/wasm', '.xml': 'application/xml', '.csv': 'text/csv; charset=utf-8' };

async function serveFile(res, f, { download = false, cache = 'no-cache' } = {}) {
  const st = await fsp.stat(f);
  const ext = path.extname(f).toLowerCase();
  const h = { 'Content-Type': MIME[ext] || 'application/octet-stream', 'Content-Length': st.size, 'Cache-Control': cache, 'X-Content-Type-Options': 'nosniff' };
  if (download) h['Content-Disposition'] = `attachment; filename*=UTF-8''${encodeURIComponent(path.basename(f))}`;
  res.writeHead(200, h);
  fs.createReadStream(f).pipe(res);
}

async function serveStatic(req, res, url) {
  const p = url.pathname === '/' ? '/index.html' : url.pathname;
  const f = insideDir(PUBLIC, decodeURIComponent(p).replace(/^\/+/, ''));
  if (f) {
    try { if ((await fsp.stat(f)).isFile()) return await serveFile(res, f, { cache: f.endsWith('.png') ? 'public, max-age=86400' : 'no-cache' }); } catch {}
  }
  if (!path.extname(p)) return serveFile(res, path.join(PUBLIC, 'index.html'));
  res.writeHead(404); res.end();
}

// ---------- aperçus (apercu.* et dev.*) ----------
function esc(s) { return String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }
function page(res, code, titre, html) {
  res.writeHead(code, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(`<!DOCTYPE html><html lang="fr"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${titre}</title>
<body style="font:17px/1.7 system-ui,sans-serif;background:#16181d;color:#eceef2;padding:24px;max-width:600px;margin:auto"><h2>${titre}</h2><div>${html}</div></body></html>`);
}

async function apercuGate(req, res, url) {
  if (url.pathname === '/__passe') {
    const t = url.searchParams.get('t') || ''; const r = url.searchParams.get('r') || '/';
    const [exp, sig] = t.split('.');
    if (!exp || Number(exp) < Date.now() || !sig || !safeEq(sig, sign('passe', exp, hostName(req)))) {
      page(res, 403, 'Lien expiré', 'Rouvre le lien depuis l\'appli Claude VPS.'); return false;
    }
    redirect(res, r.startsWith('/') && !r.startsWith('//') ? r : '/', { 'Set-Cookie': makeCookie() });
    return false;
  }
  if (isAuthed(req)) return true;
  redirect(res, `${APP_URL}/api/passe?r=${encodeURIComponent(`https://${hostName(req)}${url.pathname}${url.search}`)}`);
  return false;
}

async function serveApercu(req, res, url) {
  if (!(await apercuGate(req, res, url))) return;
  const parts = url.pathname.split('/').filter(Boolean).map(s => { try { return decodeURIComponent(s); } catch { return s; } });
  if (parts[0] !== 'p' || !parts[1]) {
    const list = (await fsp.readdir(PROJETS, { withFileTypes: true })).filter(d => d.isDirectory() && !d.name.startsWith('.'));
    return page(res, 200, 'Aperçus', list.map(d => `<a style="color:#f3b48a" href="/p/${encodeURIComponent(d.name)}/">${esc(d.name)}</a>`).join('<br>') || 'Aucun projet.');
  }
  const base = projectDir(parts[1]);
  if (!base) return page(res, 404, 'Projet introuvable', esc(parts[1]));
  const rel = parts.slice(2).join('/');
  if (rel.split('/').includes('.git')) return page(res, 403, 'Refusé', '');
  const real = await realInside(base, rel);
  if (!real) return page(res, 404, 'Introuvable', esc(rel || '/'));
  const st = await fsp.stat(real);
  if (st.isDirectory()) {
    if (!url.pathname.endsWith('/')) return redirect(res, url.pathname + '/' + url.search);
    const idx = path.join(real, 'index.html');
    if (fs.existsSync(idx)) return serveFile(res, idx);
    const items = (await fsp.readdir(real, { withFileTypes: true })).filter(d => d.name !== '.git')
      .map(d => `<a style="color:#f3b48a" href="${encodeURIComponent(d.name)}${d.isDirectory() ? '/' : ''}">${d.isDirectory() ? '📁' : '📄'} ${esc(d.name)}</a>`);
    return page(res, 200, esc(parts[1] + (rel ? ' / ' + rel : '')), items.join('<br>') || 'Dossier vide.');
  }
  return serveFile(res, real);
}

// L'aperçu serveur s'arrête quand le conteneur redémarre. On garde la dernière commande
// (écrite par apercu-lancer) et on la relance à la première visite du lien dev.
const APERCU_DERNIER = path.join(CLAUDE_HOME, '.apercu-dernier');
let relanceAt = 0; let relances = [];
function relancerApercu() {
  if (Date.now() - relanceAt < 20000) return true;
  relances = relances.filter(t => Date.now() - t < 600000);
  if (relances.length >= 3) return false; // l'app plante au démarrage : on n'insiste pas
  relances.push(Date.now());
  let cwd, cmd;
  try { [cwd, cmd] = fs.readFileSync(APERCU_DERNIER, 'utf8').split('\n'); } catch { return false; }
  if (!cwd || !cmd || !(cwd === PROJETS || cwd.startsWith(PROJETS + '/')) || !fs.existsSync(cwd)) return false;
  relanceAt = Date.now();
  const env = { PATH: CLAUDE_PATH, HOME: CLAUDE_HOME, LANG: 'fr_FR.UTF-8', TZ: process.env.TZ || 'Europe/Brussels', ...ENV_OUTILS, PORT: String(DEV_PORT), BASE_DOMAIN: BASE };
  const opts = { cwd, env, stdio: 'ignore', detached: true };
  if (AS_ROOT) { opts.uid = CLAUDE_UID; opts.gid = SHARED_GID; }
  try { const c = spawn('/bin/sh', ['-c', 'umask 002; exec apercu-lancer "$0"', cmd], opts); c.on('error', () => {}); c.unref(); } catch { return false; }
  return true;
}

function devProxy(req, res, url) {
  const headers = { ...req.headers, host: `127.0.0.1:${DEV_PORT}` };
  delete headers.cookie; // le cookie de l'appli reste chez nous
  const up = http.request({ host: '127.0.0.1', port: DEV_PORT, method: req.method, path: url.pathname + url.search, headers }, (r) => {
    res.writeHead(r.statusCode || 502, r.headers);
    r.pipe(res);
  });
  up.on('error', () => {
    if (res.headersSent) return res.end();
    if (relancerApercu()) {
      res.writeHead(503, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'Retry-After': '3' });
      return res.end('<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="refresh" content="3"><title>Démarrage…</title><body style="font-family:system-ui;background:#16181d;color:#eceef2;display:grid;place-items:center;min-height:90vh;text-align:center"><div><p style="font-size:20px">L\'app redémarre…</p><p style="color:#9aa1ad">La page se recharge toute seule dans quelques secondes.</p></div>');
    }
    page(res, 502, 'Aucun aperçu en cours', 'Aucune app ne tourne pour l\'instant. Demande à Claude de « lancer l\'aperçu », puis recharge cette page.');
  });
  req.pipe(up);
}

// ---------- API ----------
async function api(req, res, url) {
  const p = url.pathname;
  if (p === '/api/login' && req.method === 'POST') {
    const ip = clientIp(req); const f = fails.get(ip);
    if (f && f.until > Date.now()) return send(res, 429, { error: 'Trop d\'essais. Réessaie dans quelques minutes.' });
    const body = await readBody(req).catch(() => ({}));
    const h = crypto.createHash('sha256').update(String(body.password || '')).digest();
    await new Promise(r => setTimeout(r, 400));
    if (!crypto.timingSafeEqual(h, PW_HASH)) {
      const n = (f && f.at > Date.now() - 3600e3 ? f.n : 0) + 1;
      fails.set(ip, { n, at: Date.now(), until: n >= 5 ? Date.now() + 5 * 60e3 : 0 });
      return send(res, 401, { error: 'Mot de passe incorrect.' });
    }
    fails.delete(ip);
    return send(res, 200, { ok: true }, { 'Set-Cookie': makeCookie() });
  }
  if (p === '/api/logout' && req.method === 'POST') return send(res, 200, { ok: true }, { 'Set-Cookie': 'cs=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Lax' });
  if (p === '/api/passe' && req.method === 'GET') {
    const target = okRetour(url.searchParams.get('r') || '');
    if (!target) return page(res, 400, 'Lien refusé', '');
    if (!isAuthed(req)) return redirect(res, '/?retour=' + encodeURIComponent(target.href));
    const exp = Date.now() + 60e3;
    const t = `${exp}.${sign('passe', exp, target.hostname)}`;
    return redirect(res, `https://${target.hostname}/__passe?t=${t}&r=${encodeURIComponent(target.pathname + target.search)}`);
  }
  // Pour Claude lui-même (commande fournisseurs-ia), seulement depuis l'intérieur du conteneur.
  if (p === '/api/interne/ia' && !req.headers['x-forwarded-for'] && /^(::ffff:)?127\.0\.0\.1$|^::1$/.test(req.socket.remoteAddress || '')) {
    if (url.searchParams.get('rafraichir')) await chargerCatalogue();
    const cles = await champsCles().catch(() => null);
    res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
    return res.end(resumeIA(cles) + '\n');
  }
  if (!isAuthed(req)) return send(res, 401, { error: 'Connexion nécessaire.' });
  if (req.method === 'POST') {
    const origin = req.headers.origin;
    if (origin && new URL(origin).host !== req.headers.host) return send(res, 403, { error: 'Origine refusée.' });
  }

  if (p === '/api/me') {
    let maj = null; try { maj = JSON.parse(fs.readFileSync(RESULTAT_MAJ, 'utf8')); } catch {}
    const prop = lireEtat().proposition;
    return send(res, 200, { ok: true, apercu: APERCU_URL, dev: DEV_URL, github: !!GITHUB_TOKEN, maj, proposition: prop && prop.statut === 'nouvelle' ? prop : null });
  }

  if (p === '/api/config' && req.method === 'GET') {
    if (url.searchParams.get('rafraichir')) await chargerCatalogue();
    return send(res, 200, { texte: resumeIA(), fournisseurs: fournisseursInstalles(), chaine: chaineSecours(), modeleImages: modeleImages(),
      limites: Object.fromEntries([...limites.entries()].filter(([, t]) => t > Date.now())) });
  }
  if (p === '/api/fournisseurs/liste' && req.method === 'GET') {
    try {
      const cles = await champsCles();
      return send(res, 200, { fournisseurs: cles.map(({ key, label, section, cles: n, locked }) => ({ key, label, section, cles: n, locked })) });
    } catch (e) { return send(res, 502, { error: e.message }); }
  }
  if (p === '/api/fournisseurs/cle' && req.method === 'POST') {
    const body = await readBody(req, 20000).catch(() => ({}));
    const key = String(body.key || '');
    const valeur = String(body.valeur || '').trim();
    if (!/^[A-Z0-9_]{3,80}$/.test(key)) return send(res, 400, { error: 'Choisis un fournisseur.' });
    if (!valeur || valeur.length > 4000 || /\s/.test(valeur)) return send(res, 400, { error: 'Colle la clé (sans espace).' });
    try {
      const r = await ajouterCle(key, valeur);
      await chargerCatalogue();
      const inst = fournisseursInstalles();
      return send(res, 200, { ok: true, message: `Clé ${r.label} ajoutée dans Free Claude Code.` + (r.avertissement ? ' ' + r.avertissement : ''), fournisseurs: inst.length, chaine: chaineSecours().map(nomCourt) });
    } catch (e) {
      console.error('[mobile] ajout de clé refusé pour ' + key); // jamais la clé elle-même
      return send(res, 400, { error: enFrancais(e.message) });
    }
  }
  // ---------- « Ce que Claude a appris » ----------
  if (p === '/api/memoire' && req.method === 'GET') {
    const e = lireEtat();
    const du = await run('du', ['-sh', OUTILS]).catch(() => ({ out: '' }));
    return send(res, 200, { preferences: lignesDe(F_PREFS), lecons: lignesDe(F_LECONS), competences: competences(), extensions: extensions(),
      taille: (du.out || '').split(/\s/)[0] || '0', aAnalyser: (e.aAnalyser || []).length, proposition: e.proposition || null,
      dernierBilan: e.dernierBilan || 0, dernierBilanResultat: e.dernierBilanResultat || '', bilanEnCours, moi: !!projectDir(PROJET_MOI) });
  }
  if (p === '/api/memoire/ajouter' && req.method === 'POST') {
    const body = await readBody(req);
    try { ajouterAuCarnet(body.type === 'preference' ? F_PREFS : F_LECONS, body.texte); } catch (x) { return send(res, 400, { error: x.message }); }
    return send(res, 200, { ok: true });
  }
  if (p === '/api/memoire/supprimer' && req.method === 'POST') {
    const body = await readBody(req);
    if (body.type === 'competence') {
      const nom = String(body.nom || '');
      if (!/^[a-z0-9][a-z0-9-]{0,63}$/.test(nom) || !fs.existsSync(path.join(SKILLS, nom))) return send(res, 404, { error: 'Compétence introuvable.' });
      await fsp.rm(path.join(SKILLS, nom), { recursive: true, force: true });
      return send(res, 200, { ok: true });
    }
    const f = body.type === 'preference' ? F_PREFS : F_LECONS;
    try { if (!retirerDuCarnet(f, String(body.texte || ''))) return send(res, 404, { error: 'Déjà effacé.' }); } catch { return send(res, 404, { error: 'Carnet introuvable.' }); }
    return send(res, 200, { ok: true });
  }
  if (p === '/api/memoire/bilan' && req.method === 'POST') {
    if (bilanEnCours) return send(res, 409, { error: 'Le ménage est déjà en cours.' });
    bilan(true);
    return send(res, 200, { ok: true });
  }
  if (p === '/api/proposition' && req.method === 'POST') {
    const body = await readBody(req);
    const e = lireEtat();
    if (!e.proposition) return send(res, 404, { error: 'Pas de proposition.' });
    if (body.reponse === 'oui') {
      if (!projectDir(PROJET_MOI)) return send(res, 409, { error: 'Le projet « ' + PROJET_MOI + ' » n\'existe pas encore.' });
      e.proposition.statut = 'acceptée'; ecrireEtat(e);
      return send(res, 200, { ok: true, projet: PROJET_MOI, texte: e.proposition.texte });
    }
    if (body.reponse === 'non') {
      try { ajouterAuCarnet(F_LECONS, 'Il a refusé cette idée, ne la repropose pas : ' + e.proposition.texte.replace(/\s+/g, ' ').slice(0, 300)); } catch {}
      e.proposition = null; ecrireEtat(e);
      return send(res, 200, { ok: true });
    }
    return send(res, 400, { error: 'Réponse invalide.' });
  }
  if (p === '/api/projects' && req.method === 'GET') {
    const list = [];
    for (const d of await fsp.readdir(PROJETS, { withFileTypes: true })) {
      if (!d.isDirectory() || d.name.startsWith('.')) continue;
      let updated = 0;
      try { updated = (await fsp.stat(path.join(PROJETS, d.name))).mtimeMs; } catch {}
      try { for (const c of await fsp.readdir(convDir(d.name))) updated = Math.max(updated, (await fsp.stat(path.join(convDir(d.name), c))).mtimeMs); } catch {}
      list.push({ name: d.name, updated, git: fs.existsSync(path.join(PROJETS, d.name, '.git')) });
    }
    list.sort((a, b) => b.updated - a.updated);
    return send(res, 200, { projects: list });
  }
  if (p === '/api/projects' && req.method === 'POST') {
    const body = await readBody(req);
    const repo = String(body.repo || '').trim();
    let name = cleanName(body.name);
    let remote = null;
    if (repo) {
      const m = /^(?:https:\/\/github\.com\/)?(?:([\w.-]+)\/)?([\w.-]+?)(?:\.git)?\/?$/.exec(repo);
      if (!m) return send(res, 400, { error: 'Dépôt GitHub invalide. Exemple : app-courses' });
      remote = `https://github.com/${m[1] || GITHUB_OWNER}/${m[2]}.git`;
      if (!name) name = cleanName(m[2]);
    }
    if (!name) return send(res, 400, { error: 'Nom invalide : lettres, chiffres, espaces et tirets seulement (60 caractères au plus).' });
    const dir = path.join(PROJETS, name);
    if (fs.existsSync(dir)) return send(res, 409, { error: 'Ce projet existe déjà.' });
    if (remote) {
      let r = await run('git', ['clone', '--quiet', remote, dir], { cwd: PROJETS, env: gitAuthEnv(remote), timeout: 300000 });
      if (r.code !== 0 && GITHUB_TOKEN) { // dépôt public : on réessaie sans la clé
        await fsp.rm(dir, { recursive: true, force: true }).catch(() => {});
        r = await run('git', ['clone', '--quiet', remote, dir], { cwd: PROJETS, timeout: 300000 });
      }
      if (r.code !== 0) {
        await fsp.rm(dir, { recursive: true, force: true }).catch(() => {});
        const why = /not found|could not read|Authentication/i.test(r.err) ? (GITHUB_TOKEN ? 'Dépôt introuvable, ou la clé GitHub n\'y a pas accès.' : 'Dépôt introuvable (s\'il est privé, il faut la clé GitHub).') : hideToken(r.err).slice(-300);
        return send(res, 400, { error: 'Copie impossible. ' + why });
      }
      await run('sh', ['-c', 'chmod -R g+rwX "$0" && find "$0" -type d -exec chmod g+s {} +', dir]);
    } else {
      await fsp.mkdir(dir);
      await shareOwner(dir, 0o2775);
    }
    return send(res, 200, { name });
  }
  if (p === '/api/projects/delete' && req.method === 'POST') {
    // Supprime un projet. mode « effacer » : dossier et discussions effacés pour de bon.
    // mode « corbeille » : tout est mis de côté dans Projets/.corbeille (récupérable depuis le bureau).
    const body = await readBody(req);
    const name = cleanName(body.name);
    const dir = projectDir(name);
    if (!dir) return send(res, 404, { error: 'Projet introuvable.' });
    if (body.mode !== 'effacer' && body.mode !== 'corbeille') return send(res, 400, { error: 'Choix invalide.' });
    for (const j of jobs.values()) if (!j.done && j.project === name) return send(res, 409, { error: 'Claude travaille encore dans ce projet. Attends la fin ou arrête-le.' });
    // L'aperçu serveur tourne peut-être dans ce projet : on l'arrête.
    try {
      const pid = Number(fs.readFileSync('/tmp/apercu/pid', 'utf8').trim());
      const cwd = fs.readlinkSync(`/proc/${pid}/cwd`);
      if (pid > 1 && (cwd === dir || cwd.startsWith(dir + '/'))) { try { process.kill(-pid, 'SIGTERM'); } catch { process.kill(pid, 'SIGTERM'); } }
    } catch {}
    const conv = convDir(name);
    if (body.mode === 'effacer') {
      await fsp.rm(dir, { recursive: true, force: true });
      await fsp.rm(conv, { recursive: true, force: true });
      return send(res, 200, { ok: true });
    }
    const stamp = new Date().toLocaleString('sv-SE', { timeZone: process.env.TZ || 'Europe/Brussels' }).slice(0, 16).replace(/[-:]/g, '').replace(' ', '-');
    const corb = path.join(PROJETS, '.corbeille');
    await fsp.mkdir(corb, { recursive: true });
    await shareOwner(corb, 0o2775).catch(() => {});
    const cible = path.join(corb, `${name} (${stamp})`);
    await fsp.rename(dir, cible);
    if (fs.existsSync(conv)) await fsp.rename(conv, path.join(cible, '.discussions')).catch(() => {});
    return send(res, 200, { ok: true, corbeille: `.corbeille/${name} (${stamp})` });
  }
  if (p === '/api/conversations' && req.method === 'GET') {
    const project = url.searchParams.get('project');
    if (!projectDir(project)) return send(res, 404, { error: 'Projet introuvable.' });
    const out = [];
    try {
      for (const f of await fsp.readdir(convDir(project))) {
        if (!f.endsWith('.json')) continue;
        try { const c = JSON.parse(await fsp.readFile(path.join(convDir(project), f), 'utf8'));
          out.push({ id: c.id, title: c.title, updated: c.updated, running: !!(jobs.get(c.id) && !jobs.get(c.id).done) }); } catch {}
      }
    } catch {}
    out.sort((a, b) => b.updated - a.updated);
    return send(res, 200, { conversations: out });
  }
  if (p === '/api/conversation' && req.method === 'GET') {
    const project = url.searchParams.get('project'); const id = url.searchParams.get('id');
    if (!projectDir(project) || !validId(id)) return send(res, 404, { error: 'Introuvable.' });
    const c = await loadConv(project, id);
    if (!c) return send(res, 404, { error: 'Introuvable.' });
    const j = jobs.get(id);
    return send(res, 200, { id: c.id, title: c.title, messages: c.messages, running: !!(j && !j.done) });
  }
  if (p === '/api/conversation/delete' && req.method === 'POST') {
    const body = await readBody(req);
    if (!projectDir(body.project) || !validId(body.id)) return send(res, 404, { error: 'Introuvable.' });
    const j = jobs.get(body.id); if (j && !j.done) return send(res, 409, { error: 'Claude travaille encore dans cette discussion.' });
    await fsp.rm(path.join(convDir(body.project), body.id + '.json'), { force: true });
    return send(res, 200, { ok: true });
  }
  if (p === '/api/upload' && req.method === 'POST') {
    const base = projectDir(url.searchParams.get('project'));
    if (!base) return send(res, 404, { error: 'Projet introuvable.' });
    const data = await readRaw(req, 30 * 1024 * 1024);
    if (!data.length) return send(res, 400, { error: 'Fichier vide.' });
    const dir = path.join(base, RECUS);
    if (!fs.existsSync(dir)) { await fsp.mkdir(dir); await shareOwner(dir, 0o2775); }
    const d = new Date(); const pad = n => String(n).padStart(2, '0');
    const stamp = `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
    const name = `${stamp}-${crypto.randomBytes(2).toString('hex')}-${cleanFileName(url.searchParams.get('name'))}`;
    const f = path.join(dir, name);
    await fsp.writeFile(f, data, { flag: 'wx' });
    await shareOwner(f, 0o664);
    return send(res, 200, { path: `${RECUS}/${name}`, image: !!IMAGE_TYPES[path.extname(name).toLowerCase()], size: data.length });
  }
  if (p === '/api/chat' && req.method === 'POST') {
    const body = await readBody(req);
    const project = cleanName(body.project);
    const text = String(body.message || '').trim();
    const attachments = (Array.isArray(body.attachments) ? body.attachments : []).map(String).slice(0, 10);
    if (!project || !projectDir(project)) return send(res, 404, { error: 'Projet introuvable.' });
    if (!text && !attachments.length) return send(res, 400, { error: 'Message vide.' });
    if (text.length > 50000) return send(res, 400, { error: 'Message trop long.' });
    let conv;
    if (body.id) {
      if (!validId(body.id) || !(conv = await loadConv(project, body.id))) return send(res, 404, { error: 'Discussion introuvable.' });
      const j = jobs.get(conv.id); if (j && !j.done) return send(res, 409, { error: 'Claude travaille encore. Attends la fin ou arrête-le.' });
    } else {
      conv = { id: crypto.randomBytes(8).toString('hex'), title: (text || 'Fichiers joints').replace(/\s+/g, ' ').slice(0, 60), created: Date.now(), sessionId: null, messages: [] };
    }
    if (runningCount() >= MAX_JOBS) return send(res, 429, { error: 'Claude travaille déjà sur d\'autres discussions. Réessaie dans un moment.' });
    const msg = text || 'Regarde les fichiers joints.';
    conv.messages.push({ role: 'user', text: msg, attachments, at: Date.now() });
    await saveConv(project, conv);
    await startJob(project, conv, msg, attachments);
    return send(res, 200, { id: conv.id });
  }
  if (p === '/api/stop' && req.method === 'POST') {
    const body = await readBody(req);
    const j = jobs.get(String(body.id || ''));
    if (j && !j.done && j.attenteTimer) { j.stopped = true; clearTimeout(j.attenteTimer); j.attenteTimer = null; j.finirMaintenant(); }
    else if (j && !j.done && j.proc) { j.stopped = true; j.proc.kill('SIGTERM'); setTimeout(() => { if (!j.done) j.proc.kill('SIGKILL'); }, 5000); }
    return send(res, 200, { ok: true });
  }
  if (p === '/api/stream' && req.method === 'GET') {
    const j = jobs.get(String(url.searchParams.get('id') || ''));
    res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-store', 'X-Accel-Buffering': 'no', Connection: 'keep-alive' });
    const write = ev => res.write(`id: ${ev.n || 0}\ndata: ${JSON.stringify(ev)}\n\n`);
    if (!j) { write({ type: 'done' }); return res.end(); }
    const last = Number(req.headers['last-event-id'] || url.searchParams.get('from') || 0);
    for (const ev of j.events) if (ev.n > last) write(ev);
    if (j.done) return res.end();
    const l = ev => { write(ev); if (ev.type === 'done') res.end(); };
    j.listeners.add(l);
    const ping = setInterval(() => res.write(': ping\n\n'), 20000);
    req.on('close', () => { j.listeners.delete(l); clearInterval(ping); });
    return;
  }
  if (p === '/api/files' && req.method === 'GET') {
    const base = projectDir(url.searchParams.get('project'));
    if (!base) return send(res, 404, { error: 'Projet introuvable.' });
    const real = await realInside(base, url.searchParams.get('path') || '');
    if (!real) return send(res, 404, { error: 'Introuvable.' });
    const st = await fsp.stat(real);
    if (st.isDirectory()) {
      const entries = [];
      for (const d of await fsp.readdir(real, { withFileTypes: true })) {
        if (d.name === '.git') continue;
        let size = 0; try { if (d.isFile()) size = (await fsp.stat(path.join(real, d.name))).size; } catch {}
        entries.push({ name: d.name, dir: d.isDirectory(), size });
      }
      entries.sort((a, b) => (b.dir - a.dir) || a.name.localeCompare(b.name, 'fr'));
      return send(res, 200, { type: 'dir', entries });
    }
    const ext = path.extname(real).toLowerCase();
    if (IMAGE_TYPES[ext] || ext === '.svg') return send(res, 200, { type: 'file', size: st.size, image: true });
    if (st.size > 300000) return send(res, 200, { type: 'file', size: st.size, tooBig: true });
    const data = await fsp.readFile(real);
    if (data.includes(0)) return send(res, 200, { type: 'file', size: st.size, binary: true });
    return send(res, 200, { type: 'file', size: st.size, content: data.toString('utf8') });
  }
  if (p === '/api/raw' && req.method === 'GET') {
    const project = url.searchParams.get('project');
    const base = projectDir(project);
    let rel = String(url.searchParams.get('path') || '');
    if (base && rel.startsWith(base + '/')) rel = rel.slice(base.length + 1);
    const real = base && await realInside(base, rel);
    if (!real || !(await fsp.stat(real)).isFile()) { res.writeHead(404); return res.end(); }
    return serveFile(res, real, { download: url.searchParams.get('dl') === '1', cache: 'private, max-age=60' });
  }
  if (p === '/api/git' && req.method === 'GET') {
    const base = projectDir(url.searchParams.get('project'));
    if (!base) return send(res, 404, { error: 'Projet introuvable.' });
    if (!fs.existsSync(path.join(base, '.git'))) return send(res, 200, { repo: false, github: !!GITHUB_TOKEN });
    const g = (...a) => run('git', a, { cwd: base });
    const [branch, remote, status, last, ahead] = await Promise.all([
      g('rev-parse', '--abbrev-ref', 'HEAD'), g('remote', 'get-url', 'origin'), g('status', '--porcelain'),
      g('log', '-1', '--format=%s (%cr)'), g('rev-list', '--count', '@{u}..HEAD')]);
    const changes = status.out ? status.out.split('\n').map(l => ({ code: l.slice(0, 2).trim(), file: l.slice(3) })) : [];
    return send(res, 200, { repo: true, github: !!GITHUB_TOKEN, branch: branch.out, remote: hideToken(remote.out), changes,
      ahead: ahead.code === 0 ? Number(ahead.out) : null, last: last.out });
  }
  if (p === '/api/git/publish' && req.method === 'POST') {
    const body = await readBody(req);
    const base = projectDir(body.project);
    if (!base || !fs.existsSync(path.join(base, '.git'))) return send(res, 404, { error: 'Ce projet n\'est pas relié à GitHub.' });
    if ([...jobs.values()].some(x => !x.done && x.project === cleanName(body.project))) return send(res, 409, { error: 'Claude travaille encore dans ce projet. Attends la fin.' });
    const g = (a, env) => run('git', a, { cwd: base, env, timeout: 300000 });
    const remote = (await g(['remote', 'get-url', 'origin'])).out;
    if ((await g(['status', '--porcelain'])).out) {
      await g(['add', '-A']);
      const msg = String(body.message || '').trim().slice(0, 200) || 'Mise à jour depuis Claude VPS';
      const c = await g(['commit', '-q', '-m', msg]);
      if (c.code !== 0) return send(res, 500, { error: 'Enregistrement impossible : ' + (c.err || c.out).slice(-300) });
    }
    const branch = (await g(['rev-parse', '--abbrev-ref', 'HEAD'])).out || 'main';
    const push = await g(['push', '-u', 'origin', 'HEAD:' + branch], gitAuthEnv(remote));
    if (push.code !== 0) {
      const e = hideToken(push.err);
      let why = e.slice(-400);
      if (/Authentication|could not read Username|403|denied/i.test(e)) why = GITHUB_TOKEN ? 'la clé GitHub n\'a pas le droit d\'écrire dans ce dépôt.' : 'il manque la clé GitHub (GITHUB_TOKEN dans Coolify).';
      else if (/rejected|fetch first|non-fast-forward/i.test(e)) why = 'GitHub a des changements plus récents. Demande à Claude de récupérer la dernière version (git pull), puis réessaie.';
      return send(res, 500, { error: 'Mise en ligne impossible : ' + why });
    }
    return send(res, 200, { ok: true, branch });
  }
  send(res, 404, { error: 'Inconnu.' });
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  try {
    const kind = hostKind(req);
    if (kind === 'apercu') return await serveApercu(req, res, url);
    if (kind === 'dev') { if (await apercuGate(req, res, url)) devProxy(req, res, url); return; }
    if (url.pathname.startsWith('/api/')) await api(req, res, url);
    else await serveStatic(req, res, url);
  } catch (e) {
    console.error('[mobile]', e.message);
    if (!res.headersSent) send(res, 500, { error: e.message === 'Fichier trop gros.' ? e.message : 'Erreur du serveur.' }); else res.end();
  }
});
// WebSocket de l'aperçu (rechargement automatique de Vite, etc.)
server.on('upgrade', (req, socket, head) => {
  if (hostKind(req) !== 'dev' || !isAuthed(req)) { socket.destroy(); return; }
  const up = net.connect(DEV_PORT, '127.0.0.1', () => {
    const lines = [`${req.method} ${req.url} HTTP/1.1`];
    for (let i = 0; i < req.rawHeaders.length; i += 2) {
      const k = req.rawHeaders[i];
      if (/^cookie$/i.test(k)) continue;
      lines.push(`${k}: ${/^host$/i.test(k) ? '127.0.0.1:' + DEV_PORT : req.rawHeaders[i + 1]}`);
    }
    up.write(lines.join('\r\n') + '\r\n\r\n');
    if (head && head.length) up.write(head);
    up.pipe(socket); socket.pipe(up);
  });
  up.on('error', () => socket.destroy()); socket.on('error', () => up.destroy());
});
server.listen(PORT, () => console.log(`[mobile] prêt sur le port ${PORT}`));
process.on('SIGTERM', () => { for (const j of jobs.values()) if (!j.done && j.proc) j.proc.kill('SIGTERM'); server.close(); setTimeout(() => process.exit(0), 3000); });
