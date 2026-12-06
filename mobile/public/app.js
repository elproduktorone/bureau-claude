'use strict';
// Claude VPS (elproduktor) : l'appli du téléphone.
const $ = (s, el = document) => el.querySelector(s);
const vue = $('#vue'), titre = $('#titre'), retour = $('#retour'), menu = $('#menu');
let quitter = null; // nettoyage de la vue en cours

function h(tag, attrs = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === 'class') el.className = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (v !== false && v != null) el.setAttribute(k, v === true ? '' : v);
  }
  for (const k of kids.flat()) if (k != null) el.append(k.nodeType ? k : document.createTextNode(String(k)));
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
function feuille(actions) {
  const f = h('div', { class: 'feuille', onclick: e => { if (e.target === f) f.remove(); } },
    h('div', { class: 'boite' }, actions.map(a => h('button', { class: a.danger ? 'danger' : '', onclick: () => { f.remove(); a.faire(); } }, a.nom)),
      h('button', { onclick: () => f.remove() }, 'Annuler')));
  document.body.append(f);
}

// ---------- texte de Claude (Markdown simple, sans HTML brut) ----------
function esc(s) { return s.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }
function inline(s) {
  return esc(s)
    .replace(/`([^`\n]+)`/g, '<code>$1</code>')
    .replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>')
    .replace(/(^|[\s(])\*([^*\n]+)\*/g, '$1<em>$2</em>')
    .replace(/(https?:\/\/[^\s<)]+)/g, '<a href="$1" target="_blank" rel="noopener">$1</a>');
}
function markdown(src) {
  const out = []; const lines = src.replace(/\r/g, '').split('\n'); let i = 0;
  while (i < lines.length) {
    const l = lines[i];
    if (/^```/.test(l)) {
      const code = []; i++;
      while (i < lines.length && !/^```/.test(lines[i])) code.push(lines[i++]);
      i++; out.push('<pre><code>' + esc(code.join('\n')) + '</code></pre>'); continue;
    }
    if (/^#{1,6}\s/.test(l)) { out.push('<h3>' + inline(l.replace(/^#+\s/, '')) + '</h3>'); i++; continue; }
    if (/^\s*[-*•]\s/.test(l)) {
      const items = [];
      while (i < lines.length && /^\s*[-*•]\s/.test(lines[i])) items.push('<li>' + inline(lines[i++].replace(/^\s*[-*•]\s/, '')) + '</li>');
      out.push('<ul>' + items.join('') + '</ul>'); continue;
    }
    if (/^\s*\d+[.)]\s/.test(l)) {
      const items = [];
      while (i < lines.length && /^\s*\d+[.)]\s/.test(lines[i])) items.push('<li>' + inline(lines[i++].replace(/^\s*\d+[.)]\s/, '')) + '</li>');
      out.push('<ol>' + items.join('') + '</ol>'); continue;
    }
    if (!l.trim()) { i++; continue; }
    const para = [];
    while (i < lines.length && lines[i].trim() && !/^(```|#{1,6}\s|\s*[-*•]\s|\s*\d+[.)]\s)/.test(lines[i])) para.push(inline(lines[i++]));
    out.push('<p>' + para.join('<br>') + '</p>');
  }
  return out.join('');
}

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
      try { await api('/api/login', { password: mdp.value }); mdp.value = ''; route(); }
      catch (x) { err.textContent = x.message; btn.disabled = false; }
    } }, h('input', { type: 'text', name: 'username', value: 'elproduktor', autocomplete: 'username', hidden: true }), mdp, btn, err)));
  mdp.focus();
}

// ---------- projets ----------
async function vueProjets() {
  entete('Mes projets', null, () => feuille([{ nom: 'Se déconnecter', danger: true, faire: async () => { await api('/api/logout', {}); afficherConnexion(); } }]));
  vue.className = '';
  const liste = h('div', { class: 'liste' }, h('div', { class: 'vide' }, 'Chargement…'));
  const nom = h('input', { placeholder: 'Nom du nouveau projet', maxlength: 60 });
  const err = h('div', { class: 'erreur' });
  vue.replaceChildren(
    h('form', { class: 'nouveau', onsubmit: async e => {
      e.preventDefault(); err.textContent = '';
      try { const d = await api('/api/projects', { name: nom.value }); location.hash = '#/p/' + enc(d.name); }
      catch (x) { err.textContent = x.message; }
    } }, nom, h('button', { class: 'bouton', type: 'submit' }, 'Créer')), err, liste);
  const d = await api('/api/projects');
  liste.replaceChildren(...(d.projects.length ? d.projects.map(p =>
    h('button', { class: 'element', onclick: () => { location.hash = '#/p/' + enc(p.name); } },
      h('span', { class: 'pastille' }, '📁'), h('span', { class: 'nom' }, p.name), h('span', { class: 'info' }, quand(p.updated))))
    : [h('div', { class: 'vide' }, 'Aucun projet pour l\'instant. Donne un nom ci-dessus pour en créer un.')]));
}

