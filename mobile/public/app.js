'use strict';
// Claude VPS (elproduktor) : l'appli du téléphone.
const $ = (s, el = document) => el.querySelector(s);
const vue = $('#vue'), titre = $('#titre'), retour = $('#retour'), menu = $('#menu');
let quitter = null; // nettoyage de la vue en cours
let infos = {};

function h(tag, attrs = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === 'class') el.className = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (v !== false && v != null) el.setAttribute(k, v === true ? '' : v);
  }
  for (const k of kids.flat()) if (k != null && k !== false) el.append(k.nodeType ? k : document.createTextNode(String(k)));
  return el;
}
async function api(path, body) {
  const r = await fetch(path, body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {});
  const d = await r.json().catch(() => ({}));
  if (r.status === 401 && path !== '/api/login') { afficherConnexion(); throw new Error('connexion'); }
  if (!r.ok) throw new Error(d.error || 'Erreur ' + r.status);
  return d;
}
const enc = encodeURIComponent;
const encChemin = p => p.split('/').map(enc).join('/');
const pref = { get: (k, d) => { try { return JSON.parse(localStorage.getItem('cv-' + k)) ?? d; } catch { return d; } }, set: (k, v) => localStorage.setItem('cv-' + k, JSON.stringify(v)) };
function quand(t) {
  if (!t) return '';
  const d = new Date(t), now = new Date();
  if (d.toDateString() === now.toDateString()) return d.toLocaleTimeString('fr-BE', { hour: '2-digit', minute: '2-digit' });
  return d.toLocaleDateString('fr-BE', { day: 'numeric', month: 'short' });
}
function taille(n) { return n < 1024 ? n + ' o' : n < 1048576 ? Math.round(n / 1024) + ' Ko' : (n / 1048576).toFixed(1) + ' Mo'; }
function entete(t, back, onMenu) {
  titre.textContent = t; document.title = t + ' · Claude VPS';
  retour.hidden = !back; retour.onclick = back ? () => { location.hash = back; } : null;
  menu.hidden = !onMenu; menu.onclick = onMenu || null;
}
function feuille(actions, texte) {
  const f = h('div', { class: 'feuille', onclick: e => { if (e.target === f) f.remove(); } },
    h('div', { class: 'boite' }, texte ? h('div', { class: 'feuille-texte' }, texte) : null,
      actions.map(a => h('button', { class: (a.danger ? 'danger ' : '') + (a.fort ? 'fort' : ''), onclick: () => { f.remove(); a.faire(); } }, a.nom)),
      h('button', { onclick: () => f.remove() }, 'Annuler')));
  document.body.append(f);
}
function toast(t) {
  const el = h('div', { class: 'toast' }, t); document.body.append(el);
  setTimeout(() => el.classList.add('parti'), 2200); setTimeout(() => el.remove(), 2700);
}
const rawUrl = (projet, p, dl) => '/api/raw?project=' + enc(projet) + '&path=' + enc(p) + (dl ? '&dl=1' : '');

