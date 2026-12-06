// Claude mobile (elproduktor) : une petite appli pour le téléphone qui pilote Claude Code
// sur le VPS, branché sur Free Claude Code (fcc:8082). Aucun secret dans ce fichier.
'use strict';
const http = require('http');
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
const COOKIE_DAYS = 90;
const CONV_DIR = path.join(DATA, 'conversations');

// Le mot de passe vient de Coolify. On ne garde que son empreinte, puis on l'efface de l'environnement.
const PASSWORD = process.env.MOBILE_PASSWORD || '';
delete process.env.MOBILE_PASSWORD;
delete process.env.PASSWORD;
if (!PASSWORD) { console.error('[mobile] MOBILE_PASSWORD manquant'); process.exit(1); }
const PW_HASH = crypto.createHash('sha256').update(PASSWORD).digest();

fs.mkdirSync(DATA, { recursive: true });
fs.mkdirSync(PROJETS, { recursive: true });
fs.mkdirSync(CONV_DIR, { recursive: true });
const SECRET_FILE = path.join(DATA, '.cle-session');
if (!fs.existsSync(SECRET_FILE)) fs.writeFileSync(SECRET_FILE, crypto.randomBytes(32).toString('hex'), { mode: 0o600 });
const SECRET = fs.readFileSync(SECRET_FILE, 'utf8').trim();

// ---------- session (cookie signé) ----------
function sign(exp) {
  return crypto.createHmac('sha256', SECRET).update(String(exp)).update(PW_HASH).digest('base64url');
}
function makeCookie() {
  const exp = Date.now() + COOKIE_DAYS * 864e5;
  return `cs=${exp}.${sign(exp)}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${COOKIE_DAYS * 86400}`;
}
function isAuthed(req) {
  const m = /(?:^|;\s*)cs=(\d+)\.([\w-]+)/.exec(req.headers.cookie || '');
  if (!m) return false;
  if (Number(m[1]) < Date.now()) return false;
  const a = Buffer.from(m[2]); const b = Buffer.from(sign(m[1]));
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}
const fails = new Map(); // ip -> {n, until}
function clientIp(req) {
  return String(req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').split(',')[0].trim();
}

// ---------- outils ----------
function send(res, code, obj, headers = {}) {
  const body = JSON.stringify(obj);
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...headers });
  res.end(body);
}
function readBody(req, max = 200000) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on('data', c => { size += c.length; if (size > max) { reject(new Error('trop gros')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => { try { resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {}); } catch (e) { reject(e); } });
    req.on('error', reject);
  });
}
function cleanName(name) {
  name = String(name || '').normalize('NFC').trim().replace(/\s+/g, ' ');
  if (!name || name.length > 60) return null;
  if (!/^[\p{L}\p{N} _.\-()]+$/u.test(name) || name.startsWith('.')) return null;
  return name;
}
function projectDir(name) {
  const n = cleanName(name);
  if (!n) return null;
  const dir = path.join(PROJETS, n);
  return fs.existsSync(dir) && fs.statSync(dir).isDirectory() ? dir : null;
}
function convDir(project) { return path.join(CONV_DIR, Buffer.from(project).toString('base64url')); }
function validId(id) { return /^[a-z0-9]{8,40}$/.test(String(id || '')); }
async function loadConv(project, id) {
  try { return JSON.parse(await fsp.readFile(path.join(convDir(project), id + '.json'), 'utf8')); } catch { return null; }
}
async function saveConv(project, conv) {
  const dir = convDir(project);
  await fsp.mkdir(dir, { recursive: true });
  conv.updated = Date.now();
  const f = path.join(dir, conv.id + '.json');
  await fsp.writeFile(f + '.tmp', JSON.stringify(conv));
  await fsp.rename(f + '.tmp', f);
}
function insideDir(base, rel) {
  const p = path.resolve(base, '.' + path.sep + String(rel || ''));
  return p === base || p.startsWith(base + path.sep) ? p : null;
}

