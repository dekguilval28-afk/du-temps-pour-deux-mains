/* ---------- Connexion à Supabase (base partagée) ---------- */
const SB_URL = 'https://gaazttgwdbpgxlznwikq.supabase.co';
const SB_KEY = 'sb_publishable_7JF2hJhSzFjcCvKrhjR9zw_ss9s-edH';
const SB_HEADERS = { apikey: SB_KEY, 'Content-Type': 'application/json' };
async function sb(path, opts = {}) {
  const r = await fetch(SB_URL + path, { ...opts, headers: { ...SB_HEADERS, ...(opts.headers || {}) } });
  if (!r.ok) throw new Error(r.status + ' ' + await r.text());
  const t = await r.text(); return t ? JSON.parse(t) : null;
}
const rpc = (name, body) => sb('/rest/v1/rpc/' + name, { method: 'POST', body: JSON.stringify(body || {}) });
const contactCache = new Map();

window.dataSdk = {
  handler: null,
  async load() {
    try {
      await rpc('purge_expired');
      const rows = await sb('/rest/v1/annonces?select=id,created_at,type,categorie,titre,description,commune,duree,status,accepted_at,removal_at&order=created_at.desc');
      return rows.map(r => ({ ...r, __backendId: r.id }));
    } catch (e) { return null; }
  },
  async refresh() { const rows = await this.load(); if (rows && this.handler) this.handler.onDataChanged(rows); },
  async init(h) {
    this.handler = h;
    if (SB_URL.includes('VOTRE')) { document.getElementById('status').textContent = 'Base de données non configurée.'; return { isOk: false }; }
    await this.refresh();
    setInterval(() => this.refresh(), 5000);
    return { isOk: true };
  },
  async create(o) {
    try {
      if (o.type === 'contact') {
        await sb('/rest/v1/contacts', { method: 'POST', headers: { Prefer: 'return=minimal' }, body: JSON.stringify({
          contact_type: o.contact_type, contact_nom: o.contact_nom, contact_civilite: o.contact_civilite,
          contact_ville: o.contact_ville, contact_email: o.contact_email, contact_telephone: o.contact_telephone,
          contact_description: o.contact_description }) });
      } else {
        await rpc('create_annonce', { p_type: o.type, p_categorie: o.categorie, p_titre: o.titre || '', p_description: o.description,
          p_commune: o.commune, p_duree: o.duree, p_nom: o.nom_prenom, p_civilite: o.civilite, p_email: o.email,
          p_telephone: o.telephone, p_code_hash: o.code_hash });
      }
      await this.refresh(); return { isOk: true };
    } catch (e) { return { isOk: false, error: e.message }; }
  },
  async update(o) {
    try {
      const [r] = await rpc('accept_annonce', { p_id: o.__backendId });
      await this.refresh();
      return { isOk: true, accepted_at: r.acc, removal_at: r.rem };
    } catch (e) { return { isOk: false }; }
  },
  async delete(o, codeHash) {
    try { const ok = await rpc('delete_annonce', { p_id: o.__backendId, p_code_hash: codeHash }); await this.refresh(); return { isOk: ok === true }; }
    catch (e) { return { isOk: false }; }
  },
  async contact(id) { try { const [c] = await rpc('get_contact', { p_id: id }); return c || null; } catch (e) { return null; } }
};

/* ---------- Utilitaires ---------- */
const $ = id => document.getElementById(id);
const CATS = new Set(['Jardinage','Bricolage','Courses','Informatique','Transport','Animaux','Autre']);
const records = new Map();
const timers = new Map();
let selectedId = null, pending = null, previousFocus = null;

// Durées de 30 min à 8 h par tranches de 30 min
(() => {
  const sel = $('publish-duration');
  for (let m = 30; m <= 480; m += 30) {
    const h = Math.floor(m / 60), r = m % 60;
    const label = m < 60 ? `${m} minutes` : (r ? `${h} h ${String(r).padStart(2,'0')}` : `${h} heure${h > 1 ? 's' : ''}`);
    sel.appendChild(new Option(label, label));
  }
})();