// ---------- texte de Claude (Markdown, sans HTML brut) ----------
function esc(s) { return String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }
function lien(u, projet) {
  if (/^(https?:|mailto:)/i.test(u)) return u;
  if (/^[a-z]+:/i.test(u)) return '#';
  return projet ? rawUrl(projet, u.replace(/^\.?\//, '')) : '#';
}
// Un lien vers un fichier du projet devient une carte : Ouvrir (aperçu pour une page web) + Télécharger.
function carteOuLien(t, u, projet) {
  const cle = /^#\/cle(?:\/([A-Z0-9_]+))?$/.exec(u);
  if (cle) return `<a href="#" class="lien-cle" data-cle="${esc(cle[1] || '')}">🔑 ${t}</a>`;
  if (/^(https?:|mailto:|#)/i.test(u) || /^[a-z]+:/i.test(u) || !projet) return `<a href="${esc(lien(u, projet))}" target="_blank" rel="noopener">${t}</a>`;
  const chemin = u.replace(/^\.?\//, '').replace(/^\/projets\/[^/]+\//, '');
  const nom = chemin.split('/').pop() || chemin;
  const web = /\.html?$/i.test(chemin);
  const ouvrir = web && infos.apercu ? infos.apercu + '/p/' + enc(projet) + '/' + encChemin(chemin) : rawUrl(projet, chemin);
  const icone = web ? '🌐' : /\.(png|jpe?g|gif|webp|svg)$/i.test(chemin) ? '🖼' : /\.(zip|apk|tar|gz)$/i.test(chemin) ? '📦' : '📄';
  return `<span class="carte-fichier"><a class="cf-nom" href="${esc(ouvrir)}" target="_blank" rel="noopener">${icone} ${t}</a>` +
    `<a class="cf-btn" href="${esc(ouvrir)}" target="_blank" rel="noopener">Ouvrir</a>` +
    `<a class="cf-btn" href="${esc(rawUrl(projet, chemin, true))}" download="${esc(nom)}">Télécharger</a></span>`;
}
function inline(s, projet) {
  const codes = [];
  s = s.replace(/`([^`\n]+)`/g, (_, c) => { codes.push(c); return '\u0000' + (codes.length - 1) + '\u0000'; });
  s = esc(s)
    .replace(/!\[([^\]]*)\]\(([^)\s]+)\)/g, (_, alt, u) => `<img class="dans-texte" src="${esc(lien(u.replace(/&amp;/g, '&'), projet))}" alt="${alt}" loading="lazy">`)
    .replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_, t, u) => carteOuLien(t, u.replace(/&amp;/g, '&'), projet))
    .replace(/(^|[\s(])(https?:\/\/[^\s<)"]+[^\s<)".,;:!?])/g, '$1<a href="$2" target="_blank" rel="noopener">$2</a>')
    .replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>')
    .replace(/(^|[\s(])\*([^*\n]+)\*/g, '$1<em>$2</em>')
    .replace(/~~([^~\n]+)~~/g, '<del>$1</del>');
  return s.replace(/\u0000(\d+)\u0000/g, (_, i) => '<code>' + esc(codes[i]) + '</code>');
}
const BLOC = /^(```|#{1,6}\s|\s*[-*•]\s|\s*\d+[.)]\s|>|\|.*\|\s*$|-{3,}\s*$|\*{3,}\s*$)/;
const TUNNEL = /https?:\/\/[a-z0-9.-]*(trycloudflare\.com|ngrok(-free)?\.(app|dev|io)|loca\.lt|localtunnel\.me|serveo\.net|pinggy\.(io|link)|lhr\.life)[^\s)\]"'<>]*/gi;
function markdown(src, projet) {
  // Les liens de tunnel sont morts : on montre le lien d'aperçu du projet à la place.
  if (projet && infos && infos.apercu) src = src.replace(TUNNEL, m => infos.apercu + '/p/' + enc(projet) + '/' + m.replace(/^https?:\/\/[^/]+\/?/, ''));
  const out = []; const lines = src.replace(/\r/g, '').split('\n'); let i = 0;
  while (i < lines.length) {
    const l = lines[i];
    if (/^```/.test(l)) {
      const lang = l.slice(3).trim(); const code = []; i++;
      while (i < lines.length && !/^```/.test(lines[i])) code.push(lines[i++]);
      i++;
      out.push(`<div class="code"><div class="code-barre"><span>${esc(lang || 'code')}</span><button class="copier" type="button">Copier</button></div><pre><code>${esc(code.join('\n'))}</code></pre></div>`);
      continue;
    }
    if (/^#{1,6}\s/.test(l)) { out.push('<h3>' + inline(l.replace(/^#+\s/, ''), projet) + '</h3>'); i++; continue; }
    if (/^(-{3,}|\*{3,})\s*$/.test(l)) { out.push('<hr>'); i++; continue; }
    if (/^\|.*\|\s*$/.test(l) && i + 1 < lines.length && /^\|?[\s:|-]+\|?\s*$/.test(lines[i + 1]) && lines[i + 1].includes('-')) {
      const cells = r => r.trim().replace(/^\||\|$/g, '').split('|').map(c => inline(c.trim(), projet));
      const head = cells(l); i += 2; const rows = [];
      while (i < lines.length && /^\|.*\|\s*$/.test(lines[i])) rows.push(cells(lines[i++]));
      out.push('<div class="tableau"><table><thead><tr>' + head.map(c => '<th>' + c + '</th>').join('') + '</tr></thead><tbody>' +
        rows.map(r => '<tr>' + r.map(c => '<td>' + c + '</td>').join('') + '</tr>').join('') + '</tbody></table></div>');
      continue;
    }
    if (/^>/.test(l)) {
      const q = []; while (i < lines.length && /^>/.test(lines[i])) q.push(inline(lines[i++].replace(/^>\s?/, ''), projet));
      out.push('<blockquote>' + q.join('<br>') + '</blockquote>'); continue;
    }
    if (/^\s*[-*•]\s/.test(l)) {
      const items = [];
      while (i < lines.length && /^\s*[-*•]\s/.test(lines[i])) items.push('<li>' + inline(lines[i++].replace(/^\s*[-*•]\s(\[[ xX]\]\s)?/, (m, c) => c ? (/x/i.test(c) ? '☑ ' : '☐ ') : ''), projet) + '</li>');
      out.push('<ul>' + items.join('') + '</ul>'); continue;
    }
    if (/^\s*\d+[.)]\s/.test(l)) {
      const items = []; const start = parseInt(l, 10) || 1;
      while (i < lines.length && /^\s*\d+[.)]\s/.test(lines[i])) items.push('<li>' + inline(lines[i++].replace(/^\s*\d+[.)]\s/, ''), projet) + '</li>');
      out.push(`<ol start="${start}">` + items.join('') + '</ol>'); continue;
    }
    if (!l.trim()) { i++; continue; }
    const para = [inline(lines[i++], projet)];
    while (i < lines.length && lines[i].trim() && !BLOC.test(lines[i])) para.push(inline(lines[i++], projet));
    out.push('<p>' + para.join('<br>') + '</p>');
  }
  return out.join('');
}
document.addEventListener('click', e => {
  const b = e.target.closest('.copier');
  if (b) { const code = b.closest('.code').querySelector('code').textContent; navigator.clipboard.writeText(code).then(() => { b.textContent = 'Copié ✓'; setTimeout(() => { b.textContent = 'Copier'; }, 1500); }); return; }
  const lc = e.target.closest('a.lien-cle');
  if (lc) { e.preventDefault(); formulaireCle(lc.dataset.cle); return; }
  const img = e.target.closest('img.dans-texte, img.vignette');
  if (img) { const f = h('div', { class: 'visionneuse', onclick: () => f.remove() }, h('img', { src: img.src })); document.body.append(f); }
});
function texteSimple(md) {
  return md.replace(/```[\s\S]*?```/g, ' (bloc de code) ').replace(/!\[[^\]]*\]\([^)]*\)/g, '').replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/https?:\/\/\S+/g, 'le lien').replace(/[*_`#>|~]/g, '').replace(/\n+/g, '. ');
}

// ---------- voix ----------
const Reco = window.SpeechRecognition || window.webkitSpeechRecognition;
let voixBouton = null;
function parler(texte, bouton) {
  if (!('speechSynthesis' in window)) return toast('La lecture à voix haute n\'est pas disponible sur ce téléphone.');
  const meme = voixBouton && voixBouton === bouton;
  speechSynthesis.cancel();
  document.querySelectorAll('.parler.actif').forEach(b => b.classList.remove('actif'));
  voixBouton = null;
  if (meme) return;
  const u = new SpeechSynthesisUtterance(texteSimple(texte));
  u.lang = 'fr-FR';
  const v = speechSynthesis.getVoices().filter(x => /^fr/i.test(x.lang));
  const choix = v.find(x => /fr-BE/i.test(x.lang)) || v.find(x => /fr-FR/i.test(x.lang)) || v[0];
  if (choix) u.voice = choix;
  u.rate = pref.get('vitesse', 1.05);
  voixBouton = bouton; bouton.classList.add('actif');
  u.onend = u.onerror = () => { bouton.classList.remove('actif'); if (voixBouton === bouton) voixBouton = null; };
  speechSynthesis.speak(u);
}
if ('speechSynthesis' in window) speechSynthesis.getVoices();

// ---------- connexion ----------
function afficherConnexion() {
  if (quitter) { quitter(); quitter = null; }
  entete('Claude VPS', null, null);
  vue.className = '';
  const err = h('div', { class: 'erreur' });
  const mdp = h('input', { type: 'password', placeholder: 'Mot de passe', autocomplete: 'current-password', required: true });
  const btn = h('button', { class: 'bouton', type: 'submit' }, 'Entrer');
  vue.replaceChildren(h('div', { class: 'connexion' },
    h('img', { src: '/icone-192.png', alt: '' }), h('h2', {}, 'Claude VPS'), h('p', {}, 'Ton Claude, sur ton serveur.'),
    h('form', { onsubmit: async e => {
      e.preventDefault(); btn.disabled = true; err.textContent = '';
      try { await api('/api/login', { password: mdp.value }); mdp.value = ''; await demarrer(); }
      catch (x) { err.textContent = x.message; btn.disabled = false; }
    } }, h('input', { type: 'text', name: 'username', value: 'elproduktor', autocomplete: 'username', hidden: true }), mdp, btn, err)));
  mdp.focus();
}
function basculerLecture() {
  const auto = pref.get('lectureAuto', false);
  pref.set('lectureAuto', !auto); toast(auto ? 'Lecture automatique coupée' : 'Lecture automatique activée');
}
// ---------- fournisseurs d'IA et clés ----------
async function voirFournisseurs() {
  try {
    const d = await api('/api/config?rafraichir=1');
    feuille([{ nom: '🔑 Ajouter une clé de fournisseur', fort: true, faire: () => formulaireCle('') }], h('pre', { class: 'fichier' }, d.texte));
  } catch (x) { toast(x.message); }
}
// La clé est collée ici et part directement au serveur, qui l'écrit dans Free Claude Code.
// Elle n'entre jamais dans la discussion : Claude ne la voit pas.
async function formulaireCle(cleChoisie) {
  let liste;
  try { liste = (await api('/api/fournisseurs/liste')).fournisseurs; } catch (x) { toast(x.message); return; }
  const choix = h('select', { class: 'champ' }, h('option', { value: '' }, 'Choisis le fournisseur…'),
    liste.map(f => h('option', { value: f.key, disabled: f.locked, selected: f.key === cleChoisie },
      `${f.cles ? '✓ ' : ''}${f.label}${f.section && f.section !== f.label ? ' · ' + f.section : ''}${f.locked ? ' (fixée par le serveur)' : ''}`)));
  const valeur = h('input', { class: 'champ', type: 'password', autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false', placeholder: 'Colle la clé ici' });
  const voir = h('label', { class: 'case' }, h('input', { type: 'checkbox', onchange: e => { valeur.type = e.target.checked ? 'text' : 'password'; } }), ' Afficher la clé');
  const info = h('div', { class: 'feuille-texte' }, "La clé va directement dans Free Claude Code, qui la vérifie. Elle n'apparaît pas dans la discussion : Claude ne la voit jamais.");
  const msg = h('div', { class: 'cle-message' });
  const ok = h('button', { class: 'fort' }, 'Enregistrer la clé');
  const f = h('div', { class: 'feuille', onclick: e => { if (e.target === f) f.remove(); } },
    h('div', { class: 'boite' }, h('div', { class: 'feuille-titre' }, '🔑 Ajouter une clé'), info, choix, valeur, voir, msg, ok,
      h('button', { onclick: () => f.remove() }, 'Fermer')));
  ok.onclick = async () => {
    if (!choix.value) { msg.textContent = 'Choisis le fournisseur.'; return; }
    if (!valeur.value.trim()) { msg.textContent = 'Colle la clé.'; valeur.focus(); return; }
    ok.disabled = true; msg.textContent = 'Vérification de la clé…';
    try {
      const d = await api('/api/fournisseurs/cle', { key: choix.value, valeur: valeur.value.trim() });
      valeur.value = '';
      f.remove();
      feuille([], '✅ ' + d.message + '\n\nOrdre de secours maintenant : ' + (d.chaine || []).join(' > '));
    } catch (x) { msg.textContent = '⚠️ ' + x.message; ok.disabled = false; }
  };
  document.body.append(f);
  (cleChoisie ? valeur : choix).focus();
}

function menuGeneral() {
  feuille([
    { nom: (pref.get('lectureAuto', false) ? '✓ ' : '') + 'Lire les réponses à voix haute automatiquement', faire: basculerLecture },
    { nom: 'Ouvrir la page des aperçus', faire: () => window.open(infos.apercu || '/', '_blank') },
    { nom: '🧠 Ce que Claude a appris', faire: () => { location.hash = '#/memoire'; } },
    { nom: 'Fournisseurs d\'IA', faire: voirFournisseurs },
    { nom: 'Se déconnecter', danger: true, faire: async () => { await api('/api/logout', {}); afficherConnexion(); } },
  ]);
}

// ---------- ce que Claude a appris ----------
function dateCourte(t) { return t ? new Date(t).toLocaleDateString('fr-BE', { day: 'numeric', month: 'long' }) : 'jamais'; }
async function repondreProposition(reponse) {
  try {
    const d = await api('/api/proposition', { reponse });
    if (reponse === 'oui') {
      pref.set('brouillon', { projet: d.projet, texte: 'Fais l\'amélioration que tu m\'as proposée :\n' + d.texte });
      location.hash = '#/p/' + enc(d.projet) + '/c/nouvelle';
    } else { toast('Noté : il ne la reproposera pas'); if (location.hash === '#/memoire') route(); }
  } catch (x) { if (x.message !== 'connexion') toast(x.message); }
}
function montrerProposition(prop) {
  feuille([
    { nom: 'Oui, fais-le', fort: true, faire: () => repondreProposition('oui') },
    { nom: 'Non merci', faire: () => repondreProposition('non') },
  ], '💡 Claude VPS te propose une amélioration :\n\n' + prop.texte + '\n\n(Tu peux aussi répondre plus tard dans « ⋯ > Ce que Claude a appris ».)');
}
async function vueMemoire() {
  entete('Ce que Claude a appris', '#/', menuGeneral);
  vue.className = '';
  vue.replaceChildren(h('div', { class: 'vide' }, 'Chargement…'));
  const d = await api('/api/memoire');
  const effacer = (type, cle, etiquette) => h('button', { class: 'plus-projet', 'aria-label': 'Effacer', onclick: () => feuille([
    { nom: 'Oui, effacer', danger: true, faire: async () => {
      try { await api('/api/memoire/supprimer', type === 'competence' ? { type, nom: cle } : { type, texte: cle }); toast('Effacé'); route(); } catch (x) { toast(x.message); }
    } }], 'Effacer ' + etiquette + ' ?\n\n« ' + cle + ' »') }, '✕');
  const ligne = (texte, bouton) => h('div', { class: 'ligne-projet' }, h('div', { class: 'element petit texte-long' }, texte), bouton);
  const ajout = (type, ph) => {
    const champ = h('input', { placeholder: ph, maxlength: 400 });
    return h('form', { class: 'ajout-memoire', onsubmit: async e => {
      e.preventDefault(); if (!champ.value.trim()) return;
      try { await api('/api/memoire/ajouter', { type, texte: champ.value }); toast('Retenu ✓'); route(); } catch (x) { toast(x.message); }
    } }, champ, h('button', { class: 'bouton', type: 'submit' }, 'Ajouter'));
  };
  const ext = d.extensions || {};
  const items = [
    h('div', { class: 'carte-info' }, h('p', {}, 'Claude relit tout ceci au début de chaque discussion. Il l\'écrit lui-même quand il se trompe, quand tu le corriges (ou 👎 sous une réponse) et quand tu lui dis « retiens… ». Tu peux effacer ce qui est faux.')),
  ];
  if (d.proposition && d.proposition.statut === 'nouvelle') items.push(h('div', { class: 'carte-info' },
    h('h3', {}, '💡 Son idée d\'amélioration'), h('p', { class: 'texte-long' }, d.proposition.texte),
    h('div', { class: 'actions-fichier' },
      h('button', { class: 'bouton', onclick: () => repondreProposition('oui') }, 'Oui, fais-le'),
      h('button', { class: 'bouton second', onclick: () => repondreProposition('non') }, 'Non merci'))));
  items.push(h('h3', { class: 'sous-titre' }, `⭐ Tes préférences (${d.preferences.length})`),
    ...d.preferences.map(l => ligne(l, effacer('preference', l, 'cette préférence'))),
    ajout('preference', 'Ex. : réponds-moi toujours en 3 phrases maximum'));
  items.push(h('h3', { class: 'sous-titre' }, `📒 Ses leçons (${d.lecons.length})`),
    ...(d.lecons.length ? [...d.lecons].reverse().map(l => ligne(l, effacer('lecon', l, 'cette leçon'))) : [h('div', { class: 'vide' }, 'Pas encore de leçon : il en écrira au fil des discussions.')]));
  items.push(h('h3', { class: 'sous-titre' }, `🧩 Ses compétences (${d.competences.length})`),
    ...(d.competences.length ? d.competences.map(c => ligne(h('span', {}, h('strong', {}, c.nom), c.description ? ' : ' + c.description : ''), effacer('competence', c.nom, 'cette compétence')))
      : [h('div', { class: 'vide' }, 'Aucune pour l\'instant. Envoie-lui un PDF avec « Apprends ça », ou demande-lui de garder la recette d\'une tâche réussie.')]));
  const listeExt = [...(ext.mcp || []).map(n => '🔌 ' + n + ' (extension MCP)'), ...(ext.python || []).map(n => '🐍 ' + n), ...(ext.node || []).map(n => '📦 ' + n)];
  items.push(h('h3', { class: 'sous-titre' }, `🧰 Outils qu'il a installés (${listeExt.length}, ${d.taille})`),
    ...(listeExt.length ? listeExt.map(t => h('div', { class: 'element petit' }, t)) : [h('div', { class: 'vide' }, 'Aucun. Il te demandera ton accord avant d\'installer quelque chose.')]),
    listeExt.length ? h('div', { class: 'info' }, 'Pour en retirer un, demande-le-lui dans une discussion.') : null);
  const menage = h('button', { class: 'bouton second', disabled: d.bilanEnCours }, d.bilanEnCours ? 'Ménage en cours…' : '🧹 Faire le ménage maintenant');
  menage.onclick = async () => {
    menage.disabled = true; menage.textContent = 'Ménage en cours… (quelques minutes)';
    try { await api('/api/memoire/bilan', {}); toast('C\'est lancé. Reviens ici dans quelques minutes.'); } catch (x) { toast(x.message); }
  };
  items.push(h('h3', { class: 'sous-titre' }, '🧹 Ménage de la semaine'),
    h('div', { class: 'carte-info' }, h('p', {}, 'Chaque semaine, il regroupe ses leçons pour garder un carnet court, et il peut te proposer une amélioration (il ne la fait que si tu dis oui).'),
      h('div', { class: 'info' }, 'Dernier ménage : ' + dateCourte(d.dernierBilan) + (d.dernierBilanResultat ? ' · ' + d.dernierBilanResultat : ''))),
    menage);
  vue.replaceChildren(h('div', { class: 'liste' }, items));
}