async function vueProjet(projet, onglet, chemin) {
  entete(projet, '#/', null);
  vue.className = '';
  const corps = h('div');
  const tab = (id, nom) => h('button', { class: onglet === id ? 'actif' : '', onclick: () => { location.hash = '#/p/' + enc(projet) + (id === 'f' ? '/f/' : ''); } }, nom);
  vue.replaceChildren(h('div', { class: 'onglets' }, tab('d', 'Discussions'), tab('f', 'Fichiers')), corps);
  if (onglet === 'f') return vueFichiers(projet, chemin || '', corps);
  corps.replaceChildren(h('div', { class: 'liste' },
    h('button', { class: 'bouton', onclick: () => { location.hash = '#/p/' + enc(projet) + '/c/nouvelle'; } }, '+ Nouvelle discussion')));
  const d = await api('/api/conversations?project=' + enc(projet));
  corps.append(h('div', { class: 'liste' }, d.conversations.length ? d.conversations.map(c =>
    h('button', { class: 'element', onclick: () => { location.hash = '#/p/' + enc(projet) + '/c/' + c.id; } },
      h('span', { class: 'nom' }, c.title || 'Discussion'),
      c.running ? h('span', { class: 'travaille' }, 'en cours…') : h('span', { class: 'info' }, quand(c.updated))))
    : h('div', { class: 'vide' }, 'Pas encore de discussion dans ce projet.')));
}

async function vueFichiers(projet, chemin, corps) {
  const d = await api('/api/files?project=' + enc(projet) + '&path=' + enc(chemin));
  const base = '#/p/' + enc(projet) + '/f/';
  const parent = chemin.split('/').slice(0, -1).join('/');
  const items = [h('div', { class: 'chemin' }, '📂 ' + projet + (chemin ? ' / ' + chemin.split('/').join(' / ') : ''))];
  if (chemin) items.push(h('button', { class: 'element', onclick: () => { location.hash = base + enc(parent); } }, h('span', { class: 'pastille' }, '↩'), h('span', { class: 'nom' }, 'Dossier précédent')));
  if (d.type === 'dir') {
    if (!d.entries.length) items.push(h('div', { class: 'vide' }, 'Ce dossier est vide. Demande à Claude d\'y créer des fichiers.'));
    for (const e of d.entries) {
      const p = chemin ? chemin + '/' + e.name : e.name;
      items.push(h('button', { class: 'element', onclick: () => { location.hash = base + enc(p); } },
        h('span', { class: 'pastille' }, e.dir ? '📁' : '📄'), h('span', { class: 'nom' }, e.name), e.dir ? null : h('span', { class: 'info' }, taille(e.size))));
    }
  } else if (d.tooBig) items.push(h('div', { class: 'vide' }, 'Fichier trop gros pour être affiché (' + taille(d.size) + ').'));
  else if (d.binary) items.push(h('div', { class: 'vide' }, 'Ce fichier n\'est pas du texte (' + taille(d.size) + ').'));
  else items.push(h('pre', { class: 'fichier' }, d.content));
  corps.replaceChildren(h('div', { class: 'liste' }, items));
}

