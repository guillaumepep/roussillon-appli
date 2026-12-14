/* Roussillon Fleurs – appli de production (V1)
 * Fonctionne hors ligne : les saisies sont gardées sur l'appareil (IndexedDB)
 * puis envoyées au Google Sheet (Apps Script) dès que le réseau revient. */
(function () {
  'use strict';

  var APP_VERSION = '1.0.1';
  var CFG = window.APP_CONFIG || {};
  var MONTHS = ['janvier', 'février', 'mars', 'avril', 'mai', 'juin', 'juillet', 'août', 'septembre', 'octobre',
    'novembre', 'décembre'];
  var MODE_LABEL = { semis: 'Semer', bouture: 'Bouturer', 'bouture racine': 'Bouturer (racines)',
    'bouture aoûtée': 'Bouturer (aoûtée)', division: 'Diviser', achat: 'Commander / recevoir' };
  var MODES = ['semis', 'bouture', 'bouture racine', 'bouture aoûtée', 'division', 'achat'];
  var CAUSES = ['Gel', 'Maladie', 'Sec / étouffé', 'Ravageurs', 'Ratée (levée / reprise)', 'Invendu / déclassé', 'Autre'];
  var SRC_LABEL = { PC: 'plantes en culture', PM: 'pied-mère', V: 'jardin' };

  /* ------------------------------------------------------------ état */
  var S = {
    cfg: null,        // {api, key}
    user: null,       // {nom, pin, role}
    snap: null,       // dernier état reçu du serveur
    queue: [],        // opérations en attente d'envoi
    rejected: [],     // opérations refusées par le serveur
    lastSync: null,
    syncing: false,
    syncError: null,
    online: navigator.onLine,
    view: 'home',
    sub: {},
    idx: null
  };

  /* ------------------------------------------------------------ stockage local (IndexedDB) */
  var idb = (function () {
    var dbp = null;
    function open() {
      if (dbp) return dbp;
      dbp = new Promise(function (res, rej) {
        var r = indexedDB.open('vivaces', 1);
        r.onupgradeneeded = function () { r.result.createObjectStore('kv'); };
        r.onsuccess = function () { res(r.result); };
        r.onerror = function () { rej(r.error); };
      });
      return dbp;
    }
    function tx(mode, fn) {
      return open().then(function (db) {
        return new Promise(function (res, rej) {
          var t = db.transaction('kv', mode);
          var out = fn(t.objectStore('kv'));
          t.oncomplete = function () { res(out && out.result); };
          t.onerror = function () { rej(t.error); };
          t.onabort = function () { rej(t.error); };
        });
      });
    }
    return {
      get: function (k) { return tx('readonly', function (s) { return s.get(k); }); },
      set: function (k, v) { return tx('readwrite', function (s) { s.put(v, k); }); },
      del: function (k) { return tx('readwrite', function (s) { s.delete(k); }); }
    };
  })();

  function persist() {
    return Promise.all([idb.set('queue', S.queue), idb.set('rejected', S.rejected)]);
  }

  /* ------------------------------------------------------------ utilitaires */
  function $(sel, root) { return (root || document).querySelector(sel); }
  function $$(sel, root) { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); }
  function esc(s) {
    return String(s === undefined || s === null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function int(v) { var n = parseInt(v, 10); return isNaN(n) ? 0 : n; }
  function num(v) { var n = parseFloat(String(v).replace(',', '.')); return isNaN(n) ? 0 : n; }
  function fmtN(n) { return Math.round(n).toLocaleString('fr-CH'); }
  function money(n) { return 'CHF ' + (Math.round(n * 100) / 100).toLocaleString('fr-CH', { minimumFractionDigits: 2, maximumFractionDigits: 2 }); }
  function pad(n) { return (n < 10 ? '0' : '') + n; }
  function today() { var d = new Date(); return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()); }
  function fmtDate(s) {
    if (!s) return '';
    var m = String(s).match(/^(\d{4})-(\d{2})-(\d{2})/);
    return m ? m[3] + '.' + m[2] + '.' + m[1] : String(s);
  }
  function uuid() {
    if (window.crypto && crypto.randomUUID) return crypto.randomUUID();
    return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, function (c) {
      var r = Math.random() * 16 | 0; return (c === 'x' ? r : (r & 3 | 8)).toString(16);
    });
  }
  function shortId(prefix) {
    var d = new Date();
    var r = Math.random().toString(36).slice(2, 6).toUpperCase();
    return prefix + String(d.getFullYear()).slice(2) + pad(d.getMonth() + 1) + pad(d.getDate()) + '-' + r;
  }
  function norm(s) { return String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/['’]/g, ''); }
  function isAdmin() { return S.user && S.user.role === 'admin'; }

  function plantName(p, fmt) {
    if (!p) return '<span class="pname">?</span>';
    var esp = String(p.espece || '');
    var cvIdx = esp.indexOf("'");
    var html = '<span class="pname"><i>' + esc(p.genre) + '</i> ';
    if (cvIdx >= 0) {
      html += (cvIdx > 0 ? '<i>' + esc(esp.slice(0, cvIdx).trim()) + '</i> ' : '') + '<span class="cv">' + esc(esp.slice(cvIdx)) + '</span>';
    } else html += '<i>' + esc(esp) + '</i>';
    html += '</span>';
    if (fmt) html += ' <span class="badge ' + (fmt.charAt(0) === 'C' ? 'ochre' : '') + '">' + esc(fmt) + '</span>';
    return html;
  }
  function plainName(p) { return p ? (p.genre + ' ' + p.espece).trim() : '?'; }

  var ICON = {
    home: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 11.5 12 4l9 7.5"/><path d="M5 10v10h14V10"/><path d="M10 20v-5h4v5"/></svg>',
    stock: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M6 10h12l-1.5 10h-9z"/><path d="M12 10V6"/><path d="M12 7c-2-3-5-3-6-2 1 2 4 3 6 2zM12 7c2-3 5-3 6-2-1 2-4 3-6 2z"/></svg>',
    field: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="4" y="4" width="16" height="16" rx="2"/><path d="M4 12h16M12 4v16"/><path d="m7 8 1 1 2-2"/></svg>',
    cal: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3.5" y="5" width="17" height="15" rx="2"/><path d="M3.5 10h17M8 3v4M16 3v4"/><path d="M12 13c-1 1.5-1 3 0 4 1-1 1-2.5 0-4z"/></svg>',
    plan: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 5h10M9 12h10M9 19h10"/><path d="m4 5 1 1 2-2M4 12l1 1 2-2M4 19l1 1 2-2"/></svg>',
    sale: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 4h2l2.5 11h11L21 7H6.2"/><circle cx="9" cy="19" r="1.5"/><circle cx="17" cy="19" r="1.5"/></svg>',
    plus: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><path d="M12 5v14M5 12h14"/></svg>',
    check: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><path d="m5 12 5 5 9-10"/></svg>',
    loss: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 20V10"/><path d="M12 12c-3-1-5-4-4-7 3 0 5 3 4 7zM12 14c3-1 5-3 5-6-3 0-5 2-5 6z"/><path d="M4 4l16 16"/></svg>',
    count: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="5" y="3" width="14" height="18" rx="2"/><path d="M9 8h6M9 12h6M9 16h3"/></svg>',
    pot: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M5 11h14l-2 9H7z"/><path d="M4 8h16v3H4z"/><path d="M12 8V4"/></svg>',
    move: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 21s-6-5.5-6-10a6 6 0 0 1 12 0c0 4.5-6 10-6 10z"/><circle cx="12" cy="11" r="2"/></svg>',
    seed: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 21v-8"/><path d="M12 13c0-4-3-6-7-6 0 4 3 6 7 6zM12 11c0-3 2-6 6-6 0 3-2 6-6 6z"/></svg>',
    warn: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M12 3 2 20h20z"/><path d="M12 10v4M12 17v.5"/></svg>',
    info: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="12" cy="12" r="9"/><path d="M12 11v6M12 7.5v.5"/></svg>',
    left: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="m15 5-7 7 7 7"/></svg>',
    right: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="m9 5 7 7-7 7"/></svg>',
    leaf: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"><path d="M5 19c0-9 5-14 14-14 0 9-5 14-14 14z"/><path d="M5 19 13 11"/></svg>'
  };
  var LOGO_SRC = CFG.logo || 'logo.png';
  var LOGO = '<img class="brand-logo" src="' + LOGO_SRC + '" alt="Roussillon Fleurs – Horticulteur Fleuriste">';

  /* ------------------------------------------------------------ index des données */
  function buildIndex() {
    var s = S.snap;
    var I = { plantes: {}, articles: {}, artByPlante: {}, lots: {}, lotsByArt: {}, formats: {}, zones: {},
      reserved: {}, stock: {}, sales: {}, salesPrevYear: {}, planByArt: {} };
    if (!s) { S.idx = I; return; }
    s.plantes.forEach(function (p) { I.plantes[p.plante_id] = p; p._s = norm(p.genre + ' ' + p.espece); });
    s.formats.forEach(function (f) { I.formats[f.format] = f; });
    s.zones.forEach(function (z) { I.zones[z.zone] = z; });
    s.articles.forEach(function (a) {
      I.articles[a.article_id] = a;
      (I.artByPlante[a.plante_id] = I.artByPlante[a.plante_id] || []).push(a);
      I.stock[a.article_id] = { culture: 0, vendable: 0, lots: 0 };
    });
    s.lots.forEach(function (l) {
      I.lots[l.lot_id] = l;
      if (l.statut === 'clos') return;
      (I.lotsByArt[l.article_id] = I.lotsByArt[l.article_id] || []).push(l);
      var st = I.stock[l.article_id] = I.stock[l.article_id] || { culture: 0, vendable: 0, lots: 0 };
      if (l.statut === 'vendable') st.vendable += int(l.quantite); else st.culture += int(l.quantite);
      st.lots++;
    });
    s.precommandes.forEach(function (p) {
      if (p.statut === 'ouverte') I.reserved[p.article_id] = (I.reserved[p.article_id] || 0) + int(p.quantite);
    });
    var y = String(new Date().getFullYear());
    var py = String(new Date().getFullYear() - 1);
    s.sorties.forEach(function (o) {
      var yr = String(o.date).slice(0, 4);
      if (yr === y) I.sales[o.article_id] = (I.sales[o.article_id] || 0) + int(o.quantite);
      if (yr === py) I.salesPrevYear[o.article_id] = (I.salesPrevYear[o.article_id] || 0) + int(o.quantite);
    });
    var year = String(planYear());
    s.plan.forEach(function (p) { if (String(p.annee) === year) I.planByArt[p.article_id] = p; });
    S.idx = I;
  }

  function planYear() {
    if (S.sub.planYear) return S.sub.planYear;
    var p = S.snap && S.snap.params && int(S.snap.params.annee_plan);
    return p || new Date().getFullYear();
  }

  function artInfo(aid) {
    var I = S.idx;
    var a = I.articles[aid];
    var st = I.stock[aid] || { culture: 0, vendable: 0, lots: 0 };
    var res = I.reserved[aid] || 0;
    var dispo = st.vendable - res;
    var seuil = a && a.seuil_alerte !== '' && a.seuil_alerte !== undefined ? int(a.seuil_alerte) : null;
    return { a: a, p: a && I.plantes[a.plante_id], culture: st.culture, vendable: st.vendable, reserved: res,
      dispo: dispo, seuil: seuil, alert: seuil !== null && dispo < seuil, lots: (I.lotsByArt[aid] || []) };
  }

  function density(a) {
    if (a && num(a.densite_m2)) return num(a.densite_m2);
    var f = a && S.idx.formats[a.format];
    if (f && num(f.distance_sur) && num(f.distance_entre)) return 1 / (num(f.distance_sur) * num(f.distance_entre));
    return 100;
  }

  function unitPrice(a, cat, snap) {
    var k = 'prix_' + cat;
    if (a && a[k] !== '' && a[k] !== undefined && a[k] !== null) return num(a[k]);
    var f = a && (snap ? snap.formats.filter(function (x) { return x.format === a.format; })[0] : S.idx.formats[a.format]);
    return f && f[k] !== '' && f[k] !== undefined ? num(f[k]) : 0;
  }

  /* ------------------------------------------------------------ opérations (appliquées localement puis envoyées) */
  var LOCAL = {
    lot_create: function (s, op) {
      var l = op.lot;
      if (s.lots.some(function (x) { return x.lot_id === l.lot_id; })) return;
      ensureArticleLocal(s, l.article_id);
      s.lots.push({ lot_id: l.lot_id, article_id: l.article_id, plan_id: l.plan_id || '', origine: l.origine || '',
        date_debut: l.date_debut || op.date, quantite_initiale: int(l.quantite), quantite: int(l.quantite),
        statut: l.statut || 'en culture', zone: l.zone || '', emplacement: l.emplacement || '', note: l.note || '', _pending: true });
      mvtLocal(s, op, l.lot_id, 'création', int(l.quantite), l.origine);
    },
    lot_move: function (s, op) {
      var lot = s.lots.filter(function (x) { return x.lot_id === op.lot_id; })[0];
      if (!lot) return;
      var q = int(op.quantite), before = int(lot.quantite);
      if (op.move === 'perte') { q = Math.min(q, before); lot.quantite = before - q; mvtLocal(s, op, lot.lot_id, 'perte', -q, op.cause); }
      else if (op.move === 'inventaire') { lot.quantite = q; mvtLocal(s, op, lot.lot_id, 'inventaire', q - before, op.note); }
      else if (op.move === 'rempotage') {
        q = Math.min(q, before);
        var src = s.articles.filter(function (a) { return a.article_id === lot.article_id; })[0];
        var aid = (src ? src.plante_id : lot.article_id.split('-')[0]) + '-' + op.format;
        ensureArticleLocal(s, aid, src);
        lot.quantite = before - q;
        mvtLocal(s, op, lot.lot_id, 'rempotage', -q, '→ ' + op.format);
        s.lots.push({ lot_id: op.new_lot_id, article_id: aid, plan_id: lot.plan_id, origine: 'rempotage ' + lot.lot_id,
          date_debut: op.date, quantite_initiale: q, quantite: q, statut: 'en culture', zone: op.zone || lot.zone,
          emplacement: op.emplacement || '', note: op.note || '', _pending: true });
      } else if (op.move === 'deplacement') {
        lot.zone = op.zone || lot.zone;
        if (op.emplacement !== undefined) lot.emplacement = op.emplacement;
        mvtLocal(s, op, lot.lot_id, 'déplacement', 0, '→ ' + lot.zone);
      } else if (op.move === 'statut') { lot.statut = op.statut; mvtLocal(s, op, lot.lot_id, 'statut', 0, op.statut); }
      if (int(lot.quantite) === 0 && op.move !== 'inventaire') lot.statut = 'clos';
      lot._pending = true;
    },
    sortie: function (s, op) {
      var o = op.sortie;
      var left = int(o.quantite);
      var lots = s.lots.filter(function (l) { return l.article_id === o.article_id && l.statut !== 'clos' && int(l.quantite) > 0; });
      var rank = function (l) { return (o.lot_id && l.lot_id === o.lot_id ? '0' : '1') + (l.statut === 'vendable' ? '0' : '1') + String(l.date_debut) + l.lot_id; };
      lots.sort(function (a, b) { return rank(a) < rank(b) ? -1 : 1; });
      lots.forEach(function (l) {
        if (left <= 0) return;
        var t = Math.min(left, int(l.quantite));
        l.quantite = int(l.quantite) - t; left -= t;
        if (l.quantite === 0) l.statut = 'clos';
        l._pending = true;
      });
      var a = s.articles.filter(function (x) { return x.article_id === o.article_id; })[0];
      var price = o.prix_unitaire !== '' && o.prix_unitaire !== undefined && o.prix_unitaire !== null ? num(o.prix_unitaire) : unitPrice(a, o.categorie_prix, s);
      if (o.type && o.type !== 'vente' && !(o.prix_unitaire)) price = 0;
      s.sorties.push({ sortie_id: o.sortie_id, date: o.date, article_id: o.article_id, quantite: int(o.quantite), type: o.type,
        categorie_prix: o.categorie_prix, prix_unitaire: price, total: Math.round(price * int(o.quantite) * 100) / 100,
        client: o.client, note: o.note, utilisateur: S.user.nom, _pending: true });
      if (o.precommande_id) {
        s.precommandes.forEach(function (p) { if (p.precommande_id === o.precommande_id) p.statut = 'livrée'; });
      }
    },
    precommande_set: function (s, op) {
      var p = op.precommande;
      var cur = s.precommandes.filter(function (x) { return x.precommande_id === p.precommande_id; })[0];
      if (cur) Object.keys(p).forEach(function (k) { cur[k] = p[k]; });
      else s.precommandes.push(Object.assign({ statut: 'ouverte' }, p));
    },
    plan_set: function (s, op) {
      var p = op.plan;
      ensureArticleLocal(s, p.article_id);
      var cur = s.plan.filter(function (x) { return String(x.annee) === String(p.annee) && x.article_id === p.article_id; })[0];
      if (cur) Object.keys(p).forEach(function (k) { if (k !== 'plan_id') cur[k] = p[k]; });
      else s.plan.push(Object.assign({ plan_id: 'PL-' + p.annee + '-' + p.article_id }, p));
    },
    article_set: function (s, op) {
      var a = op.article;
      ensureArticleLocal(s, a.article_id);
      var cur = s.articles.filter(function (x) { return x.article_id === a.article_id; })[0];
      Object.keys(a).forEach(function (k) { cur[k] = a[k]; });
    },
    plante_set: function (s, op) {
      var p = op.plante;
      var cur = s.plantes.filter(function (x) { return x.plante_id === p.plante_id; })[0];
      if (cur) Object.keys(p).forEach(function (k) { cur[k] = p[k]; });
      else s.plantes.push(Object.assign({ actif: 'oui', nom: (p.genre + ' ' + p.espece).trim() }, p));
    }
  };

  function ensureArticleLocal(s, aid, model) {
    if (s.articles.some(function (a) { return a.article_id === aid; })) return;
    var parts = aid.split('-');
    s.articles.push({ article_id: aid, plante_id: parts[0], format: parts.slice(1).join('-'), zone: model ? model.zone : '',
      emplacement: '', seuil_alerte: '', densite_m2: '', remarque: '' });
  }
  function mvtLocal(s, op, lotId, type, q, detail) {
    s.mouvements.push({ mvt_id: op.op_id + ':' + lotId, op_id: op.op_id, date: op.date, lot_id: lotId, type: type,
      quantite: q, detail: detail || '', utilisateur: S.user.nom, _pending: true });
  }

  /** Vue locale = dernier état serveur + opérations encore en attente. */
  var BASE = null;
  function rebuild() {
    S.snap = BASE ? JSON.parse(JSON.stringify(BASE)) : null;
    if (S.snap) S.queue.forEach(function (op) { try { LOCAL[op.type](S.snap, op); } catch (e) { console.warn(e); } });
    buildIndex();
  }

  function submit(type, data, msg) {
    var op = Object.assign({ op_id: uuid(), type: type, date: today(), t: Date.now(), by: S.user.nom }, data);
    S.queue.push(op);
    return persist().then(function () {
      try { LOCAL[type](S.snap, op); } catch (e) { console.warn(e); }
      buildIndex();
      if (msg) toast(msg + (S.online ? '' : ' (gardé sur l\'appareil)'), 'ok');
      renderTop();
      render();
      scheduleSync(400);
      return op;
    });
  }

  /* ------------------------------------------------------------ réseau */
  function callApi(payload) {
    payload.key = S.cfg.key;
    payload.user = S.user ? S.user.nom : payload.user;
    payload.pin = S.user ? S.user.pin : payload.pin;
    if (S.cfg.api === 'gas' && window.google && google.script && google.script.run) {
      return new Promise(function (res, rej) {
        google.script.run.withSuccessHandler(function (r) { res(JSON.parse(r)); })
          .withFailureHandler(function (e) { rej(new Error(e && e.message || 'Erreur réseau')); })
          .api(JSON.stringify(payload));
      });
    }
    var ctrl = window.AbortController ? new AbortController() : null;
    var timer = setTimeout(function () { if (ctrl) ctrl.abort(); }, 45000);
    return fetch(S.cfg.api, {
      method: 'POST', redirect: 'follow', body: JSON.stringify(payload),
      headers: { 'Content-Type': 'text/plain;charset=utf-8' }, signal: ctrl ? ctrl.signal : undefined
    }).then(function (r) {
      clearTimeout(timer);
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return r.json();
    }, function (e) { clearTimeout(timer); throw e; });
  }

  var syncTimer = null;
  function scheduleSync(ms) {
    clearTimeout(syncTimer);
    syncTimer = setTimeout(sync, ms || 0);
  }

  function sync() {
    if (S.syncing || !S.user) return Promise.resolve();
    S.syncing = true;
    renderTop();
    var sent = S.queue.slice(0, 200);
    var req = sent.length ? { action: 'sync', ops: sent.map(function (o) { var c = Object.assign({}, o); delete c.t; return c; }) } : { action: 'bootstrap' };
    return callApi(req).then(function (r) {
      S.online = true;
      if (!r.ok) {
        S.syncError = r.error || 'Erreur';
        if (r.code === 'AUTH' || r.code === 'KEY') { toast(r.error, 'err'); }
        return;
      }
      var ids = {};
      (r.results || []).forEach(function (x) {
        ids[x.op_id] = true;
        if (!x.ok) {
          var op = sent.filter(function (o) { return o.op_id === x.op_id; })[0];
          S.rejected.push({ op: op, error: x.error, at: new Date().toISOString() });
        }
      });
      S.queue = S.queue.filter(function (o) { return !ids[o.op_id]; });
      BASE = stripSnap(r);
      S.user.role = r.user.role;
      S.lastSync = new Date().toISOString();
      S.syncError = null;
      return Promise.all([idb.set('snap', BASE), idb.set('lastSync', S.lastSync), idb.set('user', S.user), persist()]).then(function () {
        rebuild();
        render();
        var bad = (r.results || []).filter(function (x) { return !x.ok; });
        if (bad.length) toast(bad.length + ' saisie(s) refusée(s) : voir Accueil', 'err');
        if (S.queue.length) scheduleSync(300);
      });
    }).catch(function (e) {
      S.online = false;
      S.syncError = null;
      console.warn('sync', e);
    }).then(function () {
      S.syncing = false;
      renderTop();
    });
  }

  function stripSnap(r) {
    return { params: r.params || {}, users: r.users || [], zones: r.zones || [], formats: r.formats || [], plantes: r.plantes || [],
      articles: r.articles || [], lots: r.lots || [], plan: r.plan || [], precommandes: r.precommandes || [],
      sorties: r.sorties || [], mouvements: r.mouvements || [], serverTime: r.serverTime };
  }

  /* ------------------------------------------------------------ UI de base */
  function toast(msg, kind) {
    var t = $('#toast');
    t.textContent = msg;
    t.className = 'toast show ' + (kind || '');
    clearTimeout(t._h);
    t._h = setTimeout(function () { t.className = 'toast'; }, 2600);
  }

  function renderTop() {
    var pill = $('#sync');
    if (!pill) return;
    var n = S.queue.length;
    var cls = 'sync-pill', txt;
    if (S.syncing) { cls += ' busy'; txt = 'Synchro…'; }
    else if (!S.online) { cls += ' off'; txt = n ? n + ' en attente' : 'Hors ligne'; }
    else if (n) { cls += ' off'; txt = n + ' en attente'; }
    else if (S.syncError) { cls += ' err'; txt = 'Erreur'; }
    else {
      var d = S.lastSync ? new Date(S.lastSync) : null;
      txt = d ? 'À jour ' + pad(d.getHours()) + ':' + pad(d.getMinutes()) : 'À jour';
    }
    pill.className = cls;
    pill.innerHTML = '<span class="dot"></span>' + esc(txt);
    $('#who').textContent = S.user ? S.user.nom : '';
  }

  var sheetStack = [];
  function openSheet(title, html, onMount, foot) {
    closeSheet(true);
    var bg = document.createElement('div');
    bg.className = 'sheet-bg';
    var sh = document.createElement('div');
    sh.className = 'sheet';
    sh.innerHTML = '<div class="grab"></div><div class="sheet-head"><h2>' + title + '</h2><button class="x" data-close>×</button></div>' +
      '<div class="sheet-body">' + html + '</div>' + (foot ? '<div class="sheet-foot">' + foot + '</div>' : '');
    document.body.appendChild(bg);
    document.body.appendChild(sh);
    requestAnimationFrame(function () { bg.classList.add('show'); sh.classList.add('show'); });
    bg.addEventListener('click', function () { closeSheet(); });
    sh.addEventListener('click', function (e) { if (e.target.closest('[data-close]')) closeSheet(); });
    sheetStack.push({ bg: bg, sh: sh });
    if (onMount) onMount(sh);
    return sh;
  }
  function closeSheet(instant) {
    var s = sheetStack.pop();
    if (!s) return;
    s.bg.classList.remove('show');
    s.sh.classList.remove('show');
    setTimeout(function () { s.bg.remove(); s.sh.remove(); }, instant ? 0 : 220);
  }

  function stepper(name, val, min) {
    return '<div class="stepper" data-stepper><button type="button" data-step="-1">−</button>' +
      '<input class="input" name="' + name + '" type="number" inputmode="numeric" pattern="[0-9]*" min="' + (min || 0) + '" value="' + esc(val) + '">' +
      '<button type="button" data-step="1">+</button></div>';
  }
  function bindSteppers(root) {
    $$('[data-stepper]', root).forEach(function (st) {
      var inp = $('input', st);
      $$('[data-step]', st).forEach(function (b) {
        b.addEventListener('click', function () {
          var d = int(b.getAttribute('data-step'));
          var step = int(inp.value) >= 100 ? 10 : 1;
          inp.value = Math.max(int(inp.min), int(inp.value) + d * step);
          inp.dispatchEvent(new Event('input'));
        });
      });
    });
    $$('[data-chip-for]', root).forEach(function (c) {
      c.addEventListener('click', function () {
        var inp = $('[name="' + c.getAttribute('data-chip-for') + '"]', root);
        inp.value = c.getAttribute('data-v');
        $$('[data-chip-for="' + c.getAttribute('data-chip-for') + '"]', root).forEach(function (x) { x.classList.toggle('on', x === c); });
        inp.dispatchEvent(new Event('input'));
      });
    });
  }
  function chips(name, opts, cur) {
    return '<input type="hidden" name="' + name + '" value="' + esc(cur || '') + '"><div class="chips">' + opts.map(function (o) {
      var v = typeof o === 'string' ? o : o[0], l = typeof o === 'string' ? o : o[1];
      return '<button type="button" class="chip' + (v === cur ? ' on' : '') + '" data-chip-for="' + name + '" data-v="' + esc(v) + '">' + esc(l) + '</button>';
    }).join('') + '</div>';
  }
  function zoneSelect(name, cur) {
    return '<select class="input" name="' + name + '"><option value="">—</option>' + S.snap.zones.map(function (z) {
      return '<option' + (z.zone === cur ? ' selected' : '') + '>' + esc(z.zone) + '</option>';
    }).join('') + '</select>';
  }
  function formatOpts(cur) {
    return S.snap.formats.map(function (f) { return f.format; }).filter(function (f, i, a) { return a.indexOf(f) === i; })
      .map(function (f) { return [f, f]; });
  }
  function val(root, name) { var el = $('[name="' + name + '"]', root); return el ? el.value.trim() : ''; }
  function empty(msg) { return '<div class="list-empty">' + ICON.leaf + esc(msg) + '</div>'; }

  /* ------------------------------------------------------------ recherche de plante / article */
  function searchArticles(q, limit, filterFn) {
    var I = S.idx;
    var terms = norm(q).split(/\s+/).filter(Boolean);
    var out = [];
    S.snap.articles.forEach(function (a) {
      var p = I.plantes[a.plante_id];
      if (!p || String(p.actif).toLowerCase() === 'non') return;
      var hay = p._s + ' ' + norm(a.format) + ' ' + norm(a.zone);
      for (var i = 0; i < terms.length; i++) if (hay.indexOf(terms[i]) < 0) return;
      if (filterFn && !filterFn(a)) return;
      out.push(a);
    });
    out.sort(function (x, y) {
      var px = I.plantes[x.plante_id], py = I.plantes[y.plante_id];
      var nx = (px.genre + ' ' + px.espece).toLowerCase(), ny = (py.genre + ' ' + py.espece).toLowerCase();
      return nx < ny ? -1 : nx > ny ? 1 : (x.format < y.format ? -1 : 1);
    });
    return limit ? out.slice(0, limit) : out;
  }

  /** Bloc de choix d'article (recherche + liste). cb(article) */
  function articlePicker(root, cb, opts) {
    opts = opts || {};
    var box = $('[data-picker]', root);
    box.innerHTML = '<input class="input" data-pq placeholder="Chercher une plante (ex. geranium roz)" autocomplete="off">' +
      '<div class="ac-list" data-pl></div>';
    var inp = $('[data-pq]', box), list = $('[data-pl]', box);
    function draw() {
      var q = inp.value;
      if (q.trim().length < 2) { list.innerHTML = '<div class="muted small" style="padding:8px 4px">Tapez au moins 2 lettres.</div>'; return; }
      var res = searchArticles(q, 25, opts.filter);
      list.innerHTML = res.length ? res.map(function (a) {
        var inf = artInfo(a.article_id);
        return '<div class="opt" data-aid="' + esc(a.article_id) + '"><div class="row"><div class="grow">' + plantName(inf.p, a.format) +
          '<div class="small muted">' + esc(a.zone || '') + '</div></div><div class="small" style="text-align:right"><b>' + fmtN(inf.vendable) +
          '</b> vend.<br><span class="muted">' + fmtN(inf.culture) + ' cult.</span></div></div></div>';
      }).join('') : '<div class="muted small" style="padding:8px 4px">Aucune plante trouvée.</div>';
    }
    inp.addEventListener('input', draw);
    list.addEventListener('click', function (e) {
      var o = e.target.closest('[data-aid]');
      if (!o) return;
      cb(S.idx.articles[o.getAttribute('data-aid')]);
    });
    draw();
    setTimeout(function () { inp.focus(); }, 250);
  }

  /* ------------------------------------------------------------ vues */
  var VIEWS = {};

  function render() {
    if (!S.user || !S.snap) return;
    $$('.nav button').forEach(function (b) { b.classList.toggle('on', b.getAttribute('data-view') === S.view); });
    var planBtn = $('.nav [data-view="plan"]');
    if (planBtn) planBtn.classList.toggle('hide', !isAdmin());
    var main = $('#main');
    var keepScroll = main.getAttribute('data-v') === S.view;
    var y = window.scrollY;
    main.setAttribute('data-v', S.view);
    VIEWS[S.view](main);
    if (keepScroll) window.scrollTo(0, y);
  }

  function go(view, sub) {
    S.view = view;
    if (sub) Object.assign(S.sub, sub);
    window.scrollTo(0, 0);
    render();
  }

  /* ---------- Accueil */
  VIEWS.home = function (main) {
    var I = S.idx;
    var alerts = S.snap.articles.filter(function (a) { return artInfo(a.article_id).alert; });
    var m = new Date().getMonth() + 1;
    var tasks = calendarTasks(m).filter(function (t) { return t.reste > 0; });
    var open = S.snap.precommandes.filter(function (p) { return p.statut === 'ouverte'; });
    var tot = { culture: 0, vendable: 0 };
    Object.keys(I.stock).forEach(function (k) { tot.culture += I.stock[k].culture; tot.vendable += I.stock[k].vendable; });
    var h = '';
    if (S.rejected.length) {
      h += '<div class="banner err">' + ICON.warn + '<div class="grow"><b>' + S.rejected.length + ' saisie(s) refusée(s) par la base.</b><br>' +
        S.rejected.slice(-3).map(function (r) { return esc((r.op && r.op.type) + ' : ' + r.error); }).join('<br>') +
        '<br><button class="btn sm danger" data-act="clear-rejected" style="margin-top:8px">J\'ai vu, effacer</button></div></div>';
    }
    if (!S.online) h += '<div class="banner warn">' + ICON.info + '<div>Pas de réseau. Continuez à saisir : tout est gardé sur l\'appareil et sera envoyé automatiquement.</div></div>';
    h += '<div class="quick">' +
      '<button class="btn" data-act="new-lot">' + ICON.seed + 'Nouveau lot</button>' +
      '<button class="btn ochre" data-act="new-sale">' + ICON.sale + 'Sortie / vente</button>' +
      '<button class="btn sec" data-act="go" data-v="field">' + ICON.count + 'Inventaire terrain</button>' +
      '<button class="btn sec" data-act="quick-loss">' + ICON.loss + 'Noter une perte</button></div>';
    h += '<div class="kpis" style="margin-top:14px">' +
      '<div class="kpi"><b>' + fmtN(tot.vendable) + '</b><span>plantes vendables</span></div>' +
      '<div class="kpi"><b>' + fmtN(tot.culture) + '</b><span>en culture</span></div>' +
      (isAdmin() ? '<div class="kpi"><b>' + money(stockValue()) + '</b><span>valeur du stock vendable</span></div>' : '') +
      '</div>';
    h += '<div class="section-title"><h2>Ce mois-ci</h2><button class="btn sm ghost" data-act="go" data-v="cal">Calendrier</button></div>';
    h += tasks.length ? tasks.slice(0, 5).map(taskCard).join('') + (tasks.length > 5 ? '<button class="btn block ghost" data-act="go" data-v="cal">Voir les ' + tasks.length + ' travaux du mois</button>' : '')
      : '<div class="card muted">Aucun travail de multiplication prévu ce mois-ci' + (S.snap.plan.length ? '.' : ' : le plan de production ' + planYear() + ' est encore vide.') + '</div>';
    h += '<div class="section-title"><h2>Alertes stock</h2><span class="badge ' + (alerts.length ? 'red' : 'grey') + '">' + alerts.length + '</span></div>';
    h += alerts.length ? alerts.slice(0, 8).map(artCard).join('') : '<div class="card muted small">Aucune plante sous son seuil d\'alerte. Les seuils se règlent dans la fiche de chaque plante.</div>';
    if (open.length) {
      h += '<div class="section-title"><h2>Précommandes ouvertes</h2><button class="btn sm ghost" data-act="go" data-v="sales" data-sub="pre">Tout voir</button></div>';
      h += open.slice(0, 4).map(precoCard).join('');
    }
    h += '<p class="center small muted" style="margin-top:26px">Version ' + APP_VERSION + ' · <a href="#" data-act="logout">Changer d\'utilisateur</a></p>';
    main.innerHTML = h;
  };

  function stockValue() {
    var v = 0;
    S.snap.articles.forEach(function (a) { var st = S.idx.stock[a.article_id]; if (st && st.vendable) v += st.vendable * unitPrice(a, 'particulier'); });
    return v;
  }

  function artCard(a) {
    var inf = artInfo(a.article_id);
    return '<div class="card tap" data-act="article" data-aid="' + esc(a.article_id) + '"><div class="art-line">' +
      '<div class="fmt ' + (String(a.format).charAt(0) === 'C' ? 'c' : '') + '">' + esc(a.format) + '</div>' +
      '<div class="grow">' + plantName(inf.p) + '<div class="small muted">' + esc(a.zone || 'sans zone') +
      (inf.reserved ? ' · <span class="badge blue">' + inf.reserved + ' réservées</span>' : '') +
      (inf.alert ? ' · <span class="badge red">sous le seuil (' + inf.seuil + ')</span>' : '') + '</div></div>' +
      '<div class="qty"><b>' + fmtN(inf.vendable) + '</b><small>vendables</small>' + (inf.culture ? '<br><small>+' + fmtN(inf.culture) + ' cult.</small>' : '') + '</div></div></div>';
  }

  /* ---------- Stock */
  VIEWS.stock = function (main) {
    var sub = S.sub.stockTab || 'list';
    var h = '<div class="seg"><button data-act="stab" data-t="list" class="' + (sub === 'list' ? 'on' : '') + '">Plantes</button>' +
      '<button data-act="stab" data-t="zones" class="' + (sub === 'zones' ? 'on' : '') + '">Zones</button></div>';
    if (sub === 'zones') { main.innerHTML = h + zonesHtml(); return; }
    var f = S.sub.stockFilter || 'stock';
    var z = S.sub.stockZone || '';
    h += '<div class="search"><input class="input" id="sq" placeholder="Chercher une plante…" value="' + esc(S.sub.stockQ || '') + '" autocomplete="off">' +
      '<div class="filters" style="margin-top:8px">' +
      [['stock', 'En stock'], ['alert', 'Alertes'], ['vendable', 'Vendables'], ['culture', 'En culture'], ['all', 'Toutes']].map(function (x) {
        return '<button class="chip' + (f === x[0] ? ' on' : '') + '" data-act="sfilter" data-f="' + x[0] + '">' + x[1] + '</button>';
      }).join('') +
      '<select class="chip" id="szone"><option value="">Toutes zones</option>' + S.snap.zones.map(function (zz) {
        return '<option' + (zz.zone === z ? ' selected' : '') + '>' + esc(zz.zone) + '</option>';
      }).join('') + '</select></div></div><div id="slist"></div>';
    main.innerHTML = h;
    var draw = function () {
      S.sub.stockQ = $('#sq').value;
      var res = searchArticles(S.sub.stockQ, 0, function (a) {
        if (z && a.zone !== z && !(S.idx.lotsByArt[a.article_id] || []).some(function (l) { return l.zone === z; })) return false;
        var st = S.idx.stock[a.article_id] || { culture: 0, vendable: 0 };
        if (f === 'stock') return st.culture + st.vendable > 0;
        if (f === 'alert') return artInfo(a.article_id).alert;
        if (f === 'vendable') return st.vendable > 0;
        if (f === 'culture') return st.culture > 0;
        return true;
      });
      var lim = S.sub.stockLimit || 60;
      $('#slist').innerHTML = '<div class="small muted" style="margin:0 4px 8px">' + res.length + ' plante(s)/format(s)</div>' +
        (res.length ? res.slice(0, lim).map(artCard).join('') : empty('Rien ne correspond à cette recherche.')) +
        (res.length > lim ? '<button class="btn block ghost" data-act="more">Afficher plus</button>' : '');
    };
    $('#sq').addEventListener('input', function () { S.sub.stockLimit = 60; draw(); });
    $('#szone').addEventListener('change', function (e) { S.sub.stockZone = e.target.value; draw(); });
    draw();
  };

  function zoneUsage() {
    var use = {};
    S.snap.zones.forEach(function (z) { use[z.zone] = { m2: 0, plants: 0, lots: 0 }; });
    S.snap.lots.forEach(function (l) {
      if (l.statut === 'clos' || !int(l.quantite)) return;
      var u = use[l.zone] = use[l.zone] || { m2: 0, plants: 0, lots: 0 };
      u.m2 += int(l.quantite) / density(S.idx.articles[l.article_id]);
      u.plants += int(l.quantite);
      u.lots++;
    });
    return use;
  }

  function zonesHtml() {
    var use = zoneUsage();
    return '<p class="small muted" style="margin:0 4px 12px">Surface occupée calculée avec la densité de chaque format (pots posés côte à côte).</p>' +
      S.snap.zones.map(function (z) {
        var u = use[z.zone] || { m2: 0, plants: 0, lots: 0 };
        var pct = num(z.surface_m2) ? Math.round(100 * u.m2 / num(z.surface_m2)) : 0;
        return '<div class="card tap" data-act="zone-inv" data-z="' + esc(z.zone) + '"><div class="row"><h3 class="grow">' + esc(z.zone) + '</h3><b>' + pct + ' %</b></div>' +
          '<div class="bar ' + (pct > 100 ? 'full' : pct > 85 ? 'warn' : '') + '"><div style="width:' + Math.min(100, pct) + '%"></div></div>' +
          '<div class="small muted" style="margin-top:6px">' + fmtN(u.m2) + ' m² occupés sur ' + fmtN(num(z.surface_m2)) + ' m² · ' + fmtN(u.plants) + ' plantes · ' + u.lots + ' lots</div></div>';
      }).join('') + (use[''] && use[''].lots ? '<div class="card small muted">' + use[''].lots + ' lot(s) sans zone.</div>' : '');
  }

  /* ---------- Fiche article */
  function openArticle(aid) {
    var inf = artInfo(aid);
    var a = inf.a, p = inf.p;
    if (!a) return;
    var lots = (S.idx.lotsByArt[aid] || []).slice().sort(function (x, y) { return x.statut < y.statut ? 1 : -1; });
    var h = '<div class="small muted">' + esc(a.zone || 'Sans zone') + (a.emplacement ? ' · ' + esc(a.emplacement) : '') +
      (p.mode ? ' · multiplication : ' + esc(p.mode) : '') + '</div>' +
      '<div class="nums"><div class="num"><b>' + fmtN(inf.culture) + '</b><span>en culture</span></div>' +
      '<div class="num"><b>' + fmtN(inf.vendable) + '</b><span>vendables</span></div>' +
      '<div class="num"><b>' + fmtN(inf.reserved) + '</b><span>réservées</span></div>' +
      '<div class="num ' + (inf.alert ? 'alert' : '') + '"><b>' + fmtN(inf.dispo) + '</b><span>dispo</span></div></div>' +
      (a.remarque ? '<div class="banner info" style="margin-top:12px">' + ICON.info + '<div>' + esc(a.remarque) + '</div></div>' : '') +
      '<div class="actions"><button class="btn" data-act="new-lot" data-aid="' + esc(aid) + '">' + ICON.plus + 'Nouveau lot</button>' +
      '<button class="btn ochre" data-act="new-sale" data-aid="' + esc(aid) + '">' + ICON.sale + 'Sortie</button></div>' +
      '<div class="section-title"><h2>Lots</h2><span class="badge grey">' + lots.length + '</span></div>' +
      (lots.length ? lots.map(lotHtml).join('') : '<div class="muted small">Aucun lot en cours.</div>');
    if (isAdmin()) {
      h += '<div class="section-title"><h2>Réglages</h2></div><div class="card">' +
        '<div class="field"><label>Seuil d\'alerte (dispo minimum)</label><input class="input" name="seuil" type="number" inputmode="numeric" value="' + esc(a.seuil_alerte) + '"></div>' +
        '<div class="row"><div class="field grow"><label>Zone habituelle</label>' + zoneSelect('azone', a.zone) + '</div>' +
        '<div class="field grow"><label>Emplacement</label><input class="input" name="aemp" value="' + esc(a.emplacement) + '"></div></div>' +
        '<div class="row"><div class="field grow"><label>Prix part.</label><input class="input" name="pp" inputmode="decimal" placeholder="' + esc(unitPrice({ format: a.format }, 'particulier') || '') + '" value="' + esc(a.prix_particulier) + '"></div>' +
        '<div class="field grow"><label>Prix pro</label><input class="input" name="ppro" inputmode="decimal" placeholder="' + esc(unitPrice({ format: a.format }, 'pro') || '') + '" value="' + esc(a.prix_pro) + '"></div>' +
        '<div class="field grow"><label>Revendeur</label><input class="input" name="prev" inputmode="decimal" placeholder="' + esc(unitPrice({ format: a.format }, 'revendeur') || '') + '" value="' + esc(a.prix_revendeur) + '"></div></div>' +
        '<p class="small muted" style="margin-top:-6px">Laisser vide pour utiliser le prix du format (feuille Formats).</p>' +
        '<button class="btn block sec" data-act="save-article" data-aid="' + esc(aid) + '">Enregistrer les réglages</button></div>';
    }
    var hist = S.snap.mouvements.filter(function (m) { return lots.some(function (l) { return l.lot_id === m.lot_id; }); }).slice(-12).reverse();
    if (hist.length) {
      h += '<div class="section-title"><h2>Derniers mouvements</h2></div><div class="card"><table class="t">' + hist.map(function (m) {
        return '<tr><td>' + fmtDate(m.date) + '</td><td>' + esc(m.type) + '<div class="small muted">' + esc(m.detail) + '</div></td><td class="r"><b>' + (int(m.quantite) > 0 ? '+' : '') + esc(m.quantite) + '</b></td><td class="small muted">' + esc(m.utilisateur) + '</td></tr>';
      }).join('') + '</table></div>';
    }
    openSheet(plantName(p, a.format), h, function (sh) {
      sh.addEventListener('click', onAction);
    });
  }

  function lotHtml(l) {
    var age = l.date_debut ? Math.round((Date.now() - new Date(l.date_debut).getTime()) / (30.4 * 86400000)) : null;
    return '<div class="lot" data-lot="' + esc(l.lot_id) + '"><div class="head"><div><span class="q">' + fmtN(int(l.quantite)) + '</span> ' +
      '<span class="badge ' + (l.statut === 'vendable' ? '' : 'ochre') + '">' + esc(l.statut) + '</span>' + (l._pending ? ' <span class="badge grey">non synchronisé</span>' : '') +
      '<div class="small muted">' + esc(l.zone || 'sans zone') + (l.emplacement ? ' · ' + esc(l.emplacement) : '') + ' · ' + esc(l.origine || '') +
      (l.date_debut ? ' · ' + fmtDate(l.date_debut) + (age !== null && age > 0 ? ' (' + age + ' mois)' : '') : '') + '</div></div>' +
      '<span class="small muted">' + esc(l.lot_id) + '</span></div>' +
      '<div class="actions">' +
      '<button class="btn sm sec" data-act="lot-count" data-lot="' + esc(l.lot_id) + '">' + ICON.count + 'Compter</button>' +
      '<button class="btn sm danger" data-act="lot-loss" data-lot="' + esc(l.lot_id) + '">' + ICON.loss + 'Perte</button>' +
      '<button class="btn sm sec" data-act="lot-pot" data-lot="' + esc(l.lot_id) + '">' + ICON.pot + 'Rempoter</button>' +
      '<button class="btn sm sec" data-act="lot-move" data-lot="' + esc(l.lot_id) + '">' + ICON.move + 'Déplacer</button>' +
      (l.statut === 'en culture' ? '<button class="btn sm" data-act="lot-ready" data-lot="' + esc(l.lot_id) + '">' + ICON.check + 'Vendable</button>'
        : '<button class="btn sm ghost" data-act="lot-unready" data-lot="' + esc(l.lot_id) + '">Remettre en culture</button>') +
      '</div></div>';
  }

  /* ---------- Formulaires lots */
  function lotTitle(l) {
    var a = S.idx.articles[l.article_id];
    return plantName(a && S.idx.plantes[a.plante_id], a && a.format);
  }

  function formLoss(lotId) {
    var l = S.idx.lots[lotId];
    openSheet('Perte · ' + lotTitle(l), '<div class="field"><label>Nombre de plantes perdues (lot : ' + l.quantite + ')</label>' + stepper('q', 1, 1) + '</div>' +
      '<div class="field"><label>Cause</label>' + chips('cause', CAUSES, '') + '</div>' +
      '<div class="field"><label>Remarque</label><input class="input" name="note"></div>',
    function (sh) {
      bindSteppers(sh);
      $('[data-ok]', sh).addEventListener('click', function () {
        var q = int(val(sh, 'q'));
        if (q <= 0) return toast('Indiquez une quantité', 'err');
        closeSheet();
        submit('lot_move', { lot_id: lotId, move: 'perte', quantite: q, cause: [val(sh, 'cause'), val(sh, 'note')].filter(Boolean).join(' – ') }, q + ' perte(s) notée(s)');
      });
    }, '<button class="btn danger" data-ok>Enregistrer la perte</button>');
  }

  function formCount(lotId) {
    var l = S.idx.lots[lotId];
    openSheet('Compter · ' + lotTitle(l), '<p class="muted small">Quantité actuelle : <b>' + l.quantite + '</b>. Indiquez le nombre réellement compté.</p>' +
      '<div class="field">' + stepper('q', l.quantite, 0) + '</div>',
    function (sh) {
      bindSteppers(sh);
      $('[data-ok]', sh).addEventListener('click', function () {
        closeSheet();
        submit('lot_move', { lot_id: lotId, move: 'inventaire', quantite: int(val(sh, 'q')) }, 'Comptage enregistré');
      });
    }, '<button class="btn" data-ok>Valider le comptage</button>');
  }

  function formPot(lotId) {
    var l = S.idx.lots[lotId];
    var a = S.idx.articles[l.article_id];
    var next = { P9: 'C2', P11: 'C3', C2: 'C3', C3: 'C5' }[a.format] || 'C3';
    openSheet('Rempoter · ' + lotTitle(l), '<div class="field"><label>Combien de plantes ? (lot : ' + l.quantite + ')</label>' + stepper('q', l.quantite, 1) + '</div>' +
      '<div class="field"><label>Nouveau format</label>' + chips('fmt', formatOpts(), next) + '</div>' +
      '<div class="row"><div class="field grow"><label>Zone</label>' + zoneSelect('zone', l.zone) + '</div>' +
      '<div class="field grow"><label>Emplacement</label><input class="input" name="emp"></div></div>',
    function (sh) {
      bindSteppers(sh);
      $('[data-ok]', sh).addEventListener('click', function () {
        var q = int(val(sh, 'q'));
        if (q <= 0 || !val(sh, 'fmt')) return toast('Quantité et format requis', 'err');
        closeSheet();
        submit('lot_move', { lot_id: lotId, move: 'rempotage', quantite: q, format: val(sh, 'fmt'), new_lot_id: shortId('L'),
          zone: val(sh, 'zone'), emplacement: val(sh, 'emp') }, q + ' plantes rempotées en ' + val(sh, 'fmt'));
      });
    }, '<button class="btn" data-ok>Rempoter</button>');
  }

  function formMove(lotId) {
    var l = S.idx.lots[lotId];
    openSheet('Déplacer · ' + lotTitle(l), '<div class="field"><label>Nouvelle zone</label>' + chips('zone', S.snap.zones.map(function (z) { return z.zone; }), l.zone) + '</div>' +
      '<div class="field"><label>Emplacement (planche, rangée…)</label><input class="input" name="emp" value="' + esc(l.emplacement) + '"></div>',
    function (sh) {
      bindSteppers(sh);
      $('[data-ok]', sh).addEventListener('click', function () {
        closeSheet();
        submit('lot_move', { lot_id: lotId, move: 'deplacement', zone: val(sh, 'zone'), emplacement: val(sh, 'emp') }, 'Lot déplacé');
      });
    }, '<button class="btn" data-ok>Déplacer</button>');
  }

  /** Nouveau lot : depuis une fiche (aid), une tâche du calendrier (task) ou de zéro. */
  function formNewLot(aid, task) {
    var body = '<div data-step1>' + (aid ? '' : '<div class="field"><label>Plante</label><div data-picker></div></div>') + '</div>' +
      '<div data-step2 class="' + (aid ? '' : 'hide') + '"></div>';
    var sh = openSheet(task ? 'Démarrer · ' + MODE_LABEL[task.mode] : 'Nouveau lot', body, null,
      '<button class="btn" data-ok ' + (aid ? '' : 'disabled') + '>Créer le lot</button>');
    var chosen = null;
    function step2(a) {
      chosen = a;
      var p = S.idx.plantes[a.plante_id];
      var mode = task ? task.mode : (p.mode || 'semis');
      var origins = ['semis', 'bouture', 'bouture racine', 'bouture aoûtée', 'division', 'achat', 'autre'];
      var q = task ? task.reste : '';
      $('[data-step1]', sh).classList.add('hide');
      var s2 = $('[data-step2]', sh);
      s2.classList.remove('hide');
      s2.innerHTML = '<div class="card">' + plantName(p, a.format) + (task ? '<div class="small muted">Plan ' + planYear() + ' : ' + task.plan + ' · déjà démarré : ' + task.started + '</div>' : '') +
        (mode === 'semis' && num(p.grm_1000) ? '<div class="small muted">Graines : ' + num(p.grm_1000) + ' g / 1000 plants' + (p.type_semis ? ' · type de semis ' + esc(p.type_semis) : '') + '</div>' : '') + '</div>' +
        '<div class="field"><label>Origine</label>' + chips('orig', origins, mode) + '</div>' +
        '<div class="field"><label>Nombre de plantes (ou de godets)</label>' + stepper('q', q, 1) + '</div>' +
        '<div class="field"><label>Format</label>' + chips('fmt', formatOpts(), a.format) + '</div>' +
        '<div class="field"><label>État</label>' + chips('statut', [['en culture', 'En culture'], ['vendable', 'Déjà vendable']], 'en culture') + '</div>' +
        '<div class="row"><div class="field grow"><label>Zone</label>' + zoneSelect('zone', a.zone) + '</div>' +
        '<div class="field grow"><label>Emplacement</label><input class="input" name="emp"></div></div>' +
        '<div class="field"><label>Remarque</label><input class="input" name="note" placeholder="ex. 4 boutures / godet"></div>';
      bindSteppers(s2);
      $('[data-ok]', sh).disabled = false;
    }
    if (aid) step2(S.idx.articles[aid]); else articlePicker(sh, step2);
    $('[data-ok]', sh).addEventListener('click', function () {
      if (!chosen) return;
      var q = int(val(sh, 'q'));
      if (q <= 0) return toast('Indiquez une quantité', 'err');
      var fmt = val(sh, 'fmt') || chosen.format;
      var artId = chosen.plante_id + '-' + fmt;
      closeSheet();
      submit('lot_create', { lot: { lot_id: shortId('L'), article_id: artId, plan_id: task ? task.plan_id : (S.idx.planByArt[artId] || {}).plan_id || '',
        origine: val(sh, 'orig'), date_debut: today(), quantite: q, statut: val(sh, 'statut') || 'en culture',
        zone: val(sh, 'zone'), emplacement: val(sh, 'emp'), note: val(sh, 'note') } }, 'Lot créé : ' + q + ' plantes');
    });
  }

  function formQuickLoss() {
    var sh = openSheet('Noter une perte', '<div class="field"><label>Plante</label><div data-picker></div></div>');
    articlePicker(sh, function (a) {
      var lots = S.idx.lotsByArt[a.article_id] || [];
      if (!lots.length) return toast('Aucun lot en cours pour cette plante', 'err');
      closeSheet(true);
      if (lots.length === 1) formLoss(lots[0].lot_id); else openArticle(a.article_id);
    }, { filter: function (a) { return (S.idx.lotsByArt[a.article_id] || []).length > 0; } });
  }

  /* ---------- Sorties / ventes */
  function formSale(aid, preco) {
    var body = '<div data-step1>' + (aid ? '' : '<div class="field"><label>Plante</label><div data-picker></div></div>') + '</div><div data-step2></div>';
    var sh = openSheet('Sortie de stock', body, null, '<button class="btn ochre" data-ok ' + (aid ? '' : 'disabled') + '>Enregistrer la sortie</button>');
    var chosen = null;
    function step2(a) {
      chosen = a;
      var inf = artInfo(a.article_id);
      $('[data-step1]', sh).classList.add('hide');
      var lastCat = S.sub.lastCat || 'particulier';
      var s2 = $('[data-step2]', sh);
      s2.innerHTML = '<div class="card">' + plantName(inf.p, a.format) + '<div class="small muted">' + fmtN(inf.vendable) + ' vendables · ' + fmtN(inf.culture) + ' en culture' + (inf.reserved ? ' · ' + inf.reserved + ' réservées' : '') + '</div></div>' +
        '<div class="field"><label>Quantité</label>' + stepper('q', preco ? preco.quantite : 1, 1) + '</div>' +
        '<div class="field"><label>Type de sortie</label>' + chips('type', [['vente', 'Vente'], ['don', 'Don / geste'], ['usage interne', 'Usage interne']], 'vente') + '</div>' +
        '<div class="field" data-catf><label>Tarif</label>' + chips('cat', [['particulier', 'Particulier'], ['pro', 'Pro / paysagiste'], ['revendeur', 'Revendeur']], lastCat) + '</div>' +
        (isAdmin() ? '<div class="field" data-pricef><label>Prix unitaire (CHF)</label><input class="input" name="prix" inputmode="decimal"></div><div class="card" data-total style="font-size:1.1rem"></div>' : '') +
        '<div class="field"><label>Client (facultatif)</label><input class="input" name="client" list="clients" value="' + esc(preco ? preco.client : '') + '"><datalist id="clients">' + clientList().map(function (c) { return '<option value="' + esc(c) + '">'; }).join('') + '</datalist></div>' +
        '<div class="field"><label>Remarque</label><input class="input" name="note"></div>';
      bindSteppers(s2);
      var upd = function () {
        if (!isAdmin()) return;
        var cat = val(sh, 'cat'), type = val(sh, 'type');
        var pi = $('[name="prix"]', sh);
        var auto = type === 'vente' ? unitPrice(a, cat) : 0;
        pi.placeholder = auto ? auto.toFixed(2) + ' (grille)' : 'pas de prix dans la grille';
        var p = pi.value !== '' ? num(pi.value) : auto;
        $('[data-total]', sh).innerHTML = 'Total : <b>' + money(p * int(val(sh, 'q'))) + '</b>';
      };
      s2.addEventListener('input', upd);
      s2.addEventListener('click', function () { setTimeout(upd, 0); });
      upd();
      $('[data-ok]', sh).disabled = false;
    }
    if (aid) step2(S.idx.articles[aid]); else articlePicker(sh, step2, { filter: function (a) { var st = S.idx.stock[a.article_id]; return st && st.culture + st.vendable > 0; } });
    $('[data-ok]', sh).addEventListener('click', function () {
      if (!chosen) return;
      var q = int(val(sh, 'q'));
      if (q <= 0) return toast('Indiquez une quantité', 'err');
      var inf = artInfo(chosen.article_id);
      if (q > inf.vendable + inf.culture && !confirmInline(sh, 'Le stock enregistré (' + (inf.vendable + inf.culture) + ') est inférieur à ' + q + '. Enregistrer quand même ?')) return;
      S.sub.lastCat = val(sh, 'cat');
      closeSheet();
      submit('sortie', { sortie: { sortie_id: shortId('S'), article_id: chosen.article_id, quantite: q, type: val(sh, 'type') || 'vente',
        categorie_prix: val(sh, 'cat') || 'particulier', prix_unitaire: isAdmin() ? val(sh, 'prix') : '', client: val(sh, 'client'),
        note: val(sh, 'note'), date: today(), precommande_id: preco ? preco.precommande_id : '' } }, q + ' plante(s) sortie(s) du stock');
    });
  }

  function confirmInline(sh, msg) {
    var b = $('[data-ok]', sh);
    if (b.getAttribute('data-confirm') === '1') return true;
    b.setAttribute('data-confirm', '1');
    b.textContent = 'Confirmer quand même';
    toast(msg, 'err');
    return false;
  }

  function clientList() {
    var set = {};
    S.snap.sorties.forEach(function (o) { if (o.client) set[o.client] = 1; });
    S.snap.precommandes.forEach(function (o) { if (o.client) set[o.client] = 1; });
    return Object.keys(set).sort();
  }

  function precoCard(p) {
    var a = S.idx.articles[p.article_id];
    var inf = artInfo(p.article_id);
    return '<div class="card"><div class="row"><div class="grow">' + plantName(a && S.idx.plantes[a.plante_id], a && a.format) +
      '<div class="small muted">' + esc(p.client) + (p.date_souhaitee ? ' · pour le ' + fmtDate(p.date_souhaitee) : '') + (p.note ? ' · ' + esc(p.note) : '') + '</div></div>' +
      '<div class="qty"><b>' + esc(p.quantite) + '</b></div></div>' +
      (p.statut === 'ouverte' ? '<div class="small ' + (inf.vendable >= int(p.quantite) ? 'muted' : '') + '" style="margin-top:6px">' + (inf.vendable >= int(p.quantite) ? 'Stock vendable suffisant' : '<span class="badge red">Stock vendable insuffisant (' + inf.vendable + ')</span>') + '</div>' +
        '<div class="actions"><button class="btn sm ochre" data-act="preco-deliver" data-id="' + esc(p.precommande_id) + '">' + ICON.check + 'Livrer</button>' +
        '<button class="btn sm ghost" data-act="preco-cancel" data-id="' + esc(p.precommande_id) + '">Annuler</button></div>'
        : '<span class="badge grey">' + esc(p.statut) + '</span>') + '</div>';
  }

  function formPreco() {
    var sh = openSheet('Nouvelle précommande', '<div data-step1><div class="field"><label>Plante</label><div data-picker></div></div></div><div data-step2></div>', null,
      '<button class="btn" data-ok disabled>Enregistrer</button>');
    var chosen = null;
    articlePicker(sh, function (a) {
      chosen = a;
      $('[data-step1]', sh).classList.add('hide');
      var s2 = $('[data-step2]', sh);
      s2.innerHTML = '<div class="card">' + plantName(S.idx.plantes[a.plante_id], a.format) + '</div>' +
        '<div class="field"><label>Client</label><input class="input" name="client" list="clients2"><datalist id="clients2">' + clientList().map(function (c) { return '<option value="' + esc(c) + '">'; }).join('') + '</datalist></div>' +
        '<div class="field"><label>Quantité</label>' + stepper('q', 10, 1) + '</div>' +
        '<div class="field"><label>Date souhaitée</label><input class="input" type="date" name="d"></div>' +
        '<div class="field"><label>Remarque</label><input class="input" name="note"></div>';
      bindSteppers(s2);
      $('[data-ok]', sh).disabled = false;
    });
    $('[data-ok]', sh).addEventListener('click', function () {
      if (!chosen || !val(sh, 'client')) return toast('Client requis', 'err');
      closeSheet();
      submit('precommande_set', { precommande: { precommande_id: shortId('PC'), client: val(sh, 'client'), article_id: chosen.article_id,
        quantite: int(val(sh, 'q')), date_souhaitee: val(sh, 'd'), statut: 'ouverte', note: val(sh, 'note') } }, 'Précommande enregistrée');
    });
  }

  VIEWS.sales = function (main) {
    var tab = S.sub.salesTab || 'list';
    var h = '<div class="seg"><button data-act="saletab" data-t="list" class="' + (tab === 'list' ? 'on' : '') + '">Sorties</button>' +
      '<button data-act="saletab" data-t="pre" class="' + (tab === 'pre' ? 'on' : '') + '">Précommandes</button>' +
      (isAdmin() ? '<button data-act="saletab" data-t="stats" class="' + (tab === 'stats' ? 'on' : '') + '">Chiffres</button>' : '') + '</div>';
    if (tab === 'pre') {
      var open = S.snap.precommandes.filter(function (p) { return p.statut === 'ouverte'; });
      h += '<button class="btn block" data-act="new-preco">' + ICON.plus + 'Nouvelle précommande</button><div style="height:12px"></div>';
      h += open.length ? open.map(precoCard).join('') : empty('Aucune précommande ouverte.');
    } else if (tab === 'stats' && isAdmin()) {
      h += statsHtml();
    } else {
      h += '<button class="btn block ochre" data-act="new-sale">' + ICON.sale + 'Nouvelle sortie / vente</button><div style="height:12px"></div>';
      var list = S.snap.sorties.slice().sort(function (a, b) { return String(b.date) < String(a.date) ? -1 : 1; }).slice(0, 60);
      h += list.length ? '<div class="card"><table class="t"><tr><th>Date</th><th>Plante</th><th class="r">Qté</th>' + (isAdmin() ? '<th class="r">Total</th>' : '') + '</tr>' + list.map(function (o) {
        var a = S.idx.articles[o.article_id];
        return '<tr><td class="small">' + fmtDate(o.date) + '</td><td>' + plantName(a && S.idx.plantes[a.plante_id], a && a.format) +
          '<div class="small muted">' + esc(o.type) + (o.client ? ' · ' + esc(o.client) : '') + (o._pending ? ' · <span class="badge grey">non synchronisé</span>' : '') + '</div></td><td class="r"><b>' + esc(o.quantite) + '</b></td>' +
          (isAdmin() ? '<td class="r">' + (num(o.total) ? money(num(o.total)) : '—') + '</td>' : '') + '</tr>';
      }).join('') + '</table></div>' : empty('Aucune sortie enregistrée pour l\'instant.');
    }
    main.innerHTML = h;
  };

  function statsHtml() {
    var y = String(new Date().getFullYear());
    var rows = S.snap.sorties.filter(function (o) { return String(o.date).slice(0, 4) === y && o.type === 'vente'; });
    var byM = new Array(12).fill(0), byCat = {}, byArt = {}, total = 0, qty = 0;
    rows.forEach(function (o) {
      var m = int(String(o.date).slice(5, 7)) - 1;
      var t = num(o.total);
      byM[m] += t; total += t; qty += int(o.quantite);
      byCat[o.categorie_prix] = (byCat[o.categorie_prix] || 0) + t;
      byArt[o.article_id] = (byArt[o.article_id] || 0) + int(o.quantite);
    });
    var max = Math.max.apply(null, byM.concat([1]));
    var top = Object.keys(byArt).sort(function (a, b) { return byArt[b] - byArt[a]; }).slice(0, 10);
    return '<div class="kpis"><div class="kpi"><b>' + money(total) + '</b><span>ventes ' + y + '</span></div>' +
      '<div class="kpi"><b>' + fmtN(qty) + '</b><span>plantes vendues</span></div>' +
      '<div class="kpi"><b>' + money(stockValue()) + '</b><span>valeur du stock vendable (prix particulier)</span></div></div>' +
      '<div class="section-title"><h2>Ventes par mois</h2></div><div class="card"><div style="display:flex;align-items:flex-end;gap:5px;height:130px">' +
      byM.map(function (v, i) {
        return '<div style="flex:1;text-align:center"><div title="' + money(v) + '" style="height:' + Math.round(100 * v / max) + 'px;background:var(--green);border-radius:5px 5px 0 0;min-height:2px"></div>' +
          '<div class="small muted" style="font-size:.66rem;margin-top:4px">' + MONTHS[i].slice(0, 3) + '</div></div>';
      }).join('') + '</div></div>' +
      '<div class="section-title"><h2>Par tarif</h2></div><div class="card"><table class="t">' + Object.keys(byCat).map(function (k) {
        return '<tr><td>' + esc(k) + '</td><td class="r"><b>' + money(byCat[k]) + '</b></td></tr>';
      }).join('') + (Object.keys(byCat).length ? '' : '<tr><td class="muted">Pas encore de ventes cette année.</td></tr>') + '</table></div>' +
      '<div class="section-title"><h2>Top 10 des plantes vendues</h2></div><div class="card"><table class="t">' + top.map(function (aid) {
        var a = S.idx.articles[aid];
        return '<tr><td>' + plantName(a && S.idx.plantes[a.plante_id], a && a.format) + '</td><td class="r"><b>' + byArt[aid] + '</b></td></tr>';
      }).join('') + '</table></div>';
  }

  /* ---------- Terrain (inventaire par zone) */
  VIEWS.field = function (main) {
    var z = S.sub.fieldZone || '';
    var h = '<div class="banner info">' + ICON.info + '<div>Choisissez une zone, puis comptez chaque lot : tapez le nombre et appuyez sur ✓. Si le nombre est juste, appuyez directement sur ✓. Fonctionne sans réseau.</div></div>' +
      '<div class="field"><label>Zone</label>' + chips('fz', S.snap.zones.map(function (x) { return x.zone; }), z) + '</div>';
    if (!z) { main.innerHTML = h; bindFieldZone(main); return; }
    var q = S.sub.fieldQ || '';
    var lots = S.snap.lots.filter(function (l) { return l.statut !== 'clos' && l.zone === z; });
    var terms = norm(q).split(/\s+/).filter(Boolean);
    lots = lots.filter(function (l) {
      var a = S.idx.articles[l.article_id];
      var p = a && S.idx.plantes[a.plante_id];
      var hay = (p ? p._s : '') + ' ' + norm(l.emplacement);
      return terms.every(function (t) { return hay.indexOf(t) >= 0; });
    }).sort(function (x, y) {
      var ex = String(x.emplacement), ey = String(y.emplacement);
      if (ex !== ey) return ex < ey ? -1 : 1;
      var px = S.idx.plantes[(S.idx.articles[x.article_id] || {}).plante_id] || {}, py = S.idx.plantes[(S.idx.articles[y.article_id] || {}).plante_id] || {};
      return (px.genre + px.espece) < (py.genre + py.espece) ? -1 : 1;
    });
    var counted = S.sub.counted || {};
    var nDone = lots.filter(function (l) { return counted[l.lot_id]; }).length;
    h += '<div class="search" style="top:calc(env(safe-area-inset-top) + 63px)"><input class="input" id="fq" placeholder="Filtrer dans ' + esc(z) + '…" value="' + esc(q) + '"></div>' +
      '<div class="row small muted" style="margin:0 4px 10px"><span class="grow">' + lots.length + ' lots dans la zone</span><span>' + nDone + ' comptés</span></div>';
    h += lots.length ? lots.map(function (l) {
      var a = S.idx.articles[l.article_id];
      return '<div class="card inv-row' + (counted[l.lot_id] ? ' done' : '') + '" data-lot="' + esc(l.lot_id) + '"><div class="grow">' + plantName(a && S.idx.plantes[a.plante_id], a && a.format) +
        '<div class="small muted">' + esc(l.statut) + (l.emplacement ? ' · ' + esc(l.emplacement) : '') + '</div></div>' +
        '<input class="input" type="number" inputmode="numeric" pattern="[0-9]*" value="' + esc(l.quantite) + '" data-inv>' +
        '<button class="ok" data-act="inv-ok" data-lot="' + esc(l.lot_id) + '">' + ICON.check + '</button></div>';
    }).join('') : empty('Aucun lot dans cette zone.');
    main.innerHTML = h;
    bindFieldZone(main);
    var fq = $('#fq');
    if (fq) fq.addEventListener('input', debounce(function () { S.sub.fieldQ = fq.value; render(); setTimeout(function () { var f = $('#fq'); f.focus(); f.setSelectionRange(f.value.length, f.value.length); }, 0); }, 350));
  };
  function bindFieldZone(main) {
    $$('[data-chip-for="fz"]', main).forEach(function (c) {
      c.addEventListener('click', function () { S.sub.fieldZone = c.getAttribute('data-v'); S.sub.fieldQ = ''; render(); });
    });
  }
  function debounce(fn, ms) { var t; return function () { var a = arguments; clearTimeout(t); t = setTimeout(function () { fn.apply(null, a); }, ms); }; }

  /* ---------- Calendrier de multiplication */
  function parsePeriods(p) {
    return String(p.periodes || '').split(';').filter(Boolean).map(function (x) {
      var parts = x.split(':');
      var m = (parts[1] || '').split('-');
      return { mode: parts[0], m1: int(m[0]), m2: int(m[1] || m[0]), src: parts[2] || '' };
    });
  }
  function inRange(m, a, b) { return a <= b ? m >= a && m <= b : (m >= a || m <= b); }

  function calendarTasks(month) {
    var I = S.idx;
    var year = String(planYear());
    var started = {};
    S.snap.lots.forEach(function (l) {
      if (l.plan_id && String(l.origine).indexOf('rempotage') !== 0) started[l.plan_id] = (started[l.plan_id] || 0) + int(l.quantite_initiale);
    });
    var out = [];
    S.snap.plan.forEach(function (pl) {
      if (String(pl.annee) !== year || !int(pl.quantite)) return;
      var a = I.articles[pl.article_id];
      var p = a && I.plantes[a.plante_id];
      if (!p) return;
      var periods;
      if (int(pl.mois_debut)) periods = [{ mode: pl.mode || p.mode || 'semis', m1: int(pl.mois_debut), m2: int(pl.mois_fin) || int(pl.mois_debut), src: '' }];
      else {
        periods = parsePeriods(p);
        if (pl.mode) periods = periods.filter(function (x) { return x.mode.indexOf(pl.mode) === 0; });
      }
      var match = periods.filter(function (x) { return month === 0 ? true : inRange(month, x.m1, x.m2); })[0];
      if (month === 0 && !periods.length) match = { mode: pl.mode || p.mode || 'achat', m1: 0, m2: 0, src: '' };
      if (!match) return;
      var st = started[pl.plan_id] || 0;
      out.push({ plan_id: pl.plan_id, article_id: a.article_id, mode: match.mode, m1: match.m1, m2: match.m2, src: match.src,
        plan: int(pl.quantite), started: st, reste: Math.max(0, int(pl.quantite) - st), p: p, a: a });
    });
    out.sort(function (x, y) { return (x.reste === 0) - (y.reste === 0) || (x.mode < y.mode ? -1 : x.mode > y.mode ? 1 : (x.p.genre + x.p.espece < y.p.genre + y.p.espece ? -1 : 1)); });
    return out;
  }

  function unplannedTasks() {
    var year = String(planYear());
    var I = S.idx;
    return S.snap.plan.filter(function (pl) {
      if (String(pl.annee) !== year || !int(pl.quantite) || int(pl.mois_debut)) return false;
      var a = I.articles[pl.article_id], p = a && I.plantes[a.plante_id];
      return p && !parsePeriods(p).length;
    }).length;
  }

  function taskCard(t) {
    var srcCode = String(t.src || '').replace(/^V/, '');
    var extra = [];
    if (t.mode === 'semis' && num(t.p.grm_1000)) extra.push(ICON.seed.replace('<svg', '<svg style="width:14px;height:14px;vertical-align:-2px"') + ' ' + (Math.round(t.reste * num(t.p.grm_1000) / 100) / 10) + ' g de graines');
    if (t.p.plaque) extra.push('plaque ' + esc(t.p.plaque));
    if (t.p.type_semis && t.mode === 'semis') extra.push('type ' + esc(t.p.type_semis));
    if (srcCode) extra.push('source : ' + esc(SRC_LABEL[srcCode] || srcCode) + (String(t.src).charAt(0) === 'V' ? ' (jardin)' : ''));
    if (t.mode === 'achat' && t.p.fournisseur) extra.push(esc(t.p.fournisseur));
    return '<div class="card task ' + esc(t.mode.split(' ')[0]) + (t.reste === 0 ? ' done' : '') + '"><div class="row"><div class="grow">' +
      '<div class="small" style="font-weight:700;color:var(--muted);text-transform:uppercase;letter-spacing:.03em">' + esc(MODE_LABEL[t.mode] || t.mode) +
      (t.m1 ? ' · ' + MONTHS[t.m1 - 1].slice(0, 4) + (t.m2 !== t.m1 ? '–' + MONTHS[t.m2 - 1].slice(0, 4) : '') : '') + '</div>' +
      plantName(t.p, t.a.format) + (extra.length ? '<div class="small muted" style="margin-top:3px">' + extra.join(' · ') + '</div>' : '') + '</div>' +
      '<div class="qty"><b>' + fmtN(t.reste) + '</b><small> à faire / ' + fmtN(t.plan) + '</small></div></div>' +
      (t.reste > 0 ? '<button class="btn sm block" style="margin-top:10px" data-act="task-do" data-plan="' + esc(t.plan_id) + '" data-mode="' + esc(t.mode) + '">' + ICON.check + 'C\'est fait : créer le lot</button>' : '<div class="small" style="margin-top:6px;color:var(--green)">✓ Terminé</div>') + '</div>';
  }

  VIEWS.cal = function (main) {
    var m = S.sub.calMonth || (new Date().getMonth() + 1);
    var all = calendarTasks(m);
    var f = S.sub.calFilter || '';
    var tasks = f ? all.filter(function (t) { return t.mode.indexOf(f) === 0; }) : all;
    var h = '<div class="month-nav"><button class="btn sec" data-act="cal-m" data-d="-1">' + ICON.left + '</button><h2>' + MONTHS[m - 1] + ' ' + planYear() + '</h2>' +
      '<button class="btn sec" data-act="cal-m" data-d="1">' + ICON.right + '</button></div>' +
      '<div class="filters" style="margin-bottom:12px">' + [['', 'Tout'], ['semis', 'Semis'], ['bouture', 'Boutures'], ['division', 'Divisions'], ['achat', 'Achats']].map(function (x) {
        return '<button class="chip' + (f === x[0] ? ' on' : '') + '" data-act="cal-f" data-f="' + x[0] + '">' + x[1] + '</button>';
      }).join('') + '</div>';
    if (!S.snap.plan.some(function (p) { return String(p.annee) === String(planYear()) && int(p.quantite); })) {
      h += '<div class="banner warn">' + ICON.info + '<div>Le calendrier se remplit à partir du <b>plan de production ' + planYear() + '</b>. ' +
        (isAdmin() ? 'Indiquez les quantités à produire dans l\'onglet Plan.' : 'Il n\'est pas encore rempli.') + '</div></div>';
    }
    var nu = unplannedTasks();
    if (nu && isAdmin()) h += '<div class="banner info">' + ICON.info + '<div>' + nu + ' ligne(s) du plan n\'ont pas de période connue : indiquez un mois dans le Plan pour qu\'elles apparaissent ici.</div></div>';
    h += tasks.length ? tasks.map(taskCard).join('') : empty('Rien de prévu ce mois-ci.');
    main.innerHTML = h;
  };

  /* ---------- Plan de production (admin) */
  VIEWS.plan = function (main) {
    if (!isAdmin()) { main.innerHTML = empty('Réservé aux administrateurs.'); return; }
    var tab = S.sub.planTab || 'plan';
    var y = planYear();
    var h = '<div class="month-nav"><button class="btn sec" data-act="plan-y" data-d="-1">' + ICON.left + '</button><h2>Plan ' + y + '</h2>' +
      '<button class="btn sec" data-act="plan-y" data-d="1">' + ICON.right + '</button></div>' +
      '<div class="seg"><button data-act="ptab" data-t="plan" class="' + (tab === 'plan' ? 'on' : '') + '">Quantités</button>' +
      '<button data-act="ptab" data-t="order" class="' + (tab === 'order' ? 'on' : '') + '">Graines & jeunes plants</button></div>';
    if (tab === 'order') { main.innerHTML = h + ordersHtml(); return; }
    var f = S.sub.planFilter || 'all';
    h += '<div class="search"><input class="input" id="pq" placeholder="Chercher une plante…" value="' + esc(S.sub.planQ || '') + '">' +
      '<div class="filters" style="margin-top:8px">' + [['all', 'Toutes'], ['set', 'Planifiées'], ['semis', 'Semis'], ['bouture', 'Boutures'], ['division', 'Divisions'], ['achat', 'Achats']].map(function (x) {
        return '<button class="chip' + (f === x[0] ? ' on' : '') + '" data-act="pfilter" data-f="' + x[0] + '">' + x[1] + '</button>';
      }).join('') + '</div></div><div id="plist"></div>';
    main.innerHTML = h;
    var draw = function () {
      S.sub.planQ = $('#pq').value;
      var res = searchArticles(S.sub.planQ, 0, function (a) {
        var p = S.idx.plantes[a.plante_id];
        if (f === 'set') return !!int((S.idx.planByArt[a.article_id] || {}).quantite);
        if (f !== 'all') return String(p.mode).indexOf(f) === 0;
        return true;
      });
      var tot = 0;
      S.snap.plan.forEach(function (p) { if (String(p.annee) === String(y)) tot += int(p.quantite); });
      var lim = S.sub.planLimit || 60;
      $('#plist').innerHTML = '<div class="small muted" style="margin:0 4px 8px">' + res.length + ' lignes · total planifié : <b>' + fmtN(tot) + '</b> plantes. Les ventes de l\'an dernier et le stock aident à décider.</div>' +
        res.slice(0, lim).map(function (a) {
          var inf = artInfo(a.article_id);
          var pl = S.idx.planByArt[a.article_id] || {};
          var prev = S.idx.salesPrevYear[a.article_id] || 0;
          return '<div class="card plan-row ' + (int(pl.quantite) ? 'set' : '') + '"><div class="grow">' + plantName(inf.p, a.format) +
            '<div class="small muted">' + esc(inf.p.mode || '—') + ' · stock ' + fmtN(inf.vendable + inf.culture) + ' · vendu ' + (new Date().getFullYear() - 1) + ' : ' + fmtN(prev) +
            (inf.reserved ? ' · réservé ' + inf.reserved : '') + (a.ancien_stock ? ' · ancien tableau : ' + esc(a.ancien_stock) : '') + '</div>' +
            '<button class="chip" style="margin-top:6px;min-height:32px;padding:4px 10px;font-size:.78rem" data-act="plan-detail" data-aid="' + esc(a.article_id) + '">Période / mode' + (int(pl.mois_debut) ? ' : ' + MONTHS[int(pl.mois_debut) - 1].slice(0, 4) : '') + '</button></div>' +
            '<input class="input" type="number" inputmode="numeric" min="0" data-plan="' + esc(a.article_id) + '" value="' + esc(int(pl.quantite) || '') + '" placeholder="0"></div>';
        }).join('') + (res.length > lim ? '<button class="btn block ghost" data-act="pmore">Afficher plus</button>' : '');
    };
    $('#pq').addEventListener('input', function () { S.sub.planLimit = 60; draw(); });
    $('#plist').addEventListener('change', function (e) {
      var inp = e.target.closest('[data-plan]');
      if (!inp) return;
      var aid = inp.getAttribute('data-plan');
      submit('plan_set', { plan: { annee: y, article_id: aid, quantite: int(inp.value) } }, 'Plan mis à jour');
    });
    draw();
  };

  function formPlanDetail(aid) {
    var a = S.idx.articles[aid], p = S.idx.plantes[a.plante_id];
    var pl = S.idx.planByArt[aid] || {};
    var per = parsePeriods(p);
    openSheet('Période · ' + plantName(p, a.format), '<p class="small muted">Périodes connues (ancien tableau) : ' + (per.length ? per.map(function (x) { return esc(x.mode) + ' ' + MONTHS[x.m1 - 1] + (x.m2 !== x.m1 ? '–' + MONTHS[x.m2 - 1] : ''); }).join(', ') : 'aucune') +
      '. Remplissez ci-dessous seulement pour imposer une autre période cette année.</p>' +
      '<div class="field"><label>Mode</label>' + chips('mode', MODES, pl.mode || p.mode || '') + '</div>' +
      '<div class="row"><div class="field grow"><label>Mois de début</label><select class="input" name="m1"><option value="">auto</option>' + MONTHS.map(function (m, i) { return '<option value="' + (i + 1) + '"' + (int(pl.mois_debut) === i + 1 ? ' selected' : '') + '>' + m + '</option>'; }).join('') + '</select></div>' +
      '<div class="field grow"><label>Mois de fin</label><select class="input" name="m2"><option value="">=</option>' + MONTHS.map(function (m, i) { return '<option value="' + (i + 1) + '"' + (int(pl.mois_fin) === i + 1 ? ' selected' : '') + '>' + m + '</option>'; }).join('') + '</select></div></div>' +
      '<div class="field"><label>Note</label><input class="input" name="note" value="' + esc(pl.note) + '"></div>',
    function (sh) {
      bindSteppers(sh);
      $('[data-ok]', sh).addEventListener('click', function () {
        closeSheet();
        submit('plan_set', { plan: { annee: planYear(), article_id: aid, quantite: int(pl.quantite), mode: val(sh, 'mode'), mois_debut: val(sh, 'm1'), mois_fin: val(sh, 'm2') || val(sh, 'm1'), note: val(sh, 'note') } }, 'Plan mis à jour');
      });
    }, '<button class="btn" data-ok>Enregistrer</button>');
  }

  function ordersHtml() {
    var y = String(planYear());
    var seeds = [], buys = {};
    S.snap.plan.forEach(function (pl) {
      if (String(pl.annee) !== y || !int(pl.quantite)) return;
      var a = S.idx.articles[pl.article_id], p = a && S.idx.plantes[a.plante_id];
      if (!p) return;
      var mode = pl.mode || p.mode;
      if (mode === 'semis') seeds.push({ p: p, a: a, q: int(pl.quantite), g: num(p.grm_1000) ? int(pl.quantite) * num(p.grm_1000) / 1000 : null });
      if (mode === 'achat') {
        var f = p.fournisseur || 'Fournisseur ?';
        (buys[f] = buys[f] || []).push({ p: p, a: a, q: int(pl.quantite) });
      }
    });
    var h = '<div class="section-title"><h2>Graines à commander</h2><span class="badge grey">' + seeds.length + '</span></div>';
    h += seeds.length ? '<div class="card"><table class="t"><tr><th>Plante</th><th class="r">Plants</th><th class="r">Graines</th></tr>' + seeds.map(function (s) {
      return '<tr><td>' + plantName(s.p, s.a.format) + '</td><td class="r">' + fmtN(s.q) + '</td><td class="r"><b>' + (s.g === null ? '<span class="muted">? g</span>' : (Math.round(s.g * 10) / 10) + ' g') + '</b></td></tr>';
    }).join('') + '</table><p class="small muted">Calcul : plants × grammes pour 1000 plants (colonne grm_1000 de la feuille Plantes). Prévoyez une marge pour la levée.</p></div>' : '<div class="card muted small">Aucun semis dans le plan ' + y + '.</div>';
    h += '<div class="section-title"><h2>Jeunes plants à commander</h2></div>';
    var fs = Object.keys(buys);
    h += fs.length ? fs.map(function (f) {
      return '<div class="card"><h3>' + esc(f) + '</h3><table class="t">' + buys[f].map(function (b) {
        var m = String(b.p.plaque).match(/(\d+)/);
        var per = m && /PMP/i.test(b.p.plaque) ? int(m[1]) : 0;
        return '<tr><td>' + plantName(b.p, b.a.format) + '<div class="small muted">' + esc(b.p.plaque || '') + '</div></td><td class="r"><b>' + fmtN(b.q) + '</b>' +
          (per ? '<div class="small muted">' + Math.ceil(b.q / per) + ' plaque(s)</div>' : '') + '</td></tr>';
      }).join('') + '</table></div>';
    }).join('') : '<div class="card muted small">Aucun achat dans le plan ' + y + '.</div>';
    return h;
  }

  /* ------------------------------------------------------------ actions */
  function onAction(e) {
    var el = e.target.closest('[data-act]');
    if (!el) return;
    var act = el.getAttribute('data-act');
    var aid = el.getAttribute('data-aid');
    var lot = el.getAttribute('data-lot');
    switch (act) {
      case 'go': e.preventDefault(); closeAll(); if (el.getAttribute('data-sub')) S.sub.salesTab = el.getAttribute('data-sub'); go(el.getAttribute('data-v')); break;
      case 'article': openArticle(aid); break;
      case 'new-lot': closeAll(); formNewLot(aid); break;
      case 'new-sale': closeAll(); formSale(aid); break;
      case 'quick-loss': formQuickLoss(); break;
      case 'new-preco': formPreco(); break;
      case 'lot-loss': closeAll(); formLoss(lot); break;
      case 'lot-count': closeAll(); formCount(lot); break;
      case 'lot-pot': closeAll(); formPot(lot); break;
      case 'lot-move': closeAll(); formMove(lot); break;
      case 'lot-ready': closeAll(); submit('lot_move', { lot_id: lot, move: 'statut', statut: 'vendable' }, 'Lot passé en vendable'); break;
      case 'lot-unready': closeAll(); submit('lot_move', { lot_id: lot, move: 'statut', statut: 'en culture' }, 'Lot remis en culture'); break;
      case 'save-article':
        var sh = el.closest('.sheet');
        closeAll();
        submit('article_set', { article: { article_id: aid, seuil_alerte: val(sh, 'seuil'), zone: val(sh, 'azone'), emplacement: val(sh, 'aemp'),
          prix_particulier: val(sh, 'pp'), prix_pro: val(sh, 'ppro'), prix_revendeur: val(sh, 'prev') } }, 'Réglages enregistrés');
        break;
      case 'stab': S.sub.stockTab = el.getAttribute('data-t'); render(); break;
      case 'sfilter': S.sub.stockFilter = el.getAttribute('data-f'); S.sub.stockLimit = 60; render(); break;
      case 'more': S.sub.stockLimit = (S.sub.stockLimit || 60) + 100; render(); break;
      case 'pmore': S.sub.planLimit = (S.sub.planLimit || 60) + 100; render(); break;
      case 'zone-inv': S.sub.fieldZone = el.getAttribute('data-z'); go('field'); break;
      case 'saletab': S.sub.salesTab = el.getAttribute('data-t'); render(); break;
      case 'preco-deliver':
        var pc = S.snap.precommandes.filter(function (p) { return p.precommande_id === el.getAttribute('data-id'); })[0];
        formSale(pc.article_id, pc); break;
      case 'preco-cancel':
        submit('precommande_set', { precommande: { precommande_id: el.getAttribute('data-id'), statut: 'annulée' } }, 'Précommande annulée'); break;
      case 'inv-ok':
        var row = el.closest('.inv-row');
        var q = int($('[data-inv]', row).value);
        var l = S.idx.lots[lot];
        S.sub.counted = S.sub.counted || {};
        S.sub.counted[lot] = true;
        if (q !== int(l.quantite)) submit('lot_move', { lot_id: lot, move: 'inventaire', quantite: q }, 'Comptage enregistré');
        else { submit('lot_move', { lot_id: lot, move: 'inventaire', quantite: q }); toast('Quantité confirmée', 'ok'); }
        break;
      case 'cal-m': var m = (S.sub.calMonth || new Date().getMonth() + 1) + int(el.getAttribute('data-d')); S.sub.calMonth = m < 1 ? 12 : m > 12 ? 1 : m; render(); break;
      case 'cal-f': S.sub.calFilter = el.getAttribute('data-f'); render(); break;
      case 'task-do':
        var t = calendarTasks(0).filter(function (x) { return x.plan_id === el.getAttribute('data-plan'); })[0];
        if (t) { t.mode = el.getAttribute('data-mode') || t.mode; formNewLot(t.article_id, t); }
        break;
      case 'plan-y': S.sub.planYear = planYear() + int(el.getAttribute('data-d')); buildIndex(); render(); break;
      case 'ptab': S.sub.planTab = el.getAttribute('data-t'); render(); break;
      case 'pfilter': S.sub.planFilter = el.getAttribute('data-f'); S.sub.planLimit = 60; render(); break;
      case 'plan-detail': formPlanDetail(aid); break;
      case 'clear-rejected': S.rejected = []; persist(); render(); break;
      case 'logout': e.preventDefault(); logout(); break;
    }
  }
  function closeAll() { while (sheetStack.length) closeSheet(true); }

  /* ------------------------------------------------------------ connexion */
  function showSetup(msg) {
    var app = $('#app');
    var h = new URLSearchParams(location.hash.slice(1));
    app.innerHTML = '<div class="login"><div class="login-head">' + LOGO + '<div class="sub">Production · Stock · Ventes</div></div><div class="box">' +
      '<h2 style="font-size:1.1rem;margin-bottom:6px">Première installation</h2><p class="small muted" style="margin-top:0">Collez l\'adresse de l\'API et la clé fournies par l\'administrateur (menu « Appli vivaces » du Google Sheet).</p>' +
      (msg ? '<div class="banner err">' + esc(msg) + '</div>' : '') +
      '<div class="field"><label>Adresse de l\'API</label><input class="input" id="cfg-api" value="' + esc(h.get('api') || '') + '" placeholder="https://script.google.com/macros/s/…/exec"></div>' +
      '<div class="field"><label>Clé</label><input class="input" id="cfg-key" value="' + esc(h.get('k') || '') + '"></div>' +
      '<button class="btn block" id="cfg-ok">Continuer</button></div></div>';
    $('#cfg-ok').addEventListener('click', function () {
      var api = $('#cfg-api').value.trim(), key = $('#cfg-key').value.trim();
      if (!/^https:\/\//.test(api) || !key) return showSetup('Adresse (https://…) et clé requises.');
      S.cfg = { api: api, key: key };
      idb.set('cfg', S.cfg).then(showLogin);
    });
  }

  function showLogin(msg) {
    var app = $('#app');
    var users = (BASE && BASE.users) || [];
    var lastName = localStorage.getItem('lastUser') || '';
    app.innerHTML = '<div class="login"><div class="login-head">' + LOGO + '<div class="sub">Production · Stock · Ventes</div></div><div class="box">' +
      (msg ? '<div class="banner err">' + esc(msg) + '</div>' : '') +
      '<div class="field"><label>Qui êtes-vous ?</label>' + (users.length ? chips('nom', users, lastName) : '<input class="input" name="nom" value="' + esc(lastName) + '" placeholder="Prénom">') + '</div>' +
      '<label class="small muted" style="font-weight:650;text-transform:uppercase;letter-spacing:.03em">Code PIN</label>' +
      '<div class="pin-dots">' + [0, 1, 2, 3].map(function () { return '<span></span>'; }).join('') + '</div>' +
      '<div class="keypad">' + [1, 2, 3, 4, 5, 6, 7, 8, 9].map(function (n) { return '<button data-k="' + n + '">' + n + '</button>'; }).join('') +
      '<button class="fn" data-k="reset">Réglages</button><button data-k="0">0</button><button class="fn" data-k="del">⌫</button></div></div></div>';
    bindSteppers(app);
    var pin = '';
    var dots = $$('.pin-dots span', app);
    function upd() { dots.forEach(function (d, i) { d.classList.toggle('on', i < pin.length); }); }
    $('.keypad', app).addEventListener('click', function (e) {
      var b = e.target.closest('[data-k]');
      if (!b) return;
      var k = b.getAttribute('data-k');
      if (k === 'del') pin = pin.slice(0, -1);
      else if (k === 'reset') { idb.del('cfg').then(function () { S.cfg = null; showSetup(); }); return; }
      else if (pin.length < 4) pin += k;
      upd();
      if (pin.length === 4) tryLogin(val(app, 'nom'), pin, function (ok) { if (!ok) { pin = ''; upd(); } });
    });
  }

  function tryLogin(nom, pin, cb) {
    if (!nom) { toast('Choisissez votre nom', 'err'); return cb(false); }
    // hors ligne : on accepte l'utilisateur déjà connu sur cet appareil
    var known = S.knownUsers && S.knownUsers[nom.toLowerCase()];
    callApi({ action: 'bootstrap', user: nom, pin: pin }).then(function (r) {
      if (!r.ok) {
        if (r.code === 'KEY') { showSetup(r.error); return cb(false); }
        toast(r.error, 'err'); return cb(false);
      }
      S.user = { nom: r.user.nom, pin: pin, role: r.user.role };
      BASE = stripSnap(r);
      S.lastSync = new Date().toISOString();
      S.online = true;
      S.knownUsers = S.knownUsers || {};
      S.knownUsers[r.user.nom.toLowerCase()] = { pin: pin, role: r.user.role };
      localStorage.setItem('lastUser', r.user.nom);
      Promise.all([idb.set('snap', BASE), idb.set('user', S.user), idb.set('known', S.knownUsers), idb.set('lastSync', S.lastSync)]).then(startApp);
      cb(true);
    }).catch(function () {
      if (known && known.pin === pin && BASE) {
        S.user = { nom: nom, pin: pin, role: known.role };
        S.online = false;
        localStorage.setItem('lastUser', nom);
        idb.set('user', S.user).then(startApp);
        cb(true);
      } else if (pin.length >= 4) {
        toast('Pas de réseau : la première connexion doit se faire en ligne', 'err');
        cb(false);
      }
    });
  }

  function logout() {
    S.user = null;
    idb.del('user').then(function () { showLogin(); });
  }

  function startApp() {
    rebuild();
    var app = $('#app');
    app.innerHTML = '<header class="top">' + LOGO + '<div class="title"><small id="who"></small></div>' +
      '<button id="sync" class="sync-pill"></button></header><main id="main"></main>' +
      '<nav class="nav">' +
      [['home', 'Accueil', ICON.home], ['stock', 'Stock', ICON.stock], ['field', 'Terrain', ICON.field], ['cal', 'Calendrier', ICON.cal], ['plan', 'Plan', ICON.plan], ['sales', 'Sorties', ICON.sale]].map(function (x) {
        return '<button data-view="' + x[0] + '">' + x[2] + x[1] + '</button>';
      }).join('') + '</nav>';
    $('.nav').addEventListener('click', function (e) {
      var b = e.target.closest('[data-view]');
      if (b) go(b.getAttribute('data-view'));
    });
    $('#main').addEventListener('click', onAction);
    $('#sync').addEventListener('click', function () { toast('Synchronisation…'); sync(); });
    renderTop();
    render();
    sync();
  }

  /* ------------------------------------------------------------ démarrage */
  function boot() {
    var app = document.createElement('div');
    app.id = 'app';
    document.body.appendChild(app);
    var t = document.createElement('div');
    t.id = 'toast';
    t.className = 'toast';
    document.body.appendChild(t);

    window.addEventListener('online', function () { S.online = true; renderTop(); scheduleSync(500); });
    window.addEventListener('offline', function () { S.online = false; renderTop(); });
    document.addEventListener('visibilitychange', function () { if (!document.hidden) scheduleSync(300); });
    setInterval(function () { if (S.user && (S.queue.length || Date.now() - new Date(S.lastSync || 0).getTime() > 5 * 60000)) sync(); }, 60000);

    if ('serviceWorker' in navigator && CFG.api !== 'gas' && (location.protocol === 'https:' || location.hostname === 'localhost')) {
      navigator.serviceWorker.register('sw.js').catch(function (e) { console.warn('sw', e); });
    }
    if (navigator.storage && navigator.storage.persist) navigator.storage.persist();

    Promise.all([idb.get('cfg'), idb.get('user'), idb.get('snap'), idb.get('queue'), idb.get('rejected'), idb.get('lastSync'), idb.get('known')]).then(function (v) {
      S.cfg = v[0] || null;
      if (CFG.api === 'gas') S.cfg = { api: 'gas', key: CFG.key || (S.cfg && S.cfg.key) || new URLSearchParams(location.search).get('k') || '' };
      var h = new URLSearchParams(location.hash.slice(1));
      if (h.get('api') && h.get('k')) {
        S.cfg = { api: h.get('api'), key: h.get('k') };
        idb.set('cfg', S.cfg);
        history.replaceState(null, '', location.pathname);
      }
      S.user = v[1] || null;
      BASE = v[2] || null;
      S.queue = v[3] || [];
      S.rejected = v[4] || [];
      S.lastSync = v[5] || null;
      S.knownUsers = v[6] || {};
      if (!S.cfg || !S.cfg.key) return showSetup();
      if (!S.user || !BASE) return showLogin();
      startApp();
    }).catch(function (e) {
      app.innerHTML = '<div class="login"><div class="box">Le stockage de l\'appareil est indisponible (navigation privée ?). ' + esc(e && e.message) + '</div></div>';
    });
  }

  window.__vivaces = S; // aide au diagnostic
  boot();
})();