// ---------- projets ----------
async function vueProjets() {
  entete('Mes projets', null, menuGeneral);
  vue.className = '';
  const liste = h('div', { class: 'liste' }, h('div', { class: 'vide' }, 'Chargement…'));
  const nom = h('input', { placeholder: 'Nom du nouveau projet', maxlength: 60 });
  const depot = h('input', { placeholder: 'Ou copier un dépôt GitHub (ex. app-courses)', maxlength: 120, autocapitalize: 'off', autocorrect: 'off', spellcheck: 'false' });
  const err = h('div', { class: 'erreur' });
  const btn = h('button', { class: 'bouton', type: 'submit' }, 'Créer le projet');
  const plus = h('details', { class: 'creer' }, h('summary', {}, '+ Nouveau projet'),
    h('form', { onsubmit: async e => {
      e.preventDefault(); err.textContent = ''; btn.disabled = true; btn.textContent = depot.value.trim() ? 'Copie en cours…' : 'Création…';
      try { const d = await api('/api/projects', { name: nom.value, repo: depot.value }); location.hash = '#/p/' + enc(d.name); }
      catch (x) { err.textContent = x.message; btn.disabled = false; btn.textContent = 'Créer le projet'; }
    } }, nom, depot, btn, err));
  vue.replaceChildren(plus, liste);
  const d = await api('/api/projects');
  if (!d.projects.length) plus.open = true;
  liste.replaceChildren(...(d.projects.length ? d.projects.map(p =>
    h('div', { class: 'ligne-projet' },
      h('button', { class: 'element', onclick: () => { location.hash = '#/p/' + enc(p.name); } },
        h('span', { class: 'pastille' }, p.git ? '🌐' : '📁'), h('span', { class: 'nom' }, p.name), h('span', { class: 'info' }, quand(p.updated))),
      h('button', { class: 'plus-projet', 'aria-label': 'Options du projet', onclick: () => feuille([
        { nom: 'Ouvrir', faire: () => { location.hash = '#/p/' + enc(p.name); } },
        { nom: 'Supprimer ce projet', danger: true, faire: () => supprimerProjet(p.name) },
      ], p.name) }, '⋯')))
    : [h('div', { class: 'vide' }, 'Aucun projet pour l\'instant. Crée-en un ci-dessus, ou copie une de tes apps depuis GitHub.')]));
}