function message(id, text, error = false) { const n = $(id); n.textContent = text; n.style.color = error ? '#a84839' : '#173e35'; }
function formatDate(v) { const d = new Date(v); return isNaN(d) ? '' : new Intl.DateTimeFormat('fr-FR', { day:'numeric', month:'short', year:'numeric', hour:'2-digit', minute:'2-digit' }).format(d); }
async function hashCode(code) { const b = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(code)); return [...new Uint8Array(b)].map(x => x.toString(16).padStart(2,'0')).join(''); }
function val(item, keys) { for (const k of keys) { const v = item?.[k]; if (v && String(v).trim()) return String(v).trim(); } return 'Non renseigné'; }
const fmt = s => `${Math.floor(s/60)}:${String(s%60).padStart(2,'0')}`;

function openModal(id) { previousFocus = document.activeElement; $(id).hidden = false; document.body.style.overflow = 'hidden'; $(id).querySelector('button,input,select')?.focus(); }
function closeModals() { document.querySelectorAll('.modal').forEach(m => m.hidden = true); document.body.style.overflow = ''; previousFocus?.focus?.(); }

/* ---------- Affichage ---------- */
function fillContact(box, item) {
  box.querySelector('.c-name').textContent = 'Nom et prénom : ' + val(item, ['nom_prenom']);
  box.querySelector('.c-email').textContent = 'E-mail : ' + val(item, ['email']);
  box.querySelector('.c-phone').textContent = 'Numéro de téléphone : ' + val(item, ['telephone']);
}

function tick(item) {
  const t = timers.get(item.__backendId);
  if (!t) return;
  const now = Date.now();
  if (t.phase === 'contact') {
    t.remaining = Math.max(0, Math.ceil((t.contactEnd - now) / 1000));
    if (t.remaining <= 0) t.phase = 'removal';
  }
  if (t.phase === 'removal') {
    t.remaining = Math.max(0, Math.ceil((t.removalEnd - now) / 1000));
    if (t.remaining <= 0) { clearInterval(t.interval); window.dataSdk.refresh(); return; }
  }
  const showContact = t.phase === 'contact';
  if (showContact && !contactCache.has(item.__backendId)) {
    contactCache.set(item.__backendId, {});
    window.dataSdk.contact(item.__backendId).then(c => { if (c) contactCache.set(item.__backendId, c); tick(item); });
  }
  const view = { ...item, ...(contactCache.get(item.__backendId) || {}) };
  // Carte
  document.querySelectorAll(`[data-record-id="${item.__backendId}"]`).forEach(card => {
    const box = card.querySelector('.contact-box'), timer = card.querySelector('.c-timer');
    box.classList.toggle('hidden', !showContact); if (showContact) fillContact(box, view);
    timer.classList.toggle('red', !showContact);
    timer.textContent = showContact ? `Coordonnées visibles encore ${fmt(t.remaining)}.` : `Annonce retirée définitivement dans ${fmt(t.remaining)}.`;
  });
  // Détail
  if (selectedId === item.__backendId) {
    const cb = $('contact-box'); cb.classList.toggle('hidden', !showContact); if (showContact) { $('contact-name').textContent = 'Nom et prénom : ' + val(view,['nom_prenom']); $('contact-email').textContent = 'E-mail : ' + val(view,['email']); $('contact-phone').textContent = 'Numéro de téléphone : ' + val(view,['telephone']); }
    $('contact-countdown').textContent = showContact ? `Coordonnées visibles encore ${fmt(t.remaining)}.` : `Annonce retirée définitivement dans ${fmt(t.remaining)}.`;
  }
}

function startTimer(item) {
  const old = timers.get(item.__backendId); if (old) clearInterval(old.interval);
  const contactEnd = Date.parse(item.accepted_at) || Date.now() + 180000;
  const removalEnd = Date.parse(item.removal_at) || contactEnd + 300000;
  const t = { phase: Date.now() < contactEnd ? 'contact' : 'removal', remaining: 0, contactEnd, removalEnd };
  t.interval = setInterval(() => tick(item), 1000);
  timers.set(item.__backendId, t);
  tick(item);
}

