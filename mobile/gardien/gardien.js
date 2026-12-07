'use strict';
// Gardien de Claude VPS (elproduktor).
// Il lance l'appli et la surveille. Claude VPS peut modifier son propre code (projet « Claude VPS (moi) »),
// mais pas ce gardien : il reste toujours là pour remettre la dernière version qui marche.
//
// - /data/app/courante   : la version qui tourne
// - /data/app/sauvegarde : la version d'avant (une seule sauvegarde)
// - Le projet « Claude VPS (moi) » contient une copie modifiable du code.
//   « mise-a-jour-moi » y crée .appliquer : le gardien attend la fin de la réponse de Claude,
//   vérifie le code, sauvegarde, installe, redémarre et contrôle que l'appli répond.
//   Si elle ne répond pas ou plante dans la minute, il remet la sauvegarde tout seul.
// - « revenir-version-precedente » crée .revenir : retour à la sauvegarde.
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const http = require('http');
const crypto = require('crypto');
const { spawn, spawnSync } = require('child_process');

const IMAGE = process.env.APP_IMAGE || '/app';
const BASE = process.env.APP_BASE || '/data/app';
const COUR = path.join(BASE, 'courante');
const SAUV = path.join(BASE, 'sauvegarde');
const PROJETS = process.env.PROJETS_DIR || '/projets';
const MOI = path.join(PROJETS, 'Claude VPS (moi)');
const PORT = Number(process.env.PORT || 8080);
const CONTENU = ['server.js', 'public']; // ce que Claude VPS peut modifier
const SHARED = Number(process.env.SHARED_GID ?? 1000);
const CLAUDE_UID = Number(process.env.CLAUDE_UID ?? 1001);
const AS_ROOT = process.getuid && process.getuid() === 0;

const log = (...a) => console.log('[gardien]', ...a);
const pause = ms => new Promise(r => setTimeout(r, ms));
const existe = p => fs.existsSync(p);

async function fichiers(dir) {
  const out = [];
  for (const nom of CONTENU) if (existe(path.join(dir, nom))) out.push(...await parcourir(dir, nom));
  return out.sort();
}
async function parcourir(dir, rel) {
  const p = path.join(dir, rel);
  const st = await fsp.stat(p);
  if (!st.isDirectory()) return [rel];
  const out = [];
  for (const e of await fsp.readdir(p)) if (!e.startsWith('.')) out.push(...await parcourir(dir, path.join(rel, e)));
  return out;
}
async function empreinte(dir) {
  const h = crypto.createHash('sha256');
  for (const f of await fichiers(dir)) { h.update(f + '\0'); h.update(await fsp.readFile(path.join(dir, f))); }
  return h.digest('hex');
}
async function copier(src, dst) {
  await fsp.rm(dst, { recursive: true, force: true });
  await fsp.mkdir(dst, { recursive: true });
  for (const f of await fichiers(src)) {
    await fsp.mkdir(path.dirname(path.join(dst, f)), { recursive: true });
    await fsp.copyFile(path.join(src, f), path.join(dst, f));
  }
}
function partager(dir) {
  if (!AS_ROOT) return;
  spawnSync('sh', ['-c', 'chown -R 1000:"$1" "$0" && chmod -R g+rwX "$0" && find "$0" -type d -exec chmod g+s {} +', dir, String(SHARED)]);
}