function supprimerProjet(projet) {
  const faire = async (mode) => {
    try {
      await api('/api/projects/delete', { name: projet, mode });
      toast(mode === 'effacer' ? 'Projet « ' + projet + ' » effacé' : 'Projet mis à la corbeille');
      if (location.hash === '#/' || location.hash === '') route(); else location.hash = '#/';
    } catch (x) { if (x.message !== 'connexion') toast(x.message); }
  };
  feuille([
    { nom: '🗑 Supprimer le projet et effacer tous ses fichiers', danger: true, faire: () => feuille([
      { nom: 'Oui, tout effacer définitivement', danger: true, faire: () => faire('effacer') },
    ], 'Effacer « ' + projet + ' » ? Tous ses fichiers et ses discussions seront effacés pour de bon, aussi dans le bureau. Impossible de revenir en arrière.') },
    { nom: '📦 Supprimer le projet mais garder ses fichiers dans la corbeille', faire: () => faire('corbeille') },
  ], 'Supprimer le projet « ' + projet + ' » ? Que faire de ses fichiers ?');
}
function menuProjet(projet) {
  return () => feuille([
    { nom: '🧠 Ce que Claude a appris', faire: () => { location.hash = '#/memoire'; } },
    { nom: 'Fournisseurs d\'IA', faire: voirFournisseurs },
    { nom: 'Supprimer ce projet', danger: true, faire: () => supprimerProjet(projet) },
    { nom: (pref.get('lectureAuto', false) ? '✓ ' : '') + 'Lire les réponses à voix haute automatiquement', faire: basculerLecture },
    { nom: 'Ouvrir la page des aperçus', faire: () => window.open(infos.apercu || '/', '_blank') },
  ]);
}
async function vueProjet(projet, onglet, chemin) {
  entete(projet, '#/', menuProjet(projet));
  vue.className = '';
  const corps = h('div');
  const base = '#/p/' + enc(projet);
  const tab = (id, nom, cible) => h('button', { class: onglet === id ? 'actif' : '', onclick: () => { location.hash = cible; } }, nom);
  vue.replaceChildren(h('div', { class: 'onglets' }, tab('d', 'Discussions', base), tab('f', 'Fichiers', base + '/f/'), tab('g', 'En ligne', base + '/g')), corps);
  if (onglet === 'f') return vueFichiers(projet, chemin || '', corps);
  if (onglet === 'g') return vueEnLigne(projet, corps);
  corps.replaceChildren(h('div', { class: 'liste' },
    h('button', { class: 'bouton', onclick: () => { location.hash = base + '/c/nouvelle'; } }, '+ Nouvelle discussion')));
  const d = await api('/api/conversations?project=' + enc(projet));
  corps.append(h('div', { class: 'liste' }, d.conversations.length ? d.conversations.map(c =>
    h('button', { class: 'element', onclick: () => { location.hash = base + '/c/' + c.id; } },
      h('span', { class: 'nom' }, c.title || 'Discussion'),
      c.running ? h('span', { class: 'travaille' }, 'en cours…') : h('span', { class: 'info' }, quand(c.updated))))
    : h('div', { class: 'vide' }, 'Pas encore de discussion dans ce projet.')));
}