function renderCard(node, item) {
  const isAcc = item.status === 'accepted';
  node.dataset.recordId = item.__backendId;
  node.querySelector('.tag').textContent = item.type === 'offre' ? 'JE PROPOSE' : 'J’AI BESOIN';
  node.querySelector('h3').textContent = item.titre || '';
  node.querySelector('.desc').textContent = item.description || '';
  node.querySelector('.desc').style.display = 'none';
  node.querySelector('.muted').textContent = `${item.categorie || 'Autre'} · ${item.commune || ''} · ${formatDate(item.created_at)}`;
  node.querySelector('.l-pending').classList.toggle('hidden', isAcc);
  node.querySelector('.l-accepted').classList.toggle('hidden', !isAcc);
  node.querySelector('.contact-box').classList.toggle('hidden', !(isAcc && timers.get(item.__backendId)?.phase === 'contact'));
  if (isAcc && timers.has(item.__backendId)) tick(item);
}

function render() {
  const q = $('search').value.trim().toLocaleLowerCase('fr');
  const type = $('type-filter').value, cat = $('category-filter').value;
  const all = [...records.values()];
  const list = $('list');
  const matches = (!type || !cat) ? [] : all.filter(i => i.type === type && i.categorie === cat &&
    (!q || [i.titre, i.description, i.commune].some(v => String(v || '').toLocaleLowerCase('fr').includes(q))))
    .sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)));
  const ids = new Set(matches.map(i => i.__backendId));
  [...list.children].forEach(n => { if (!ids.has(n.dataset.recordId)) n.remove(); });
  matches.forEach(item => {
    let node = [...list.children].find(n => n.dataset.recordId === item.__backendId);
    if (!node) {
      node = $('listing-template').content.firstElementChild.cloneNode(true);
      node.querySelector('.l-open').onclick = () => showDetail(item.__backendId);
      node.querySelector('.l-pending').onclick = () => askConfirm(item);
      node.querySelector('.l-accepted').onclick = () => showDetail(item.__backendId);
      list.appendChild(node);
    }
    renderCard(node, item);
  });
  const offers = all.filter(i => i.type === 'offre').length, needs = all.filter(i => i.type === 'demande').length;
  $('online-count').textContent = `Annonces en ligne : ${all.length}`;
  $('offer-count').textContent = `Je propose : ${offers} annonce${offers > 1 ? 's' : ''}`;
  $('need-count').textContent = `J’ai besoin : ${needs} annonce${needs > 1 ? 's' : ''}`;
  $('empty').classList.toggle('hidden', matches.length > 0);
  renderAdmin();
}

function showDetail(id) {
  const item = records.get(id); if (!item) return;
  selectedId = id;
  $('detail-type').textContent = item.type === 'offre' ? 'JE PROPOSE' : 'J’AI BESOIN';
  $('detail-title').textContent = item.titre || '';
  $('detail-meta').textContent = [item.categorie, item.commune, formatDate(item.created_at)].filter(Boolean).join(' · ');
  $('detail-duration').textContent = item.duree ? `Durée souhaitée : ${item.duree}` : '';
  $('detail-description').textContent = item.description || '';
  const isAcc = item.status === 'accepted';
  $('request-pending').classList.toggle('hidden', isAcc);
  $('request-accepted').classList.toggle('hidden', !isAcc);
  $('show-delete').disabled = isAcc;
  $('show-delete').title = isAcc ? 'Une annonce acceptée ne peut plus être supprimée.' : '';
  $('delete-form').classList.add('hidden'); $('delete-form').reset(); message('delete-message', '');
  if (isAcc && timers.has(id)) tick(item); else { $('contact-box').classList.add('hidden'); $('contact-countdown').textContent = ''; }
  openModal('detail-modal');
}

function askConfirm(item) { if (!item || item.status === 'accepted') return; pending = item; openModal('confirm-modal'); }