const LISEZMOI = `# Claude VPS (moi)

Ce dossier contient le code de Claude VPS lui-même (l'appli du téléphone).

- server.js : le serveur (discussions, fichiers, aperçus, mise en ligne)
- public/ : l'interface (app.js, style.css, index.html...)

Pour appliquer un changement : vérifier avec « node --check server.js », puis lancer « mise-a-jour-moi ».
Le gardien garde une sauvegarde de la version d'avant et la remet tout seul si la nouvelle ne marche pas.
Pour revenir à la version d'avant : « revenir-version-precedente ».
`;
async function synchroniserProjet(force) {
  if (!force && existe(path.join(MOI, 'server.js'))) return;
  await fsp.mkdir(MOI, { recursive: true });
  for (const n of CONTENU) await fsp.rm(path.join(MOI, n), { recursive: true, force: true });
  for (const f of await fichiers(COUR)) {
    await fsp.mkdir(path.dirname(path.join(MOI, f)), { recursive: true });
    await fsp.copyFile(path.join(COUR, f), path.join(MOI, f));
  }
  await fsp.writeFile(path.join(MOI, 'LISEZMOI.md'), LISEZMOI);
  partager(MOI);
}
// CLAUDE.md : lu automatiquement par Claude Code dans ce projet. Le gardien le remet s'il manque
// ou s'il est encore le sien (Claude peut le compléter : il retire alors la première ligne).
async function ecrireClaudeMd() {
  const src = path.join(__dirname, 'CLAUDE.md');
  const dst = path.join(MOI, 'CLAUDE.md');
  if (!existe(src) || !existe(MOI)) return;
  const actuel = await fsp.readFile(dst, 'utf8').catch(() => null);
  if (actuel !== null && !actuel.startsWith('<!-- Fichier écrit par le gardien')) return;
  await fsp.copyFile(src, dst);
  partager(dst);
}
async function resultat(ok, message) {
  const r = { ok, message, quand: Date.now() };
  log(ok ? 'OK' : 'ÉCHEC', message);
  await fsp.writeFile(path.join(BASE, 'resultat.json'), JSON.stringify(r)).catch(() => {});
  if (existe(MOI)) {
    await fsp.writeFile(path.join(MOI, '.resultat-mise-a-jour.txt'), `${new Date(r.quand).toLocaleString('fr-BE', { timeZone: process.env.TZ || 'Europe/Brussels' })} : ${message}\n`).catch(() => {});
    partager(path.join(MOI, '.resultat-mise-a-jour.txt'));
  }
}

// ---------- l'appli ----------
let enfant = null; let voulu = false; let plantages = [];
function lancer() {
  voulu = false;
  enfant = spawn(process.execPath, [path.join(COUR, 'server.js')], { stdio: 'inherit', env: process.env });
  const moi = enfant;
  moi.on('exit', (code, sig) => {
    if (enfant !== moi) return;
    enfant = null;
    if (voulu) return;
    log('l\'appli s\'est arrêtée', code, sig || '');
    plantages = plantages.filter(t => Date.now() - t < 120000); plantages.push(Date.now());
    if (plantages.length >= 3 && existe(SAUV) && !travail) { travail = true; plantages = []; restaurer('L\'appli plantait sans arrêt : la version d\'avant a été remise.').finally(() => { travail = false; }); return; }
    setTimeout(() => { if (!enfant) lancer(); }, 1500);
  });
}
async function arreter() {
  if (!enfant) return;
  const e = enfant; voulu = true;
  const fin = new Promise(r => e.once('exit', r));
  e.kill('SIGTERM');
  await Promise.race([fin, pause(8000)]);
  if (enfant === e) { e.kill('SIGKILL'); await Promise.race([fin, pause(3000)]); }
  enfant = null;
}
function repond() {
  return new Promise(r => {
    const q = http.get({ host: '127.0.0.1', port: PORT, path: '/app.js', timeout: 3000 }, res => { res.resume(); r(res.statusCode === 200); });
    q.on('error', () => r(false)); q.on('timeout', () => { q.destroy(); r(false); });
  });
}
// Démarre la version courante et vérifie qu'elle répond, puis qu'elle tient une minute.
async function demarrerEtVerifier(tenue = 60000) {
  plantages = [];
  lancer();
  let ok = false;
  for (let i = 0; i < 20 && !ok; i++) { await pause(1000); ok = !!enfant && await repond(); }
  if (!ok) return false;
  const debut = Date.now();
  while (Date.now() - debut < tenue) { await pause(2000); if (plantages.length) return false; }
  return !!enfant && await repond();
}
async function restaurer(message, garderProjet = false, source = SAUV) {
  await arreter();
  if (existe(source)) await copier(source, COUR);
  if (!garderProjet) await synchroniserProjet(true);
  lancer();
  await resultat(false, message);
}