async function vueFichiers(projet, chemin, corps) {
  const d = await api('/api/files?project=' + enc(projet) + '&path=' + enc(chemin));
  const base = '#/p/' + enc(projet) + '/f/';
  const parent = chemin.split('/').slice(0, -1).join('/');
  const apercu = (infos.apercu || '') + '/p/' + enc(projet) + '/' + (chemin ? encChemin(chemin) : '');
  const items = [h('div', { class: 'chemin' }, '📂 ' + projet + (chemin ? ' / ' + chemin.split('/').join(' / ') : ''))];
  if (chemin) items.push(h('button', { class: 'element', onclick: () => { location.hash = base + enc(parent); } }, h('span', { class: 'pastille' }, '↩'), h('span', { class: 'nom' }, 'Dossier précédent')));
  if (d.type === 'dir') {
    items.push(h('a', { class: 'element', href: apercu + (chemin ? '/' : ''), target: '_blank', rel: 'noopener' },
      h('span', { class: 'pastille' }, '👁'), h('span', { class: 'nom' }, 'Ouvrir ce dossier en aperçu')));
    if (!d.entries.length) items.push(h('div', { class: 'vide' }, 'Ce dossier est vide. Demande à Claude d\'y créer des fichiers.'));
    for (const e of d.entries) {
      const p = chemin ? chemin + '/' + e.name : e.name;
      items.push(h('button', { class: 'element', onclick: () => { location.hash = base + enc(p); } },
        h('span', { class: 'pastille' }, e.dir ? '📁' : /\.(png|jpe?g|gif|webp|svg)$/i.test(e.name) ? '🖼' : '📄'), h('span', { class: 'nom' }, e.name), e.dir ? null : h('span', { class: 'info' }, taille(e.size))));
    }
  } else {
    items.push(h('div', { class: 'actions-fichier' },
      h('a', { class: 'bouton second', href: rawUrl(projet, chemin, true) }, 'Télécharger'),
      /\.html?$/i.test(chemin) ? h('a', { class: 'bouton second', target: '_blank', rel: 'noopener', href: apercu }, 'Ouvrir l\'aperçu') : null));
    if (d.image) items.push(h('img', { class: 'vignette grande', src: rawUrl(projet, chemin) }));
    else if (d.tooBig) items.push(h('div', { class: 'vide' }, 'Fichier trop gros pour être affiché (' + taille(d.size) + ').'));
    else if (d.binary) items.push(h('div', { class: 'vide' }, 'Ce fichier n\'est pas du texte (' + taille(d.size) + ').'));
    else items.push(h('pre', { class: 'fichier' }, d.content));
  }
  corps.replaceChildren(h('div', { class: 'liste' }, items));
}