// ---------- Claude Code ----------
const SYSTEM = [
  "Tu es Claude, et tu travailles pour elproduktor depuis son téléphone, sur son serveur (VPS).",
  "Réponds toujours en français simple, avec des phrases courtes : il débute en informatique et lit sur un petit écran.",
  "Tu travailles dans le dossier du projet en cours. Ne sors pas de ce dossier.",
  "Ne mets jamais de mot de passe, de clé API ni de jeton dans un fichier ou une réponse.",
  "Avant de supprimer un fichier ou de faire un changement important, explique ce que tu vas faire et attends son accord dans le message suivant.",
  "Ne fais pas de git push : la mise en ligne se fera plus tard avec un bouton dédié.",
  "La marque est « elproduktor ». N'écris jamais son vrai nom.",
].join(' ');
const SETTINGS = JSON.stringify({
  permissions: { deny: ['Bash(git push:*)', 'Bash(sudo:*)', 'Bash(rm -rf /:*)', 'Bash(rm -rf ~:*)'] },
});

const jobs = new Map(); // convId -> job
function runningCount() { let n = 0; for (const j of jobs.values()) if (!j.done) n++; return n; }

function toolSummary(name, input = {}) {
  const f = input.file_path || input.path || input.notebook_path || '';
  const short = s => String(s).replace(PROJETS + '/', '').slice(0, 120);
  switch (name) {
    case 'Read': return `Lit ${short(f)}`;
    case 'Write': return `Écrit ${short(f)}`;
    case 'Edit': case 'MultiEdit': case 'NotebookEdit': return `Modifie ${short(f)}`;
    case 'Bash': return `Commande : ${short(input.command || '')}`;
    case 'Glob': return `Cherche des fichiers : ${short(input.pattern || '')}`;
    case 'Grep': return `Cherche « ${short(input.pattern || '')} »`;
    case 'WebFetch': return `Ouvre ${short(input.url || '')}`;
    case 'WebSearch': return `Cherche sur le web : ${short(input.query || '')}`;
    case 'TodoWrite': return 'Met à jour sa liste de tâches';
    case 'Task': case 'Agent': return 'Lance un assistant';
    default: return name;
  }
}

function startJob(project, conv, text) {
  const job = { id: conv.id, project, events: [], listeners: new Set(), done: false, parts: [], proc: null };
  jobs.set(conv.id, job);
  const emit = (ev) => {
    ev.n = job.events.length + 1;
    job.events.push(ev);
    for (const l of job.listeners) l(ev);
  };
  const addText = (t) => {
    const last = job.parts[job.parts.length - 1];
    if (last && last.t === 'text') last.v += t; else job.parts.push({ t: 'text', v: t });
    emit({ type: 'text', text: t });
  };
  let token = '';
  try { token = fs.readFileSync(TOKEN_FILE, 'utf8').trim(); } catch {}
  const env = {
    PATH: process.env.PATH, HOME: DATA, LANG: 'fr_FR.UTF-8', TZ: process.env.TZ || 'Europe/Brussels',
    ANTHROPIC_BASE_URL: FCC_URL, ANTHROPIC_AUTH_TOKEN: token || 'freecc',
    DISABLE_AUTOUPDATER: '1', DISABLE_TELEMETRY: '1', DISABLE_ERROR_REPORTING: '1',
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1', API_TIMEOUT_MS: '600000',
  };
  const args = ['-p', '--output-format', 'stream-json', '--verbose', '--include-partial-messages',
    '--permission-mode', 'bypassPermissions', '--settings', SETTINGS, '--append-system-prompt', SYSTEM];
  if (conv.sessionId) args.push('--resume', conv.sessionId);
  const proc = spawn(CLAUDE_BIN, args, { cwd: path.join(PROJETS, project), env, stdio: ['pipe', 'pipe', 'pipe'] });
  job.proc = proc;
  proc.stdin.end(text);
  let buf = ''; let errTail = ''; let curMsg = null; const streamed = new Set(); let resultErr = null;
  proc.stdout.on('data', (chunk) => {
    buf += chunk.toString('utf8');
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
      if (!line) continue;
      let m; try { m = JSON.parse(line); } catch { continue; }
      if (m.session_id && !conv.sessionId) conv.sessionId = m.session_id;
      if (m.type === 'stream_event' && m.event) {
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
            job.parts.push({ t: 'tool', v: s });
            emit({ type: 'tool', text: s });
          }
        }
      } else if (m.type === 'result') {
        if (m.session_id) conv.sessionId = m.session_id;
        if (m.is_error || (m.subtype && m.subtype !== 'success')) resultErr = String(m.result || m.subtype || 'erreur');
        if (!job.parts.some(p => p.t === 'text') && m.result && !resultErr) addText(String(m.result));
      }
    }
  });
  proc.stderr.on('data', c => { errTail = (errTail + c.toString('utf8')).slice(-2000); });
  const finish = async (code) => {
    if (job.done) return;
    job.done = true;
    let error = null;
    if (job.stopped) error = 'Arrêté.';
    else if (resultErr) error = resultErr;
    else if (code !== 0 && !job.parts.length) error = 'Claude n\'a pas pu répondre. ' + errTail.split('\n').filter(Boolean).slice(-2).join(' ');
    conv.messages.push({ role: 'assistant', parts: job.parts, error, at: Date.now() });
    try { await saveConv(project, conv); } catch (e) { console.error('[mobile] sauvegarde', e.message); }
    if (error) emit({ type: 'error', text: error });
    emit({ type: 'done' });
    setTimeout(() => { if (jobs.get(conv.id) === job) jobs.delete(conv.id); }, 60000);
  };
  proc.on('close', finish);
  proc.on('error', (e) => { errTail += e.message; finish(1); });
  return job;
}