// ---------- mises à jour demandées par Claude ----------
function claudeTravaille() {
  for (const pid of fs.readdirSync('/proc').filter(n => /^\d+$/.test(n))) {
    try {
      if (fs.statSync(`/proc/${pid}`).uid !== CLAUDE_UID) continue;
      const cmd = fs.readFileSync(`/proc/${pid}/cmdline`, 'utf8');
      if (/@anthropic-ai\/claude-code|(^|\/)claude\0/.test(cmd)) return true;
    } catch {}
  }
  return false;
}
function verifierCode(dir) {
  const js = [];
  const voir = d => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) voir(p); else if (/\.m?js$/.test(e.name)) js.push(p); } };
  if (!existe(path.join(dir, 'server.js'))) return 'server.js est introuvable.';
  js.push(path.join(dir, 'server.js'));
  if (existe(path.join(dir, 'public'))) voir(path.join(dir, 'public'));
  if (!existe(path.join(dir, 'public', 'index.html'))) return 'public/index.html est introuvable.';
  for (const f of js) {
    const r = spawnSync(process.execPath, ['--check', f], { encoding: 'utf8' });
    if (r.status !== 0) return `Erreur dans ${path.relative(dir, f)} : ${(r.stderr || '').split('\n').filter(Boolean).slice(0, 4).join(' ')}`;
  }
  return null;
}
let travail = false;
async function appliquer() {
  const err = verifierCode(MOI);
  if (err) return resultat(false, 'Mise à jour refusée, rien n\'a changé. ' + err);
  if (await empreinte(MOI) === await empreinte(COUR)) return resultat(true, 'Rien à mettre à jour : le code est déjà celui qui tourne.');
  log('mise à jour : sauvegarde puis installation');
  // La sauvegarde ne remplace l'ancienne qu'une fois la nouvelle version vérifiée.
  const avant = path.join(BASE, 'avant-mise-a-jour');
  await copier(COUR, avant);
  await arreter();
  await copier(MOI, COUR);
  if (await demarrerEtVerifier()) {
    await fsp.rm(SAUV, { recursive: true, force: true });
    await fsp.rename(avant, SAUV);
    return resultat(true, 'Mise à jour installée et vérifiée. La version d\'avant est gardée en sauvegarde.');
  }
  // Les changements restent dans le projet : Claude peut les corriger et réessayer.
  await restaurer('La nouvelle version ne marchait pas : la version d\'avant a été remise automatiquement. Les changements sont restés dans le projet pour être corrigés.', true, avant);
  await fsp.rm(avant, { recursive: true, force: true });
}
async function revenir() {
  if (!existe(SAUV)) return resultat(false, 'Il n\'y a pas encore de sauvegarde.');
  await arreter();
  const tmp = path.join(BASE, 'echange');
  await copier(COUR, tmp); await copier(SAUV, COUR); await copier(tmp, SAUV);
  await fsp.rm(tmp, { recursive: true, force: true });
  await synchroniserProjet(true);
  if (await demarrerEtVerifier(20000)) return resultat(true, 'Retour à la version précédente fait. (L\'autre version est gardée en sauvegarde.)');
  await restaurer('Le retour en arrière ne démarrait pas : la version d\'avant a été remise.');
}
async function surveiller() {
  for (;;) {
    await pause(2000);
    if (travail) continue;
    const a = path.join(MOI, '.appliquer'), r = path.join(MOI, '.revenir');
    const demande = existe(r) ? r : existe(a) ? a : null;
    if (!demande) continue;
    if (claudeTravaille()) continue; // on attend la fin de sa réponse
    travail = true;
    await fsp.rm(demande, { force: true });
    try { demande === r ? await revenir() : await appliquer(); }
    catch (e) { log('erreur', e.message); try { await restaurer('Erreur pendant la mise à jour : la version d\'avant a été remise.'); } catch {} }
    travail = false;
  }
}

// ---------- démarrage ----------
(async () => {
  await fsp.mkdir(BASE, { recursive: true });
  const img = await empreinte(IMAGE);
  const derniere = await fsp.readFile(path.join(BASE, 'image'), 'utf8').catch(() => '');
  if (!existe(path.join(COUR, 'server.js')) || derniere !== img) {
    // Nouvelle version venue de GitHub (Redeploy) : elle remplace la courante, gardée en sauvegarde.
    if (existe(path.join(COUR, 'server.js'))) {
      if (derniere && await empreinte(COUR) !== derniere) {
        await copier(COUR, path.join(BASE, 'modifs-de-claude')); // ses propres changements, pour les reprendre
        log('changements faits par Claude VPS gardés dans', path.join(BASE, 'modifs-de-claude'));
      }
      await copier(COUR, SAUV);
    }
    await copier(IMAGE, COUR);
    await fsp.writeFile(path.join(BASE, 'image'), img);
    await synchroniserProjet(true);
  } else {
    await synchroniserProjet(false);
  }
  await ecrireClaudeMd().catch(e => log('CLAUDE.md', e.message));
  lancer();
  surveiller();
})().catch(e => { console.error('[gardien] démarrage impossible, lancement direct', e); require(path.join(IMAGE, 'server.js')); });

for (const s of ['SIGTERM', 'SIGINT']) process.on(s, async () => { await arreter(); process.exit(0); });