async function acceptItem(item) {
  const accepted = { ...item, status: 'accepted', accepted_at: new Date(Date.now() + 180000).toISOString(), removal_at: new Date(Date.now() + 480000).toISOString() };
  const r = await window.dataSdk.update(accepted);
  if (!r.isOk) { message('status', 'Impossible d’accepter la demande. Réessayez.', true); return; }
  accepted.accepted_at = r.accepted_at; accepted.removal_at = r.removal_at;
  startTimer(accepted);
  if (selectedId === item.__backendId) showDetail(item.__backendId);
}

/* ---------- Administration (statistiques) ---------- */
(function initAdminPeriods() {
  const sel = $('admin-period');
  sel.appendChild(new Option('Toutes les années', 'all'));
  for (let y = 2026; y <= 2030; y++) sel.appendChild(new Option(`Toute l'année ${y}`, String(y)));
})();
function renderAdmin() {
  const period = $('admin-period').value;
  const items = [...records.values()].filter(i => {
    if (period === 'all') return true;
    return new Date(i.created_at).getFullYear() === Number(period);
  });
  $('admin-total').textContent = items.length;
  const bars = (id, entries) => { const root = $(id); root.innerHTML = ''; entries.forEach(([label, v]) => {
    const row = document.createElement('div');
    row.innerHTML = `<div style="display:flex;justify-content:space-between;font-size:14px;font-weight:600;margin-bottom:4px"><span></span><span>${v}</span></div><div class="bar"><div style="width:${items.length ? Math.round(v/items.length*100) : 0}%"></div></div>`;
    row.firstChild.firstChild.textContent = label; root.appendChild(row); }); };
  bars('admin-type-bars', [['J’ai besoin', items.filter(i => i.type === 'demande').length], ['Je propose', items.filter(i => i.type === 'offre').length]]);
  bars('admin-town-bars', ['Blévy','Maillebois','Dampierre-sur-Blévy'].map(t => [t, items.filter(i => i.commune === t).length]));
}

/* ---------- Assistant ---------- */
const QA = {
  fonctionnement: "Du temps pour deux mains est un espace local d'entraide qui rapproche les habitants de Blévy, Maillebois et Dampierre-sur-Blévy. Chacun peut publier une offre pour proposer son temps ou une demande pour un besoin ponctuel. Une demande de contact reste en attente jusqu’à ce que l’auteur de l’annonce la confirme. La plateforme facilite la mise en relation, mais ne garantit ni réponse ni réalisation de l’échange.",
  publier: "Cliquez sur « Déposer une annonce », choisissez « Proposer mon aide » ou « Demander de l’aide », puis remplissez la catégorie, vos coordonnées, votre commune, la durée et votre message. Choisissez un code de gestion à 5 chiffres : il vous permettra de supprimer votre annonce. Cochez les deux cases d’acceptation, puis publiez.",
  gratuit: "Oui. Les échanges sont bénévoles et gratuits. Aucun paiement ni aucune rémunération ne doivent être demandés ou proposés, et les annonces professionnelles ou commerciales ne sont pas autorisées.",
  regles: "La plateforme est réservée aux particuliers. Sont interdits : les annonces professionnelles ou commerciales, la publicité, la vente ou revente, le démarchage et la recherche de clients. Chaque utilisateur est responsable de son annonce et de ses échanges.",
  supprimer: "Ouvrez l’annonce, cliquez sur « Supprimer mon annonce » puis saisissez votre code de gestion à 5 chiffres. Une annonce ayant une demande acceptée ne peut plus être supprimée par son auteur ; elle est retirée automatiquement à la fin de son compte à rebours.",
  compte: "Après acceptation, les coordonnées restent visibles pendant 3 minutes. Ensuite, un second compte à rebours de 5 minutes commence : l’annonce reste visible mais sans coordonnées, puis elle est retirée définitivement.",
  communes: "Les communes concernées sont Blévy, Maillebois et Dampierre-sur-Blévy.",
  inconnu: "Je préfère ne pas inventer de réponse. Consultez les mentions légales ou utilisez la rubrique « Contact »."
};
const QUESTIONS = [
  ['Comment fonctionne le site ?', 'fonctionnement'], ['Comment déposer une annonce ?', 'publier'],
  ['Est-ce gratuit ?', 'gratuit'], ['Quelles sont les règles du site ?', 'regles'],
  ['Comment supprimer une annonce ?', 'supprimer'], ['Comment fonctionne le compte à rebours ?', 'compte']
];
const qBox = $('assistant-questions');
QUESTIONS.forEach(([label, key]) => {
  const b = document.createElement('button'); b.type = 'button'; b.className = 'q'; b.textContent = label;
  b.onclick = () => showAnswer(QA[key]); qBox.appendChild(b);
});
function showAnswer(t) { $('assistant-answer').textContent = t; $('assistant-answer').classList.remove('hidden'); }
// Adresse du serveur assistant (Cloudflare Worker). Laisser vide tant qu'il n'est pas déployé.
const ASSISTANT_URL = '';