// ---------- routes ----------
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.png': 'image/png', '.svg': 'image/svg+xml', '.ico': 'image/x-icon' };

async function serveStatic(req, res, url) {
  let p = url.pathname === '/' ? '/index.html' : url.pathname;
  const f = insideDir(PUBLIC, decodeURIComponent(p).replace(/^\/+/, ''));
  if (!f) { res.writeHead(404); return res.end(); }
  try {
    const data = await fsp.readFile(f);
    const ext = path.extname(f);
    res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream',
      'Cache-Control': ext === '.png' ? 'public, max-age=86400' : 'no-cache',
      'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer' });
    res.end(data);
  } catch {
    // Les adresses inconnues renvoient l'appli (navigation dans la page).
    if (!path.extname(p)) { const d = await fsp.readFile(path.join(PUBLIC, 'index.html')); res.writeHead(200, { 'Content-Type': MIME['.html'], 'Cache-Control': 'no-cache' }); return res.end(d); }
    res.writeHead(404); res.end();
  }
}

async function api(req, res, url) {
  const p = url.pathname;
  if (p === '/api/login' && req.method === 'POST') {
    const ip = clientIp(req); const f = fails.get(ip);
    if (f && f.until > Date.now()) return send(res, 429, { error: 'Trop d\'essais. Réessaie dans quelques minutes.' });
    const body = await readBody(req).catch(() => ({}));
    const h = crypto.createHash('sha256').update(String(body.password || '')).digest();
    await new Promise(r => setTimeout(r, 400));
    if (!crypto.timingSafeEqual(h, PW_HASH)) {
      const n = (f && f.until > Date.now() - 3600e3 ? f.n : 0) + 1;
      fails.set(ip, { n, until: n >= 5 ? Date.now() + 5 * 60e3 : 0 });
      return send(res, 401, { error: 'Mot de passe incorrect.' });
    }
    fails.delete(ip);
    return send(res, 200, { ok: true }, { 'Set-Cookie': makeCookie() });
  }
  if (p === '/api/logout' && req.method === 'POST') return send(res, 200, { ok: true }, { 'Set-Cookie': 'cs=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Lax' });
  if (!isAuthed(req)) return send(res, 401, { error: 'Connexion nécessaire.' });
  if (req.method === 'POST') {
    // Protection simple : les requêtes qui changent quelque chose doivent venir de l'appli elle-même.
    const origin = req.headers.origin;
    if (origin && new URL(origin).host !== req.headers.host) return send(res, 403, { error: 'Origine refusée.' });
  }

  if (p === '/api/me') return send(res, 200, { ok: true });

  if (p === '/api/projects' && req.method === 'GET') {
    const list = [];
    for (const d of await fsp.readdir(PROJETS, { withFileTypes: true })) {
      if (!d.isDirectory() || d.name.startsWith('.')) continue;
      let updated = 0;
      try { updated = (await fsp.stat(path.join(PROJETS, d.name))).mtimeMs; } catch {}
      try { for (const c of await fsp.readdir(convDir(d.name))) { const s = await fsp.stat(path.join(convDir(d.name), c)); updated = Math.max(updated, s.mtimeMs); } } catch {}
      list.push({ name: d.name, updated });
    }
    list.sort((a, b) => b.updated - a.updated);
    return send(res, 200, { projects: list });
  }
  if (p === '/api/projects' && req.method === 'POST') {
    const body = await readBody(req);
    const name = cleanName(body.name);
    if (!name) return send(res, 400, { error: 'Nom invalide : lettres, chiffres, espaces et tirets seulement (60 caractères au plus).' });
    const dir = path.join(PROJETS, name);
    if (fs.existsSync(dir)) return send(res, 409, { error: 'Ce projet existe déjà.' });
    await fsp.mkdir(dir);
    return send(res, 200, { name });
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
  if (p === '/api/chat' && req.method === 'POST') {
    const body = await readBody(req);
    const project = cleanName(body.project);
    const text = String(body.message || '').trim();
    if (!project || !projectDir(project)) return send(res, 404, { error: 'Projet introuvable.' });
    if (!text) return send(res, 400, { error: 'Message vide.' });
    if (text.length > 50000) return send(res, 400, { error: 'Message trop long.' });
    let conv;
    if (body.id) {
      if (!validId(body.id) || !(conv = await loadConv(project, body.id))) return send(res, 404, { error: 'Discussion introuvable.' });
      const j = jobs.get(conv.id); if (j && !j.done) return send(res, 409, { error: 'Claude travaille encore. Attends la fin ou arrête-le.' });
    } else {
      conv = { id: crypto.randomBytes(8).toString('hex'), title: text.replace(/\s+/g, ' ').slice(0, 60), created: Date.now(), sessionId: null, messages: [] };
    }
    if (runningCount() >= MAX_JOBS) return send(res, 429, { error: 'Claude travaille déjà sur d\'autres discussions. Réessaie dans un moment.' });
    conv.messages.push({ role: 'user', text, at: Date.now() });
    await saveConv(project, conv);
    startJob(project, conv, text);
    return send(res, 200, { id: conv.id });
  }
  if (p === '/api/stop' && req.method === 'POST') {
    const body = await readBody(req);
    const j = jobs.get(String(body.id || ''));
    if (j && !j.done && j.proc) { j.stopped = true; j.proc.kill('SIGTERM'); setTimeout(() => { if (!j.done) j.proc.kill('SIGKILL'); }, 5000); }
    return send(res, 200, { ok: true });
  }
  if (p === '/api/stream' && req.method === 'GET') {
    const id = url.searchParams.get('id');
    const j = jobs.get(String(id || ''));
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
    const target = insideDir(base, url.searchParams.get('path') || '');
    if (!target) return send(res, 400, { error: 'Chemin refusé.' });
    let real;
    try { real = await fsp.realpath(target); } catch { return send(res, 404, { error: 'Introuvable.' }); }
    if (real !== base && !real.startsWith(base + path.sep)) return send(res, 400, { error: 'Chemin refusé.' });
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
    if (st.size > 300000) return send(res, 200, { type: 'file', size: st.size, tooBig: true });
    const data = await fsp.readFile(real);
    if (data.includes(0)) return send(res, 200, { type: 'file', size: st.size, binary: true });
    return send(res, 200, { type: 'file', size: st.size, content: data.toString('utf8') });
  }
  send(res, 404, { error: 'Inconnu.' });
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  try {
    if (url.pathname.startsWith('/api/')) await api(req, res, url);
    else await serveStatic(req, res, url);
  } catch (e) {
    console.error('[mobile]', e.message);
    if (!res.headersSent) send(res, 500, { error: 'Erreur du serveur.' }); else res.end();
  }
});
server.listen(PORT, () => console.log(`[mobile] prêt sur le port ${PORT}`));
process.on('SIGTERM', () => { for (const j of jobs.values()) if (!j.done && j.proc) j.proc.kill('SIGTERM'); server.close(); setTimeout(() => process.exit(0), 3000); });