async function vueEnLigne(projet, corps) {
  corps.replaceChildren(h('div', { class: 'vide' }, 'Chargement…'));
  const d = await api('/api/git?project=' + enc(projet));
  if (!d.repo) {
    corps.replaceChildren(h('div', { class: 'liste' }, h('div', { class: 'carte-info' },
      h('h3', {}, 'Ce projet n\'est pas relié à GitHub'),
      h('p', {}, 'Pour mettre une app en ligne, crée un projet en copiant son dépôt GitHub (« + Nouveau projet », puis le champ « copier un dépôt »). Ensuite, ce bouton enverra les changements de Claude sur GitHub, et Coolify mettra l\'app à jour.'))));
    return;
  }
  const depot = d.remote.replace(/^https:\/\/github\.com\//, '').replace(/\.git$/, '');
  const nb = d.changes.length;
  const msg = h('input', { placeholder: 'Ce qui a changé (facultatif)', maxlength: 200 });
  const err = h('div', { class: 'erreur' });
  const ok = h('div', { class: 'succes' });
  const btn = h('button', { class: 'bouton', disabled: !nb && !d.ahead }, 'Mettre en ligne');
  btn.onclick = () => feuille([{ nom: 'Oui, mettre en ligne', fort: true, faire: async () => {
    btn.disabled = true; btn.textContent = 'Envoi en cours…'; err.textContent = ''; ok.textContent = '';
    try {
      const r = await api('/api/git/publish', { project: projet, message: msg.value });
      ok.textContent = 'C\'est envoyé sur GitHub (branche ' + r.branch + '). Si l\'app est reliée à Coolify, elle se met à jour dans quelques minutes.';
      btn.textContent = 'Envoyé ✓';
    } catch (x) { err.textContent = x.message; btn.disabled = false; btn.textContent = 'Mettre en ligne'; }
  } }], `Envoyer ${nb ? nb + ' changement' + (nb > 1 ? 's' : '') : 'les enregistrements'} sur GitHub (${depot}, branche ${d.branch}) ? L'app en ligne sera mise à jour.`);
  const codes = { M: 'modifié', A: 'ajouté', D: 'supprimé', R: 'renommé', '??': 'nouveau' };
  corps.replaceChildren(h('div', { class: 'liste' },
    h('div', { class: 'carte-info' },
      h('div', {}, '🌐 ', h('strong', {}, depot), ' · branche ', h('strong', {}, d.branch)),
      h('div', { class: 'info' }, 'Dernier enregistrement : ' + (d.last || '—')),
      !d.github ? h('div', { class: 'erreur' }, 'Il manque la clé GitHub : ajoute GITHUB_TOKEN dans Coolify pour pouvoir mettre en ligne.') : null),
    h('h3', { class: 'sous-titre' }, nb ? `${nb} changement${nb > 1 ? 's' : ''} pas encore en ligne` : (d.ahead ? `${d.ahead} enregistrement(s) pas encore en ligne` : 'Tout est déjà en ligne ✓')),
    ...d.changes.slice(0, 100).map(c => h('div', { class: 'element petit' }, h('span', { class: 'nom' }, c.file), h('span', { class: 'info' }, codes[c.code] || codes[c.code[0]] || c.code))),
    nb || d.ahead ? msg : null, btn, err, ok));
}

// ---------- discussion ----------
async function preparerImage(file) {
  if (!/^image\/(jpeg|png|webp)$/.test(file.type) || file.size < 1.2e6) return file;
  try {
    const bmp = await createImageBitmap(file);
    const k = Math.min(1, 1600 / Math.max(bmp.width, bmp.height));
    const c = document.createElement('canvas'); c.width = Math.round(bmp.width * k); c.height = Math.round(bmp.height * k);
    c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
    const blob = await new Promise(r => c.toBlob(r, 'image/jpeg', 0.85));
    return blob ? new File([blob], file.name.replace(/\.\w+$/, '') + '.jpg', { type: 'image/jpeg' }) : file;
  } catch { return file; }
}

async function vueChat(projet, id) {
  vue.className = 'chat';
  let convId = id === 'nouvelle' ? null : id;
  const fil = h('div', { id: 'fil' });
  const zone = h('textarea', { rows: 1, placeholder: 'Écris à Claude…', enterkeyhint: 'send' });
  const btn = h('button', { id: 'envoyer', 'aria-label': 'Envoyer' }, '↑');
  const fichier = h('input', { type: 'file', multiple: true, hidden: true });
  const trombone = h('button', { class: 'outil-saisie', 'aria-label': 'Joindre une photo ou un fichier', onclick: () => fichier.click() }, '📎');
  const micro = Reco ? h('button', { class: 'outil-saisie', 'aria-label': 'Dicter' }, '🎤') : null;
  const joints = h('div', { class: 'joints' });
  vue.replaceChildren(fil, h('div', { id: 'saisie-zone' }, joints, h('div', { id: 'saisie' }, trombone, micro, zone, btn, fichier)));
  let source = null, enCours = false, bulle = null, dernier = 0, attente = [];
  const enBas = () => { fil.scrollTop = fil.scrollHeight; };
  const presDuBas = () => fil.scrollHeight - fil.scrollTop - fil.clientHeight < 140;
  const ajuste = () => { zone.style.height = 'auto'; zone.style.height = Math.min(zone.scrollHeight, innerHeight * 0.4) + 'px'; };
  zone.addEventListener('input', ajuste);
  const etat = (v) => { enCours = v; btn.classList.toggle('stop', v); btn.textContent = v ? '■' : '↑'; btn.setAttribute('aria-label', v ? 'Arrêter' : 'Envoyer'); };

  // Pièces jointes
  function dessinerJoints() {
    joints.replaceChildren(...attente.map((a, i) => h('div', { class: 'joint' + (a.erreur ? ' en-erreur' : '') },
      a.apercu ? h('img', { src: a.apercu }) : h('span', { class: 'joint-icone' }, '📄'),
      h('span', { class: 'joint-nom' }, a.erreur || (a.path ? a.nom : 'Envoi…')),
      h('button', { 'aria-label': 'Retirer', onclick: () => { attente.splice(i, 1); dessinerJoints(); } }, '✕'))));
  }
  fichier.onchange = async () => {
    const liste = [...fichier.files].slice(0, 10); fichier.value = '';
    for (const f0 of liste) {
      const a = { nom: f0.name, apercu: f0.type.startsWith('image/') ? URL.createObjectURL(f0) : null };
      attente.push(a); dessinerJoints();
      try {
        const f = await preparerImage(f0);
        const r = await fetch('/api/upload?project=' + enc(projet) + '&name=' + enc(f.name), { method: 'POST', body: f, headers: { 'Content-Type': 'application/octet-stream' } });
        const d = await r.json().catch(() => ({}));
        if (r.status === 401) { afficherConnexion(); return; }
        if (!r.ok) throw new Error(d.error || 'Envoi impossible');
        a.path = d.path;
      } catch (x) { a.erreur = x.message; }
      dessinerJoints();
    }
  };

  // Dictée
  if (micro) {
    let reco = null;
    micro.onclick = () => {
      if (reco) { reco.stop(); return; }
      reco = new Reco(); reco.lang = 'fr-FR'; reco.interimResults = true; reco.continuous = false;
      const avant = zone.value ? zone.value.replace(/\s*$/, ' ') : '';
      reco.onresult = e => { let t = ''; for (const r of e.results) t += r[0].transcript; zone.value = avant + t; ajuste(); };
      reco.onerror = e => { if (e.error === 'not-allowed') toast('Autorise le micro pour cette appli dans les réglages du téléphone.'); };
      reco.onend = () => { reco = null; micro.classList.remove('ecoute'); };
      micro.classList.add('ecoute');
      try { reco.start(); } catch { reco = null; micro.classList.remove('ecoute'); }
    };
  }

  function msgMoi(t, pieces) {
    const imgs = (pieces || []).filter(p => /\.(png|jpe?g|gif|webp)$/i.test(p));
    const autres = (pieces || []).filter(p => !imgs.includes(p));
    fil.append(h('div', { class: 'msg moi' }, h('div', { class: 'bulle' },
      imgs.length ? h('div', { class: 'vignettes' }, imgs.map(p => h('img', { class: 'vignette', src: rawUrl(projet, p), loading: 'lazy' }))) : null,
      autres.map(p => h('a', { class: 'fichier-joint', href: rawUrl(projet, p, true) }, '📄 ' + p.split('/').pop().replace(/^\d{8}-\d{6}-[0-9a-f]{4}-/, ''))),
      t)));
  }
  function msgClaude() {
    const el = h('div', { class: 'msg claude' });
    const corps = h('div');
    const pied = h('div', { class: 'pied' });
    el.append(corps, pied);
    fil.append(el);
    let txt = null, brut = '', tout = '';
    return {
      get texteComplet() { return tout; },
      statut(t) { let st = $('.statut', corps); if (!st) { st = h('div', { class: 'statut' }); corps.append(st); } st.textContent = t; },
      vider() { corps.replaceChildren(); pied.replaceChildren(); txt = null; brut = ''; tout = ''; },
      texte(t) { const st = $('.statut', corps); if (st) st.remove(); if (!txt) { txt = h('div', { class: 'texte' }); brut = ''; corps.append(txt); } brut += t; tout += t; txt.innerHTML = markdown(brut, projet); },
      outil(t) { txt = null; tout += '\n'; corps.append(h('div', {}, h('span', { class: 'outil' }, '⚙︎ ' + t))); },
      erreur(t) { corps.append(h('div', { class: 'err' }, t)); },
      attente(on) { const p = $('.points', corps); if (on && !p) corps.append(h('div', { class: 'points' }, h('span'), h('span'), h('span'))); if (!on && p) p.remove(); },
      finir() {
        if (!tout.trim()) return null;
        const parlerBtn = h('button', { class: 'pied-btn parler', 'aria-label': 'Écouter' }, '🔊');
        parlerBtn.onclick = () => parler(tout, parlerBtn);
        const copier = h('button', { class: 'pied-btn', 'aria-label': 'Copier' }, '⧉');
        copier.onclick = () => navigator.clipboard.writeText(tout.trim()).then(() => toast('Réponse copiée'));
        const pasBien = h('button', { class: 'pied-btn', 'aria-label': 'Réponse pas bien' }, '👎');
        pasBien.onclick = () => avisNegatif(tout);
        pied.replaceChildren(parlerBtn, copier, pasBien);
        return parlerBtn;
      },
    };
  }
  // 👎 : il dit ce qui n'allait pas, Claude corrige et en tire une leçon pour la prochaine fois.
  function avisNegatif(reponse) {
    if (enCours) return toast('Attends la fin de sa réponse.');
    const raison = h('textarea', { class: 'champ', rows: 3, placeholder: 'Qu\'est-ce qui n\'allait pas ? (facultatif)' });
    const f = h('div', { class: 'feuille', onclick: e => { if (e.target === f) f.remove(); } },
      h('div', { class: 'boite' }, h('div', { class: 'feuille-titre' }, '👎 Réponse pas bien'),
        h('div', { class: 'feuille-texte' }, 'Claude va corriger et retenir la leçon pour ne pas refaire la même erreur.'), raison,
        h('button', { class: 'fort', onclick: () => {
          const debut = reponse.trim().replace(/\s+/g, ' ').slice(0, 80);
          zone.value = '👎 Ta réponse ne me convient pas' + (debut ? ' (celle qui commence par « ' + debut + '… »)' : '') + '.' + (raison.value.trim() ? ' ' + raison.value.trim() : '') + ' Corrige-toi et retiens la leçon.';
          f.remove(); envoyer();
        } }, 'Envoyer'),
        h('button', { onclick: () => f.remove() }, 'Annuler')));
    document.body.append(f); raison.focus();
  }
  function afficher(c) {
    fil.replaceChildren();
    for (const m of c.messages) {
      if (m.role === 'user') msgMoi(m.text, m.attachments);
      else { const b = msgClaude(); for (const p of m.parts || []) p.t === 'text' ? b.texte(p.v) : b.outil(p.v); if (m.error) b.erreur(m.error); b.finir(); }
    }
  }
  function ecouter() {
    if (source) source.close();
    etat(true);
    bulle = msgClaude(); bulle.attente(true); enBas();
    source = new EventSource('/api/stream?id=' + convId + '&from=' + dernier);
    source.onmessage = (e) => {
      const ev = JSON.parse(e.data);
      if (ev.n) dernier = ev.n;
      const bas = presDuBas();
      if (ev.type === 'text') { bulle.attente(false); bulle.texte(ev.text); bulle.attente(true); }
      else if (ev.type === 'tool') { bulle.attente(false); bulle.outil(ev.text); bulle.attente(true); }
      else if (ev.type === 'error') { bulle.attente(false); bulle.erreur(ev.text); }
      else if (ev.type === 'reset') { bulle.vider(); bulle.statut('Je reprends la discussion…'); bulle.attente(true); }
      else if (ev.type === 'status') { bulle.statut(ev.text); }
      else if (ev.type === 'done') {
        bulle.attente(false); source.close(); source = null; etat(false);
        const b = bulle.finir();
        if (b && pref.get('lectureAuto', false) && document.visibilityState === 'visible') parler(bulle.texteComplet, b);
      }
      if (bas) enBas();
    };
    source.onerror = () => { if (source && source.readyState === EventSource.CLOSED) { source = null; recharger(); } };
  }
  async function recharger() {
    if (!convId) return;
    const c = await api('/api/conversation?project=' + enc(projet) + '&id=' + convId);
    entete(c.title || 'Discussion', '#/p/' + enc(projet), menuChat);
    afficher(c); dernier = 0;
    if (c.running) ecouter(); else { etat(false); enBas(); }
  }
  function menuChat() {
    feuille([
      { nom: '📚 Lui apprendre quelque chose avec un document', faire: () => {
        zone.value = 'Apprends cette compétence à partir de ce document, et retiens-la pour la suite : '; ajuste(); fichier.click();
      } },
      { nom: 'Nouvelle discussion', faire: () => { location.hash = '#/p/' + enc(projet) + '/c/nouvelle'; } },
      { nom: 'Voir les fichiers du projet', faire: () => { location.hash = '#/p/' + enc(projet) + '/f/'; } },
      { nom: 'Mettre en ligne', faire: () => { location.hash = '#/p/' + enc(projet) + '/g'; } },
      { nom: (pref.get('lectureAuto', false) ? '✓ ' : '') + 'Lire les réponses à voix haute', faire: basculerLecture },
      ...(convId ? [{ nom: 'Supprimer cette discussion', danger: true, faire: async () => {
        try { await api('/api/conversation/delete', { project: projet, id: convId }); location.hash = '#/p/' + enc(projet); } catch (x) { toast(x.message); }
      } }] : []),
    ]);
  }
  async function envoyer() {
    if (enCours) { await api('/api/stop', { id: convId }).catch(() => {}); return; }
    if (attente.some(a => !a.path && !a.erreur)) return toast('Attends la fin de l\'envoi des fichiers.');
    const pieces = attente.filter(a => a.path).map(a => a.path);
    const t = zone.value.trim(); if (!t && !pieces.length) return;
    if ('speechSynthesis' in window) speechSynthesis.cancel();
    btn.disabled = true;
    try {
      const d = await api('/api/chat', { project: projet, id: convId, message: t, attachments: pieces });
      zone.value = ''; ajuste(); attente = []; dessinerJoints();
      const vide = $('.vide', fil); if (vide) vide.remove();
      msgMoi(t || 'Regarde les fichiers joints.', pieces);
      if (!convId) { convId = d.id; history.replaceState(null, '', '#/p/' + enc(projet) + '/c/' + convId); entete((t || 'Fichiers joints').slice(0, 60), '#/p/' + enc(projet), menuChat); }
      dernier = 0; ecouter();
    } catch (x) { if (x.message !== 'connexion') toast(x.message); }
    btn.disabled = false;
  }
  btn.onclick = envoyer;
  zone.addEventListener('keydown', e => { if (e.key === 'Enter' && !e.shiftKey && !matchMedia('(pointer: coarse)').matches) { e.preventDefault(); envoyer(); } });
  const reveil = () => { if (document.visibilityState === 'visible' && enCours && !source) recharger(); };
  document.addEventListener('visibilitychange', reveil);
  quitter = () => { if (source) source.close(); document.removeEventListener('visibilitychange', reveil); if ('speechSynthesis' in window) speechSynthesis.cancel(); };

  if (convId) await recharger();
  else {
    entete('Nouvelle discussion', '#/p/' + enc(projet), menuChat); etat(false);
    fil.append(h('div', { class: 'vide' }, h('div', { class: 'accueil-titre' }, 'Projet « ' + projet + ' »'),
      'Demande à Claude ce que tu veux. Il peut modifier les fichiers du projet, regarder tes photos (📎), te donner des liens pour tester, et tu peux lui parler (🎤).'));
    const brouillon = pref.get('brouillon', null);
    if (brouillon && brouillon.projet === projet) { zone.value = brouillon.texte; pref.set('brouillon', null); ajuste(); }
    zone.focus();
  }
}

// ---------- navigation ----------
async function route() {
  if (quitter) { quitter(); quitter = null; }
  const parts = location.hash.replace(/^#\/?/, '').split('/');
  try {
    if (parts[0] === 'memoire') return await vueMemoire();
    if (parts[0] === 'p' && parts[1]) {
      const projet = decodeURIComponent(parts[1]);
      if (parts[2] === 'c' && parts[3]) return await vueChat(projet, parts[3]);
      if (parts[2] === 'f') return await vueProjet(projet, 'f', decodeURIComponent(parts.slice(3).join('/')));
      if (parts[2] === 'g') return await vueProjet(projet, 'g');
      return await vueProjet(projet, 'd');
    }
    await vueProjets();
  } catch (x) {
    if (x.message !== 'connexion') vue.replaceChildren(h('div', { class: 'vide' }, x.message, h('br'), h('br'),
      h('button', { class: 'bouton second', onclick: () => { location.hash = '#/'; route(); } }, 'Retour aux projets')));
  }
}
async function demarrer() {
  infos = await api('/api/me');
  // Résultat d'une mise à jour de Claude VPS par lui-même : on le montre une fois.
  if (infos.maj && infos.maj.quand > pref.get('majVue', 0) && Date.now() - infos.maj.quand < 86400000) {
    pref.set('majVue', infos.maj.quand);
    setTimeout(() => feuille([], (infos.maj.ok ? '✅ ' : '⚠️ ') + infos.maj.message), 300);
  }
  if (infos.proposition && infos.proposition.quand > pref.get('propositionVue', 0)) {
    pref.set('propositionVue', infos.proposition.quand);
    setTimeout(() => montrerProposition(infos.proposition), 600);
  }
  const r = new URLSearchParams(location.search).get('retour');
  if (r) { history.replaceState(null, '', '/' + location.hash); location.href = '/api/passe?r=' + enc(r); return; }
  route();
}
addEventListener('hashchange', route);
(async () => {
  try { await demarrer(); } catch (x) { if (x.message !== 'connexion') vue.replaceChildren(h('div', { class: 'vide' }, 'Serveur injoignable. Vérifie ta connexion puis rouvre l\'appli.')); }
})();
if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});