function localAnswer(q) {
  const map = [[['payant','prix','payer','tarif','coût','cout','argent','euro'], 'gratuit'], [['gratuit'], 'gratuit'],
    [['règle','regle','commercial','publicité','vente','revente'], 'regles'],
    [['annul','supprim','retirer','effacer'], 'supprimer'], [['compte','rebours','temps restant','durée','duree'], 'compte'],
    [['commune','blévy','maillebois','dampierre'], 'communes'],
    [['déposer','deposer','annonce','publier','publication'], 'publier'], [['fonctionn','site'], 'fonctionnement']];
  const hit = map.find(([w]) => w.some(x => q.includes(x)));
  return QA[hit ? hit[1] : 'inconnu'];
}

async function askAssistant(question) {
  const r = await fetch(ASSISTANT_URL, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ question }) });
  if (r.status === 429) return "Vous avez atteint la limite de questions pour aujourd'hui. Merci de revenir demain.";
  if (!r.ok) throw new Error('HTTP ' + r.status);
  const d = await r.json();
  if (!d.answer) throw new Error('réponse vide');
  return d.answer;
}

$('assistant-form').addEventListener('submit', async e => {
  e.preventDefault();
  const question = $('assistant-input').value.trim();
  if (!question) return;
  $('assistant-input').value = '';
  showAnswer('Je cherche la réponse…');
  let answer = null;
  if (ASSISTANT_URL) { try { answer = await askAssistant(question); } catch (_) { answer = null; } }
  showAnswer(answer || localAnswer(question.toLocaleLowerCase('fr')));
});
$('assistant-toggle').onclick = () => { const p = $('assistant-panel'); p.hidden = !p.hidden; $('assistant-toggle').setAttribute('aria-expanded', String(!p.hidden)); };
$('assistant-close').onclick = () => { $('assistant-panel').hidden = true; };

/* ---------- Événements ---------- */
document.querySelectorAll('[data-open="publish"]').forEach(b => b.onclick = () => { message('publish-message', ''); openModal('publish-modal'); });
document.querySelectorAll('.close-modal').forEach(b => b.onclick = closeModals);
document.querySelectorAll('.modal').forEach(m => m.addEventListener('click', e => { if (e.target === m) closeModals(); }));
document.addEventListener('keydown', e => { if (e.key === 'Escape') closeModals(); });
['search', 'type-filter', 'category-filter'].forEach(id => $(id).addEventListener(id === 'search' ? 'input' : 'change', render));
$('about-button').onclick = () => openModal('about-modal');
$('about-close').onclick = closeModals;
$('legal-link').onclick = e => { e.preventDefault(); openModal('legal-modal'); };
$('legal-close').onclick = closeModals;
$('admin-open').onclick = () => { renderAdmin(); openModal('admin-modal'); };
$('admin-close').onclick = closeModals;
$('admin-period').onchange = renderAdmin;

function syncPublish() { $('publish-submit').disabled = !($('legal-consent').checked && $('engagement-check').checked); }
$('legal-consent').onchange = syncPublish;
$('engagement-check').onchange = syncPublish;