// ---------- discussion ----------
async function vueChat(projet, id) {
  vue.className = 'chat';
  let convId = id === 'nouvelle' ? null : id;
  const fil = h('div', { id: 'fil' });
  const zone = h('textarea', { rows: 1, placeholder: 'Écris à Claude…', enterkeyhint: 'send' });
  const btn = h('button', { id: 'envoyer', 'aria-label': 'Envoyer' }, '↑');
  vue.replaceChildren(fil, h('div', { id: 'saisie' }, zone, btn));
  let source = null, enCours = false, bulle = null, dernier = 0;
  const enBas = () => { fil.scrollTop = fil.scrollHeight; };
  const presDuBas = () => fil.scrollHeight - fil.scrollTop - fil.clientHeight < 120;
  const ajuste = () => { zone.style.height = 'auto'; zone.style.height = Math.min(zone.scrollHeight, innerHeight * 0.4) + 'px'; };
  zone.addEventListener('input', ajuste);
  const etat = (v) => { enCours = v; btn.classList.toggle('stop', v); btn.textContent = v ? '■' : '↑'; btn.setAttribute('aria-label', v ? 'Arrêter' : 'Envoyer'); };

  function msgMoi(t) { fil.append(h('div', { class: 'msg moi' }, h('div', { class: 'bulle' }, t))); }
  function msgClaude() {
    const el = h('div', { class: 'msg claude' });
    fil.append(el);
    let txt = null, brut = '';
    return {
      el,
      texte(t) { if (!txt) { txt = h('div', { class: 'texte' }); brut = ''; el.append(txt); } brut += t; txt.innerHTML = markdown(brut); },
      outil(t) { txt = null; el.append(h('div', {}, h('span', { class: 'outil' }, '⚙︎ ' + t))); },
      erreur(t) { el.append(h('div', { class: 'err' }, t)); },
      attente(on) { const p = $('.points', el); if (on && !p) el.append(h('div', { class: 'points' }, h('span'), h('span'), h('span'))); if (!on && p) p.remove(); },
    };
  }
  function afficher(c) {
    fil.replaceChildren();
    for (const m of c.messages) {
      if (m.role === 'user') msgMoi(m.text);
      else { const b = msgClaude(); for (const p of m.parts || []) p.t === 'text' ? b.texte(p.v) : b.outil(p.v); if (m.error) b.erreur(m.error); }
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
      else if (ev.type === 'done') { bulle.attente(false); source.close(); source = null; etat(false); }
      if (bas) enBas();
    };
    source.onerror = () => {
      // Le téléphone a coupé (écran éteint...) : on recharge la discussion quand il revient.
      if (source && source.readyState === EventSource.CLOSED) { source = null; recharger(); }
    };
  }
  async function recharger() {
    if (!convId) return;
    const c = await api('/api/conversation?project=' + enc(projet) + '&id=' + convId);
    entete(c.title || 'Discussion', '#/p/' + enc(projet), menuChat);
    afficher(c); dernier = 0;
    if (c.running) {
      // On rejoue le travail en cours depuis le début.
      ecouter();
    } else { etat(false); enBas(); }
  }
  function menuChat() {
    feuille([
      { nom: 'Nouvelle discussion', faire: () => { location.hash = '#/p/' + enc(projet) + '/c/nouvelle'; } },
      { nom: 'Voir les fichiers du projet', faire: () => { location.hash = '#/p/' + enc(projet) + '/f/'; } },
      ...(convId ? [{ nom: 'Supprimer cette discussion', danger: true, faire: async () => {
        try { await api('/api/conversation/delete', { project: projet, id: convId }); location.hash = '#/p/' + enc(projet); } catch (x) { alert(x.message); }
      } }] : []),
    ]);
  }
  async function envoyer() {
    if (enCours) { await api('/api/stop', { id: convId }).catch(() => {}); return; }
    const t = zone.value.trim(); if (!t) return;
    btn.disabled = true;
    try {
      const d = await api('/api/chat', { project: projet, id: convId, message: t });
      zone.value = ''; ajuste();
      msgMoi(t);
      if (!convId) { convId = d.id; history.replaceState(null, '', '#/p/' + enc(projet) + '/c/' + convId); entete(t.slice(0, 60), '#/p/' + enc(projet), menuChat); }
      dernier = 0; ecouter();
    } catch (x) { if (x.message !== 'connexion') { const b = msgClaude(); b.erreur(x.message); enBas(); } }
    btn.disabled = false;
  }
  btn.onclick = envoyer;
  zone.addEventListener('keydown', e => { if (e.key === 'Enter' && !e.shiftKey && !('ontouchstart' in window)) { e.preventDefault(); envoyer(); } });
  const reveil = () => { if (document.visibilityState === 'visible' && enCours && !source) recharger(); };
  document.addEventListener('visibilitychange', reveil);
  quitter = () => { if (source) source.close(); document.removeEventListener('visibilitychange', reveil); };

  if (convId) await recharger();
  else {
    entete('Nouvelle discussion', '#/p/' + enc(projet), menuChat); etat(false);
    fil.append(h('div', { class: 'vide' }, 'Projet « ' + projet + ' ». Demande à Claude ce que tu veux : il peut lire et modifier les fichiers de ce projet.'));
    zone.focus();
  }
}

// ---------- navigation ----------
async function route() {
  if (quitter) { quitter(); quitter = null; }
  const parts = location.hash.replace(/^#\/?/, '').split('/');
  try {
    if (parts[0] === 'p' && parts[1]) {
      const projet = decodeURIComponent(parts[1]);
      if (parts[2] === 'c' && parts[3]) return await vueChat(projet, parts[3]);
      if (parts[2] === 'f') return await vueProjet(projet, 'f', decodeURIComponent(parts.slice(3).join('/')));
      return await vueProjet(projet, 'd');
    }
    await vueProjets();
  } catch (x) {
    if (x.message !== 'connexion') vue.replaceChildren(h('div', { class: 'vide' }, x.message, h('br'), h('br'),
      h('button', { class: 'bouton second', onclick: () => { location.hash = '#/'; route(); } }, 'Retour aux projets')));
  }
}
addEventListener('hashchange', route);
(async () => {
  try { await api('/api/me'); route(); } catch (x) { if (x.message !== 'connexion') vue.replaceChildren(h('div', { class: 'vide' }, 'Serveur injoignable. Vérifie ta connexion puis rouvre l\'appli.')); }
})();
if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});