$('publish-form').addEventListener('submit', async e => {
  e.preventDefault();
  const code = $('publish-code').value.trim();
  if (!/^\d{5}$/.test(code)) { message('publish-message', 'Saisissez exactement cinq chiffres.', true); return; }
  const btn = $('publish-submit'); btn.disabled = true; message('publish-message', 'Publication en cours…');
  const r = await window.dataSdk.create({
    type: $('publish-type').value,
    categorie: CATS.has($('publish-category').value) ? $('publish-category').value : 'Autre',
    nom_prenom: $('publish-person').value.trim(), civilite: $('publish-civility').value,
    email: $('publish-email').value.trim(), telephone: $('publish-phone').value.trim(),
    titre: '', description: $('publish-description').value.trim(), commune: $('publish-town').value,
    duree: $('publish-duration').value, code_hash: await hashCode(code),
    created_at: new Date().toISOString(), status: 'pending'
  });
  btn.disabled = false;
  if (!r.isOk) { message('publish-message', 'La publication a échoué. Réessayez. Détail : ' + (r.error || 'inconnu'), true); return; }
  $('publish-form').reset(); syncPublish(); closeModals();
  message('status', 'Votre annonce a bien été publiée.');
});

$('request-pending').onclick = () => { const i = records.get(selectedId); if (i) askConfirm(i); };
$('confirm-cancel').onclick = () => { pending = null; closeModals(); };
$('confirm-yes').onclick = async () => { const i = pending; pending = null; closeModals(); if (i) await acceptItem(i); };

$('show-delete').onclick = () => { if (records.get(selectedId)?.status === 'accepted') return; $('delete-form').classList.remove('hidden'); $('delete-code').focus(); };
$('cancel-delete').onclick = () => { $('delete-form').classList.add('hidden'); $('delete-form').reset(); message('delete-message', ''); };
$('delete-form').addEventListener('submit', async e => {
  e.preventDefault();
  const item = records.get(selectedId); if (!item) return;
  if (item.status === 'accepted') { message('delete-message', 'Cette annonce ne peut plus être supprimée après acceptation.', true); return; }
  const entered = $('delete-code').value.trim();
  const res = await window.dataSdk.delete(item, await hashCode(entered));
  if (!res.isOk) { message('delete-message', 'Code incorrect, ou annonce impossible à supprimer.', true); return; }
  closeModals(); message('status', 'Votre annonce a bien été supprimée.');
});

$('footer-contact').onclick = () => { ['contact-help','contact-need'].forEach(i => $(i).checked = false); message('contact-choice-message', ''); openModal('contact-choice-modal'); };
$('contact-help').onchange = () => { if ($('contact-help').checked) $('contact-need').checked = false; };
$('contact-need').onchange = () => { if ($('contact-need').checked) $('contact-help').checked = false; };
$('contact-choice-form').addEventListener('submit', e => {
  e.preventDefault();
  if (!$('contact-help').checked && !$('contact-need').checked) { message('contact-choice-message', 'Cochez un choix pour continuer.', true); return; }
  $('contact-form').reset(); message('contact-message', ''); openModal('contact-form-modal');
});
$('contact-form').addEventListener('submit', async e => {
  e.preventDefault();
  const r = await window.dataSdk.create({ type: 'contact', contact_type: $('contact-help').checked ? 'offre' : 'demande',
    contact_nom: $('contact-name-input').value.trim(), contact_civilite: $('contact-civility-input').value,
    contact_ville: $('contact-city-input').value, contact_email: $('contact-email-input').value.trim(),
    contact_telephone: $('contact-phone-input').value.trim(), contact_description: $('contact-description-input').value.trim(),
    created_at: new Date().toISOString(), status: 'pending' });
  if (!r.isOk) { message('contact-message', 'L’envoi a échoué. Réessayez.', true); return; }
  closeModals(); message('status', 'Votre message a bien été envoyé.');
});

/* ---------- Démarrage ---------- */
window.dataSdk.init({ onDataChanged(data) {
  const fresh = data.filter(i => i && (i.type === 'offre' || i.type === 'demande') && CATS.has(i.categorie));
  records.clear();
  fresh.forEach(i => { records.set(i.__backendId, i); if (i.status === 'accepted' && i.accepted_at && i.removal_at && !timers.has(i.__backendId)) startTimer(i); });
  render();
} });
