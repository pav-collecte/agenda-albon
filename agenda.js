/* Agenda mairie — appli partagée des élus, adjoints et administratifs d'une commune.
   - Même code d'accès que la collecte ; le serveur vérifie le droit « agenda »
     coché dans la console, à chaque appel.
   - Rien n'est publié dans le dépôt GitHub (public) : les événements sont lus et
     écrits à la demande, via n8n (webhook pav-agenda), dans le classeur de la commune.
   - Dates en heure locale de la commune (Europe/Paris), sans fuseau :
     « 2026-12-03T18:30 » ou « 2026-12-03 » pour une journée entière.
   - Les répétitions sont stockées une fois (règle + exceptions) et déroulées ici.
   Contrat d'API : agenda-mairie/cahier-technique.md (projet « Services mairies »). */
(function () {
  "use strict";
  const $ = id => document.getElementById(id);
  const esc = t => String(t == null ? "" : t).replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
  const lire = k => { try { return localStorage.getItem(k); } catch { return null; } };
  const ecrire = (k, v) => { try { v == null ? localStorage.removeItem(k) : localStorage.setItem(k, v); } catch {} };

  let CONF = {}, CODE = "", SESSION = null, DEMO = false, HORS_LIGNE = false;
  let DATA = { evenements: [], etiquettes: [], groupes: [], utilisateurs: [], salles: [] };
  let VUE = lire("agenda-vue") || ""; // sinon : réglage de la commune (config.json), au démarrage
  const VUES = ["mois", "semaine", "jour", "liste"];
  /* Paramètres de la commune (config.json, généré par n8n depuis Agenda_Parametres,
     avec repli sur Agenda_Defauts du classeur commun). */
  const P = k => (CONF.agenda || {})[k];
  /* Qui crée, renomme et supprime les étiquettes : « tous » (défaut) ou « admin »
     (droit Agenda = admin dans la console). Le serveur applique la même règle :
     ici on évite seulement de proposer ce qui serait refusé. */
  const peutEtiquettes = () => P("etiquettes_creation") !== "admin" || !!(SESSION && SESSION.admin);
  let REF = new Date(); REF.setHours(12, 0, 0, 0);
  let VOIR = null;   // événement à ouvrir dès l'entrée (lien « #voir=… »)
  let FILTRE = new Set(); // étiquettes masquées
  let CHARGE = { du: "", au: "" };

  /* ── Dates ─────────────────────────────────────────────────────────────── */
  const p2 = n => String(n).padStart(2, "0");
  const iso = d => d.getFullYear() + "-" + p2(d.getMonth() + 1) + "-" + p2(d.getDate());
  const isoH = d => iso(d) + "T" + p2(d.getHours()) + ":" + p2(d.getMinutes());
  const versDate = s => { const m = String(s || "").match(/^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2}))?/); return m ? new Date(+m[1], +m[2] - 1, +m[3], +(m[4] || 0), +(m[5] || 0)) : null; };
  const ajJ = (d, n) => { const x = new Date(d); x.setDate(x.getDate() + n); return x; };
  const lundi = d => { const x = new Date(d); x.setHours(0, 0, 0, 0); x.setDate(x.getDate() - (x.getDay() + 6) % 7); return x; };
  const fr = (d, o) => d.toLocaleDateString("fr-FR", o);
  const heure = d => p2(d.getHours()) + ":" + p2(d.getMinutes());
  const AUJ = () => iso(new Date());
  const maj = t => t.charAt(0).toUpperCase() + t.slice(1);

  /* ── Répétitions ───────────────────────────────────────────────────────── */
  const REPET = [["aucune", "Ne se répète pas"], ["quotidien", "Chaque jour"], ["hebdo", "Chaque semaine"], ["bihebdo", "Toutes les deux semaines"], ["mensuel", "Chaque mois (même date)"], ["mensuel_jour", "Chaque mois (même jour de semaine)"], ["annuel", "Chaque année"]];
  const JOURS = ["dimanche", "lundi", "mardi", "mercredi", "jeudi", "vendredi", "samedi"];
  /* Rang du jour dans le mois : 1 à 4, ou -1 pour « le dernier » (5e occurrence). */
  const rang = d => { const n = Math.ceil(d.getDate() / 7); return n >= 5 ? -1 : n; };
  const libRang = d => { const n = rang(d); return (n === -1 ? "le dernier " : n === 1 ? "le 1er " : "le " + n + "e ") + JOURS[d.getDay()]; };
  /* Libellé d'une répétition, précisé avec la date de début (« chaque mois, le 1er jeudi »). */
  function libRepet(r, d) {
    if (!d) return (REPET.find(x => x[0] === r) || [r, r])[1];
    if (r === "hebdo") return "Chaque semaine, le " + JOURS[d.getDay()];
    if (r === "bihebdo") return "Toutes les deux semaines, le " + JOURS[d.getDay()];
    if (r === "mensuel") return "Chaque mois, le " + d.getDate();
    if (r === "mensuel_jour") return "Chaque mois, " + libRang(d);
    if (r === "annuel") return "Chaque année, le " + fr(d, { day: "numeric", month: "long" });
    return (REPET.find(x => x[0] === r) || [r, r])[1];
  }
  /* N-ième jour de semaine wd du mois (n = -1 : le dernier). */
  function nieme(an, mo, wd, n, h, mi) {
    an += Math.floor(mo / 12); mo = ((mo % 12) + 12) % 12; // mois au-delà de décembre
    if (n === -1) { const d = new Date(an, mo + 1, 0, h, mi); d.setDate(d.getDate() - (d.getDay() - wd + 7) % 7); return d; }
    const d = new Date(an, mo, 1, h, mi); d.setDate(1 + (wd - d.getDay() + 7) % 7 + 7 * (n - 1)); return d.getMonth() === mo ? d : null;
  }
  /* Occurrences d'un événement entre deux dates (incluses), au plus 1000. */
  function occurrences(e, du, au) {
    const s = versDate(e.debut), f = versDate(e.fin) || s; if (!s) return [];
    const duree = Math.max(0, f - s), r = e.repetition || "aucune";
    const fin = e.repetition_fin ? ajJ(versDate(e.repetition_fin), 1) : null;
    const exc = new Set(String(e.exceptions || "").split(",").map(x => x.trim()).filter(Boolean));
    const borneA = ajJ(versDate(au), 1), borneD = versDate(du);
    const res = [];
    const pousser = d => {
      const fd = new Date(d.getTime() + duree);
      if (d < borneA && (fd >= borneD || iso(d) >= du) && !exc.has(iso(d))) res.push({ e, debut: d, fin: fd, cle: e.id + "@" + iso(d) });
    };
    if (r === "aucune") { pousser(s); return res; }
    for (let i = 0; i < 1000; i++) {
      let d;
      if (r === "quotidien") d = ajJ(s, i);
      else if (r === "hebdo") d = ajJ(s, 7 * i);
      else if (r === "bihebdo") d = ajJ(s, 14 * i);
      else if (r === "mensuel" || r === "annuel") {
        d = new Date(s); const k = r === "mensuel" ? i : 12 * i;
        d.setDate(1); d.setMonth(d.getMonth() + k); d.setDate(s.getDate());
        if (d.getDate() !== s.getDate()) continue; // 31 d'un mois qui n'en a que 30 : pas d'occurrence
      } else if (r === "mensuel_jour") {
        d = nieme(s.getFullYear(), s.getMonth() + i, s.getDay(), rang(s), s.getHours(), s.getMinutes());
        if (!d) continue;
      } else break;
      if (d >= borneA || (fin && d >= fin)) break;
      pousser(d);
    }
    return res;
  }
  /* Jours couverts par une occurrence (un événement qui finit à minuit ne déborde pas). */
  function joursCouverts(o) {
    const j = [], d0 = new Date(o.debut); d0.setHours(0, 0, 0, 0);
    let fin = new Date(o.fin);
    if (o.e.journee !== "oui" && fin > o.debut && fin.getHours() === 0 && fin.getMinutes() === 0) fin = new Date(fin.getTime() - 1);
    for (let d = d0, n = 0; d <= fin && n < 62; d = ajJ(d, 1), n++) j.push(iso(d));
    return j.length ? j : [iso(o.debut)];
  }

  /* ── Serveur ───────────────────────────────────────────────────────────── */
  function endpoint() {
    const a = CONF.agenda || {}, d = CONF.depot || {};
    return a.endpoint || (d.endpoint ? String(d.endpoint).replace(/pav-photo(\/?)$/, "pav-agenda$1") : "");
  }
  async function api(action, donnees) {
    const corps = Object.assign({ action, code: CODE, commune: (CONF.commune && (CONF.commune.id || CONF.commune.nom)) || "" }, donnees || {});
    const panne = () => { const e = new Error("Réseau indisponible : réessaie dans un instant."); e.reseau = true; return e; };
    if (DEMO && window.__horsLigne) throw panne();   // essais hors ligne en démonstration
    if (DEMO) { const j = await window.PAV_AGENDA_DEMO(corps); if (!j || !j.ok) throw new Error((j && j.motif) || "Refusé."); return j; }
    const url = endpoint(); if (!url) throw new Error("Aucun serveur configuré pour l'agenda de cette commune.");
    // Réponse attendue au plus 20 s (90 s pour un fichier) : au-delà, réseau considéré comme absent.
    let r; const ab = new AbortController(), t0 = setTimeout(() => ab.abort(), action === "pj-ajouter" ? 90000 : 20000);
    try { r = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(corps), signal: ab.signal }); }
    catch { throw panne(); }
    finally { clearTimeout(t0); }
    const t = await r.text(); let j = null; try { j = JSON.parse(t); } catch {}
    if (r.status === 401 || r.status === 403) { const e = new Error((j && j.motif) || "Code refusé pour l'agenda."); e.refus = true; throw e; }
    if (!r.ok || !j) throw new Error(r.status >= 500 ? "Le serveur a rencontré une erreur : réessaie plus tard." : "Réponse inattendue du serveur (" + r.status + ").");
    if (!j.ok) { if (j.urgence && !DATA.urgence) { DATA.urgence = true; bandeauSecours(); } const e = new Error(j.motif || "Refusé."); e.urgence = !!j.urgence; throw e; }
    return j;
  }
  /* 🛡️ Secours (24/12, comme l'appli Salles) : bandeau du mode urgence ou de la copie hors ligne ; copie complète de l'agenda
     gardée sur l'appareil des administrateurs (rafraîchie au plus toutes les heures), effacée à la déconnexion. */
  function bandeauSecours(horsLigneDu) {
    let b = document.getElementById("secours-bandeau");
    const t = DATA && DATA.urgence ? "🚨 Mode urgence : l'agenda est en lecture seule (décidé par la mairie)." : HORS_LIGNE && horsLigneDu ? "📴 Hors ligne : agenda complet du " + fr(new Date(horsLigneDu), { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }) + " (copie de secours)." : "";
    if (!t) { if (b) b.remove(); return; }
    if (!b) { b = document.createElement("div"); b.id = "secours-bandeau"; b.setAttribute("role", "status"); document.body.prepend(b); }
    b.className = DATA && DATA.urgence ? "urg" : "hl"; b.textContent = t;
  }
  function copieSecours() {
    if (!SESSION || !SESSION.admin) return;
    const g = gardee("pav-agenda-secours"); if (g && Date.now() - Date.parse(g.quand) < 3600e3) return;
    api("lister", { du: "2000-01-01", au: "2100-12-31" }).then(j => { try { ecrire("pav-agenda-secours", JSON.stringify({ code: CODE, quand: new Date().toISOString(), data: { evenements: j.evenements || [], etiquettes: j.etiquettes || [], groupes: j.groupes || [], utilisateurs: j.utilisateurs || [], salles: j.salles || [] } })); } catch {} }).catch(() => {});
  }

  /* ── Hors ligne : événements créés, modifiés ou supprimés sans réseau, gardés sur l'appareil (IndexedDB)
     et envoyés dans l'ordre au retour du réseau. L'écran les montre aussitôt (badge « ⏳ en attente »). ── */
  const ATTENTE = (() => {
    let db = null, liste = [], enCours = false, lance = false;
    const ouvrir = () => db || (db = new Promise((ok, ko) => {
      const r = indexedDB.open("pav-agenda", 1);
      r.onupgradeneeded = () => r.result.createObjectStore("attente", { keyPath: "id" });
      r.onsuccess = () => ok(r.result); r.onerror = () => ko(r.error);
    }));
    const tx = async (mode, f) => { const d = await ouvrir(); return new Promise((ok, ko) => {
      const t = d.transaction("attente", mode); let res; const q = f(t.objectStore("attente")); if (q) q.onsuccess = () => { res = q.result; };
      t.oncomplete = () => ok(res); t.onerror = () => ko(t.error); }); };
    const tout = async () => { try { return ((await tx("readonly", s => s.getAll())) || []).filter(a => a.code === CODE).sort((a, b) => a.quand < b.quand ? -1 : 1); } catch { return []; } };
    const maintenant = () => new Date().toISOString();
    // Enregistrement : un nouvel événement reçoit un numéro provisoire (« att-… ») jusqu'à son envoi.
    async function enregistrer(ev) {
      const e = Object.assign({}, ev); if (!e.id) e.id = "att-" + Date.now().toString(36);
      const anc = liste.find(a => a.type === "enr" && a.ev.id === e.id);
      await tx("readwrite", s => s.put({ id: anc ? anc.id : "enr-" + e.id, type: "enr", code: CODE, quand: anc ? anc.quand : maintenant(), ev: Object.assign({}, e, { auteur: e.auteur || (SESSION && SESSION.id) || "" }) }));
      await appliquer(); return e;
    }
    async function supprimer(args) {
      const enr = liste.find(a => a.type === "enr" && a.ev.id === args.id);
      if (String(args.id).startsWith("att-") && enr) {   // jamais envoyé : on modifie ou retire l'attente, rien à demander au serveur
        if (args.date) { enr.ev.exceptions = [enr.ev.exceptions, args.date].filter(Boolean).join(","); await tx("readwrite", s => s.put(enr)); }
        else await tx("readwrite", s => s.delete(enr.id));
      } else await tx("readwrite", s => s.put({ id: "sup-" + args.id + (args.date ? "@" + args.date : ""), type: "sup", code: CODE, quand: maintenant(), args }));
      await appliquer();
    }
    // Ce qui attend remplace ce qui a été chargé, pour que l'écran montre ce qui a été fait.
    async function appliquer() {
      liste = await tout();
      for (const a of liste) {
        if (a.type === "enr") { const r = Object.assign({}, a.ev, { attente: true }), i = DATA.evenements.findIndex(x => x.id === r.id); if (i >= 0) DATA.evenements[i] = r; else DATA.evenements.push(r); }
        else { const e = DATA.evenements.find(x => x.id === a.args.id); if (e) { if (a.args.date) { if (!String(e.exceptions || "").split(",").includes(a.args.date)) e.exceptions = [e.exceptions, a.args.date].filter(Boolean).join(","); } else e.supprime = "oui"; } }
      }
      badge();
    }
    function badge() {
      const b = $("b-attente"); if (!b) return;
      b.hidden = !liste.length && !HORS_LIGNE;
      b.textContent = liste.length ? "⏳ " + liste.length + " en attente" + (HORS_LIGNE ? " · hors ligne" : "") : "📴 Hors ligne";
      b.classList.toggle("err", liste.some(a => a.erreur));
      b.title = liste.length ? "Enregistré sur cet appareil, pas encore envoyé : touche pour envoyer maintenant." : "Le serveur ne répond pas : tu peux continuer, l'envoi se fera au retour du réseau. Touche pour réessayer.";
    }
    async function synchroniser(auto) {
      if (enCours) return; enCours = true;
      let n = 0, err = "";
      const ids = {};   // numéro provisoire → numéro donné par le serveur
      try {
        for (const a of await tout()) {
          if (auto && a.erreur) continue;
          try {
            if (a.type === "enr") {
              const prov = String(a.ev.id).startsWith("att-") ? a.ev.id : "";
              const ev = Object.assign({}, a.ev, { id: prov ? "" : a.ev.id }); delete ev.attente;
              const j = await api("enregistrer", { evenement: ev });
              if (prov && j.evenement) { ids[prov] = j.evenement.id; DATA.evenements = DATA.evenements.filter(x => x.id !== prov); }
              if (j.evenement) { const i = DATA.evenements.findIndex(x => x.id === j.evenement.id); if (i >= 0) DATA.evenements[i] = j.evenement; else DATA.evenements.push(j.evenement); }
            } else await api("supprimer", Object.assign({}, a.args, { id: ids[a.args.id] || a.args.id }));
          } catch (e) { if (e.reseau) throw e; a.erreur = e.message; await tx("readwrite", s => s.put(a)); err = "Pas envoyé : " + e.message; continue; }
          await tx("readwrite", s => s.delete(a.id)); n++;
        }
        if (n) { HORS_LIGNE = false; marquerReseau(); }
      } catch (e) { if (e.reseau) { HORS_LIGNE = true; marquerReseau(); } else err = e.message; }
      enCours = false; await appliquer(); garderDonnees(); rendre();
      if (n) toast(n > 1 ? n + " modifications faites hors ligne sont envoyées." : "La modification faite hors ligne est envoyée.");
      if (err) toast(err);
    }
    function demarrer() {
      appliquer().then(() => { rendre(); if (liste.length && !HORS_LIGNE) synchroniser(true); });
      if (lance) return; lance = true;
      addEventListener("online", () => { if (SESSION) charger(true); synchroniser(true); });
      setInterval(() => { if (liste.length && !document.hidden && !HORS_LIGNE) synchroniser(true); }, 60000);
      // Hors ligne : nouvel essai toutes les 30 s ; dès que le serveur répond, l'agenda repasse en ligne de lui-même.
      setInterval(() => { if (HORS_LIGNE && !document.hidden && SESSION) charger(true); }, 30000);
      const b = $("b-attente"); if (b) b.onclick = () => { if (!liste.length) { toast("Nouvel essai…"); return charger(true); } liste.forEach(a => { delete a.erreur; }); Promise.all(liste.map(a => tx("readwrite", s => s.put(a)))).then(() => synchroniser(false)); };
    }
    return { enregistrer, supprimer, appliquer, synchroniser, demarrer, badge, enAttente: () => liste.length };
  })();
  function marquerReseau() { document.body.classList.toggle("hors-ligne", HORS_LIGNE); ATTENTE.badge(); }
  // Dernière session et dernières données de cet appareil : l'agenda s'ouvre aussitôt avec elles.
  const gardee = cle => { try { const v = JSON.parse(lire(cle) || "null"); return v && v.code === CODE ? v : null; } catch { return null; } };
  const garderDonnees = () => { if (CHARGE.du) ecrire("pav-agenda-donnees", JSON.stringify({ code: CODE, quand: new Date().toISOString(), du: CHARGE.du, au: CHARGE.au, data: Object.assign({}, DATA, { evenements: DATA.evenements.filter(e => !e.attente) }) })); };

  /* ── Code d'accès ──────────────────────────────────────────────────────── */
  function lireCodeAdresse() {
    try {
      const u = new URL(location.href), h = new URLSearchParams(u.hash.replace(/^#/, ""));
      // « #voir=ev:ID:AAAA-MM-JJ » : ouvrir directement un événement (lien de la console, RGPD).
      const v = h.get("voir"); if (v) { const [t, id, date] = v.split(":"); VOIR = { t, id, date }; h.delete("voir"); }
      const c = h.get("code") || u.searchParams.get("code");
      if (c) ecrire("pav-agenda-code", c.trim().toUpperCase());
      if (!c && !v) return;
      u.searchParams.delete("code"); h.delete("code");
      const reste = h.toString();
      history.replaceState(null, "", u.pathname + u.search + (reste ? "#" + reste : ""));
    } catch {}
  }
  /* iPhone : l'agenda posé sur l'écran d'accueil a son propre stockage et ne retrouve pas le code
     lu dans Safari. Safari reprend l'adresse affichée quand il n'y a pas de manifeste : on remet
     « #code=… » dans l'adresse et on retire le manifeste, pour que l'icône ouvre l'agenda connecté. */
  function iosEcranAccueil() {
    try {
      const ios = /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
      if (!ios || navigator.standalone === true || !CODE) return;
      const m = document.querySelector('link[rel="manifest"]'); if (m) m.remove();
      const u = new URL(location.href), h = new URLSearchParams(u.hash.replace(/^#/, ""));
      if (h.get("code") === CODE) return;
      h.set("code", CODE);
      history.replaceState(null, "", u.pathname + u.search + "#" + h.toString());
    } catch {}
  }
  function ecranCode(texte) {
    $("ecran-agenda").hidden = true; $("ecran-code").hidden = false; $("b-auj").hidden = true; $("b-creer").hidden = true; $("b-param").hidden = true;
    if (texte) $("code-texte").textContent = texte;
    $("code-in").value = ""; setTimeout(() => $("code-in").focus(), 50);
  }
  function ouvrirSession(j) {
    SESSION = { id: j.id, nom: j.nom || "", groupes: j.groupes || [], admin: !!j.admin };
    ecrire("pav-agenda-code", CODE); iosEcranAccueil();
    $("code-msg").textContent = "";
    $("ecran-code").hidden = true; $("ecran-agenda").hidden = false; $("b-auj").hidden = false; $("b-creer").hidden = false; $("b-param").hidden = false;
    $("t-qui").textContent = SESSION.id === "admin" ? "Connecté : administrateur commun (console)" : SESSION.nom ? "Connecté : " + SESSION.nom : "";
  }
  const garderSession = j => ecrire("pav-agenda-session", JSON.stringify({ code: CODE, id: j.id, nom: j.nom || "", groupes: j.groupes || [], admin: !!j.admin }));
  async function entrer(code) {
    CODE = String(code || "").trim().toUpperCase();
    if (!CODE) return ecranCode();
    $("code-msg").textContent = "Vérification…"; $("code-msg").className = "msg";
    const m = gardee("pav-agenda-session"), g = gardee("pav-agenda-donnees");
    if (m) {
      // Ouverture immédiate avec la dernière session et les dernières données de cet appareil ;
      // le code est vérifié et les événements rechargés en même temps, en arrière-plan.
      ouvrirSession(m);
      CHARGE = { du: "", au: "" };
      if (g) { DATA = g.data; await ATTENTE.appliquer(); rendre(); }
      const [s] = await Promise.allSettled([api("session"), charger(true)]);
      if (s.status === "fulfilled") { garderSession(s.value); if (s.value.nom !== m.nom || !!s.value.admin !== !!m.admin) ouvrirSession(s.value); }
      else if (s.reason && s.reason.refus) {
        ecrire("pav-agenda-code", null); ecrire("pav-agenda-session", null); CODE = ""; SESSION = null;
        ecranCode(); $("code-msg").textContent = s.reason.message; $("code-msg").className = "msg err"; return;
      } else if (s.reason && s.reason.reseau) { HORS_LIGNE = true; marquerReseau(); }
      ATTENTE.demarrer(); ouvrirVoir(); return;
    }
    try {
      const j = await api("session");
      garderSession(j); ouvrirSession(j);
      CHARGE = { du: "", au: "" };
      await charger(true); ATTENTE.demarrer(); ouvrirVoir();
    } catch (e) {
      if (e.refus) { ecrire("pav-agenda-code", null); CODE = ""; }
      ecranCode(); $("code-msg").textContent = e.message; $("code-msg").className = "msg err";
    }
  }

  /* Lien direct (console) : l'agenda s'ouvre sur le jour de l'événement, puis l'événement lui-même. */
  async function ouvrirVoir() {
    const v = VOIR; VOIR = null; if (!v || !SESSION || v.t !== "ev") return;
    try {
      if (/^\d{4}-\d{2}-\d{2}$/.test(v.date || "")) { REF = versDate(v.date); REF.setHours(12, 0, 0, 0); VUE = "jour"; await charger(true); }
      const b = [...document.querySelectorAll("#vue [data-occ]")].find(x => { const o = trouverOcc(x.dataset.occ); return o && o.e && o.e.id === v.id; });
      if (b) { const o = trouverOcc(b.dataset.occ); if (o) return detail(o); }
      toast("Événement introuvable ce jour-là (supprimé, ou privé ?).");
    } catch (e) { toast(e.message); }
  }

  /* ── Chargement ────────────────────────────────────────────────────────── */
  function plage() {
    if (VUE === "mois") { const d1 = new Date(REF.getFullYear(), REF.getMonth(), 1); const l = lundi(d1); return [l, ajJ(l, 41)]; }
    if (VUE === "semaine") { const l = lundi(REF); return [l, ajJ(l, 6)]; }
    if (VUE === "jour") { const d = new Date(REF); d.setHours(0, 0, 0, 0); return [d, d]; }
    const d = new Date(); d.setHours(0, 0, 0, 0); return [d, ajJ(d, 59)];
  }
  /* 🧹 Ménage des essais (administrateurs) : écran commun avec l'appli Salles, chargé à la demande (menage.js) */
  function ouvrirMenage() {
    const go = () => window.PavMenage.ouvrir({ type: "agenda", api, esc, ouvrirFen: () => { const f = fenetre(""); return { f, box: f.querySelector(".fen") }; }, apres: () => charger(true) });
    if (window.PavMenage) return go();
    const sc = document.createElement("script"); sc.src = "menage.js?v=" + encodeURIComponent(Date.now()); sc.onload = go; document.body.appendChild(sc);
  }
  async function fenetreSecours() {
    const f = fenetre(""), box = f.querySelector(".fen"), cc = !!(SESSION && (SESSION.codeCommun || SESSION.id === "admin"));
    let L = null, msg = "", cl = "", conf = "";
    const quand = t => fr(new Date(t), { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
    const dessiner = () => {
      const urg = !!DATA.urgence, sc = gardee("pav-agenda-secours");
      box.innerHTML = `<h2>🛡️ Secours de l'agenda</h2><p class="sous">Si l'agenda est piraté ou en panne : couper vite, consulter la copie, réparer.</p>`
        + `<div class="explic${urg ? " sec-urg" : ""}"><b>🚨 Mode urgence : ${urg ? "ACTIVÉ" : "désactivé"}</b><p class="petit">${urg ? "L'agenda est en lecture seule pour tout le monde." : "Met l'agenda en lecture seule pour tout le monde, le temps de comprendre ce qui se passe."}${cc ? "" : " Seul le code administrateur peut le lever."}</p>`
        + (urg ? (cc ? `<button type="button" class="btn${conf === "lever" ? " dang" : ""}" data-a="lever">${conf === "lever" ? "Confirmer : lever le mode urgence" : "✅ Lever le mode urgence"}</button>` : "")
          : `<button type="button" class="btn dang" data-a="urg">${conf === "urg" ? "Confirmer : tout passer en lecture seule" : "🚨 Activer le mode urgence"}</button>`) + `</div>`
        + `<div class="explic"><b>📴 Copie sur cet appareil</b><p class="petit">L'agenda complet est gardé sur cet appareil (administrateurs) et s'affiche si le serveur ne répond plus. Effacé quand on se déconnecte.</p><p class="petit">${sc ? "Copie du " + quand(sc.quand) + " : " + (sc.data.evenements || []).length + " événements." : "Pas encore de copie (elle se fait à l'ouverture de l'agenda)."}</p></div>`
        + `<p class="petit" style="margin:14px 0 4px"><b>💾 Sauvegardes de nuit</b> (Drive « PAV Agenda — … », 30 dernières)</p>`
        + (L ? (L.sauvegardes.length ? L.sauvegardes.map((x, i) => `<div class="sec-l"><span>${quand(x.le)}<small>${x.nb ? x.nb.evenements + " événements" : ""}</small></span>${cc ? `<button type="button" class="btn" data-rest="${i}">${conf === "r" + i ? "Confirmer la restauration" : "↩️ Restaurer"}</button>` : ""}</div>`).join("") : `<p class="petit">Aucune sauvegarde encore : la première se fait cette nuit (ou maintenant).</p>`) : `<p class="petit">⏳ Chargement…</p>`)
        + `<div class="actions" style="justify-content:flex-start"><button type="button" class="btn" data-a="sauver">💾 Sauvegarder maintenant</button></div>`
        + `<p class="petit" style="margin:14px 0 4px"><b>🖨️ Agenda papier</b> — chaque lundi, les 6 prochains mois en PDF, envoyés à l'adresse ci-dessous (copie sur le Drive)</p>`
        + `<label class="champ"><span>Adresse qui reçoit l'agenda papier</span><input type="email" id="sec-email" value="${esc((L && L.email) || "")}" placeholder="mairie@…"></label>`
        + (L ? L.papiers.slice(0, 4).map((x, i) => `<div class="sec-l"><span>${quand(x.le)}</span><button type="button" class="btn" data-pap="${i}">📄 voir</button></div>`).join("") : "")
        + `<div class="actions" style="justify-content:flex-start"><button type="button" class="btn" data-a="papier">🖨️ Éditer et envoyer maintenant</button></div>`
        + (cc ? "" : `<p class="petit">↩️ Restaurer une sauvegarde : réservé au code administrateur.</p>`)
        + `<div class="msg${cl ? " " + cl : ""}" aria-live="polite">${msg}</div><div class="actions"><button type="button" class="btn" data-a="x">Fermer</button></div>`;
      const qa = s => box.querySelector(s);
      qa('[data-a="x"]').onclick = f.fermer;
      const etat = async on => { try { await api("urgence", { actif: on }); DATA.urgence = on; conf = ""; bandeauSecours(); msg = on ? "🚨 Mode urgence activé : lecture seule pour tous." : "✅ Mode urgence levé."; cl = "bon"; } catch (e) { msg = esc(e.message); cl = "err"; } dessiner(); };
      const bu = qa('[data-a="urg"]'); if (bu) bu.onclick = () => conf === "urg" ? etat(true) : (conf = "urg", dessiner());
      const bl = qa('[data-a="lever"]'); if (bl) bl.onclick = () => conf === "lever" ? etat(false) : (conf = "lever", dessiner());
      const sauver = async () => { const j = await api("secours-nuit", {}); const p = j.pj || {}; await api("secours-noter", { sorte: "sauvegarde", drive: p.drive || "", sha: p.sha || "", nom: p.nom }); };
      qa('[data-a="sauver"]').onclick = async () => { msg = "⏳ Sauvegarde…"; cl = ""; dessiner(); try { await sauver(); L = await api("secours-liste", {}); msg = "✅ Sauvegarde faite sur le Drive."; cl = "bon"; } catch (e) { msg = esc(e.message); cl = "err"; } dessiner(); };
      qa('[data-a="papier"]').onclick = async () => { const em = qa("#sec-email").value.trim(); msg = "⏳ Agenda papier en préparation…"; cl = ""; dessiner();
        try { if (em !== ((L && L.email) || "")) await api("secours-email", { email: em });
          const j = await api("secours-papier", {}), p = j.pj || {}; const n = await api("secours-noter", { sorte: "papier", drive: p.drive || "", sha: p.sha || "", nom: p.nom });
          let env = ""; if (n.envoyer && p.drive) { const e = await api("secours-envoyer", { drive: p.drive }); env = e.envoye; }
          L = await api("secours-liste", {}); msg = "✅ Agenda papier de " + j.nb + " événement" + (j.nb > 1 ? "s" : "") + " rangé sur le Drive" + (env ? " et envoyé à " + esc(env) : " (pas d'e-mail : indiquez l'adresse)") + "."; cl = "bon"; } catch (e) { msg = esc(e.message); cl = "err"; } dessiner(); };
      const lireFichier = async x => { const j = await api("secours-lire", x.drive ? { drive: x.drive } : { sha: x.sha }); return Uint8Array.from(atob(j.contenu64), c => c.charCodeAt(0)); };
      box.querySelectorAll("[data-pap]").forEach(b => b.onclick = async () => { try { const oct = await lireFichier(L.papiers[+b.dataset.pap]); window.open(URL.createObjectURL(new Blob([oct], { type: "application/pdf" })), "_blank"); } catch (e) { toast(e.message); } });
      box.querySelectorAll("[data-rest]").forEach(b => b.onclick = async () => { const i = +b.dataset.rest, x = L.sauvegardes[i];
        if (conf !== "r" + i) { conf = "r" + i; msg = "Restaurer remet les événements, étiquettes, groupes et salles tels qu'ils étaient le " + quand(x.le) + ". L'état actuel est d'abord sauvegardé. Touchez de nouveau pour confirmer."; cl = "err"; return dessiner(); }
        msg = "⏳ Restauration…"; cl = ""; dessiner();
        try { const cliche = JSON.parse(new TextDecoder().decode(await lireFichier(x))); await sauver(); const r = await api("secours-restaurer", { cliche });
          msg = "✅ Restauré au " + quand(x.le) + " : " + ((r.bilan || {}).Agenda_Evenements || 0) + " événements. Rechargement…"; cl = "bon"; conf = ""; dessiner(); setTimeout(() => location.reload(), 2500);
        } catch (e) { conf = ""; msg = esc(e.message); cl = "err"; dessiner(); } });
    };
    dessiner();
    try { L = await api("secours-liste", {}); if (typeof L.urgence === "boolean") { DATA.urgence = L.urgence; bandeauSecours(); } } catch (e) { msg = esc(e.message); cl = "err"; }
    dessiner();
  }
  async function charger(force) {
    const [a, b] = plage(), auj = new Date();
    let du = iso(ajJ(a, -31)), au = iso(ajJ(b, 31));
    /* Vue mois : la liste « Prochains événements » a besoin des 30 jours qui viennent, quel que soit le mois affiché. */
    if (VUE === "mois") { if (iso(auj) < du) du = iso(auj); if (iso(ajJ(auj, 31)) > au) au = iso(ajJ(auj, 31)); }
    rendre(); // affichage immédiat avec ce qu'on a
    if (!force && CHARGE.du && du >= CHARGE.du && au <= CHARGE.au) return;
    try {
      const j = await api("lister", { du, au });
      DATA = { evenements: j.evenements || [], etiquettes: j.etiquettes || [], groupes: j.groupes || [], utilisateurs: j.utilisateurs || [], salles: j.salles || [], urgence: !!j.urgence };
      if (SESSION) SESSION.codeCommun = !!j.codeCommun;
      CHARGE = { du, au }; garderDonnees(); bandeauSecours(); setTimeout(copieSecours, 1500);
      if (HORS_LIGNE) { HORS_LIGNE = false; marquerReseau(); if (ATTENTE.enAttente()) setTimeout(() => ATTENTE.synchroniser(true), 0); }
      await ATTENTE.appliquer();   // ce qui attend l'envoi reste visible
      rendre();
    } catch (e) {
      if (e.refus) return ecranCode(e.message);
      if (e.reseau) {   // sans réseau : on garde l'affichage (dernières données de l'appareil), sans message à chaque essai
        const avant = HORS_LIGNE; HORS_LIGNE = true; marquerReseau();
        const g = gardee("pav-agenda-donnees"), sc = gardee("pav-agenda-secours");
        if (sc && (!g || sc.quand > g.quand || !DATA.evenements.length)) { DATA = sc.data; CHARGE = { du: "2000-01-01", au: "2100-12-31" }; await ATTENTE.appliquer(); rendre(); bandeauSecours(sc.quand); }
        else if (g && !DATA.evenements.length) { DATA = g.data; CHARGE = { du: g.du, au: g.au }; await ATTENTE.appliquer(); rendre(); }
        if (!avant) toast("Hors ligne : agenda du " + fr(new Date((g || {}).quand || Date.now()), { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }) + ". Tes modifications partiront au retour du réseau.");
        return;
      }
      toast(e.message);
    }
  }

  /* ── Rendu ─────────────────────────────────────────────────────────────── */
  const etq = id => DATA.etiquettes.find(t => t.id === id);
  const idsEtq = e => String(e.etiquettes || "").split(",").map(x => x.trim()).filter(Boolean);
  const couleur = e => { const t = idsEtq(e).map(etq).find(Boolean); return t ? t.couleur : "var(--brand)"; };
  const nomUtil = id => { if (id === "admin") return "Administrateur"; const u = DATA.utilisateurs.find(x => x.id === id); return u ? u.nom : id; };
  function visibles(du, au) {
    const l = [];
    DATA.evenements.forEach(e => {
      if (e.supprime === "oui") return;
      const ids = idsEtq(e);
      if (ids.length && ids.every(i => FILTRE.has(i))) return;
      occurrences(e, du, au).forEach(o => l.push(o));
    });
    return l.sort((x, y) => (x.e.journee === "oui" ? 0 : 1) - (y.e.journee === "oui" ? 0 : 1) || x.debut - y.debut);
  }
  function parJour(occ) {
    const m = new Map();
    occ.forEach(o => joursCouverts(o).forEach(j => { if (!m.has(j)) m.set(j, []); m.get(j).push(o); }));
    return m;
  }
  function libHoraire(o, jour) {
    if (o.e.journee === "oui") return "Journée";
    const dj = iso(o.debut), fj = iso(o.fin);
    if (dj === fj) return heure(o.debut) + "–" + heure(o.fin);
    if (jour === dj) return "dès " + heure(o.debut);
    if (jour === fj) return "→ " + heure(o.fin);
    return "Journée";
  }
  function rendreFiltres() {
    const b = $("filtres");
    if (!DATA.etiquettes.length) { b.innerHTML = ""; return; }
    b.innerHTML = '<span class="eyebrow">Étiquettes</span>' + DATA.etiquettes.map(t =>
      `<button type="button" class="chip ${FILTRE.has(t.id) ? "off" : ""}" data-filtre="${esc(t.id)}" aria-pressed="${!FILTRE.has(t.id)}" title="Afficher ou masquer"><i style="background:${esc(t.couleur)}"></i>${esc(t.nom)}</button>`).join("");
  }
  function ligne(o, jour) {
    const e = o.e, tags = idsEtq(e).map(etq).filter(Boolean);
    return `<button type="button" class="ligne" data-occ="${esc(o.cle)}" style="--c:${esc(couleur(e))}">`
      + `<span class="h">${esc(libHoraire(o, jour))}</span><span class="c"><b>${esc(e.titre)}${e.repetition && e.repetition !== "aucune" ? " ↻" : ""}${pjListe(e).length ? ' <span class="pj-ind" title="Pièces jointes">📎</span>' : ""}${e.lien ? ' <span class="pj-ind" title="Lien">🔗</span>' : ""}${e.prive === "oui" ? ' <span class="pj-ind" title="Privé">🔒</span>' : ""}</b>`
      + (e.lieu ? `<small>📍 ${esc(e.lieu)}</small>` : "")
      + (e.auteur ? `<small class="par">par ${esc(nomUtil(e.auteur))}</small>` : "")
      + (tags.length ? `<span class="tags">${tags.map(t => `<span class="chip"><i style="background:${esc(t.couleur)}"></i>${esc(t.nom)}</span>`).join("")}</span>` : "")
      + `</span></button>`;
  }
  function blocJour(d, liste) {
    const j = iso(d), l = liste || [];
    const t = fr(d, { weekday: "long", day: "numeric", month: "long" });
    return `<div class="jour${j === AUJ() ? " auj" : ""}" data-jour="${j}"><div class="jour-t"><b>${esc(t.charAt(0).toUpperCase() + t.slice(1))}</b>`
      + `<button type="button" class="btn" data-ajout="${j}">+ Ajouter</button></div>`
      + (l.length ? l.map(o => ligne(o, j)).join("") : '<p class="vide">—</p>') + `</div>`;
  }
  /* Sous la vue mois : les prochains événements (à partir de maintenant, 30 jours, 8 au plus), comme dans la console. */
  function prochains() {
    const maint = new Date(), occ = visibles(iso(maint), iso(ajJ(maint, 30)))
      .filter(o => (o.e.journee === "oui" ? iso(o.fin) >= iso(maint) : o.fin >= maint))
      .sort((x, y) => x.debut - y.debut).slice(0, 8);
    const quand = o => { const d = fr(o.debut, { weekday: "short", day: "numeric", month: "short" }); return maj(d) + (o.e.journee === "oui" ? "" : " · " + heure(o.debut)); };
    return `<section class="jour prochains"><div class="jour-t"><b>Prochains événements</b><button type="button" class="btn" data-vueliste="1">Tout voir</button></div>`
      + (occ.length ? occ.map(o => ligne(o, iso(o.debut)).replace(/<span class="h">[^<]*<\/span>/, `<span class="h">${esc(quand(o))}</span>`)).join("")
        : '<p class="vide">Rien de prévu dans les 30 prochains jours.</p>') + `</section>`;
  }
  function rendre() {
    document.querySelectorAll(".vues button").forEach(b => b.classList.toggle("on", b.dataset.vue === VUE));
    rendreFiltres();
    const [a, b] = plage(), occ = visibles(iso(a), iso(b)), pj = parJour(occ), v = $("vue");
    if (VUE === "mois") {
      $("periode").textContent = maj(fr(REF, { month: "long", year: "numeric" }));
      let h = ["Lun", "Mar", "Mer", "Jeu", "Ven", "Sam", "Dim"].map(x => `<div class="jt eyebrow">${x}</div>`).join("");
      for (let i = 0; i < 42; i++) {
        const d = ajJ(a, i), j = iso(d), l = pj.get(j) || [], hors = d.getMonth() !== REF.getMonth();
        if (i === 35 && hors) break; // 6e ligne entièrement hors du mois : inutile
        h += `<div class="j${hors ? " hors" : ""}${j === AUJ() ? " auj" : ""}" data-jourmois="${j}"><span class="n">${d.getDate()}</span>`
          + l.slice(0, 3).map(o => `<button type="button" class="ev" data-occ="${esc(o.cle)}" style="--c:${esc(couleur(o.e))}" title="${esc(o.e.titre + (o.e.auteur ? " — par " + nomUtil(o.e.auteur) : ""))}">${o.e.journee === "oui" || iso(o.debut) !== j ? "" : `<b>${heure(o.debut)}</b>`}${esc(o.e.titre)}</button>`).join("")
          + (l.length > 3 ? `<span class="plus">+${l.length - 3}</span>` : "") + `</div>`;
      }
      v.innerHTML = `<div class="mois">${h}</div>` + prochains();
    } else if (VUE === "semaine") {
      $("periode").textContent = "Semaine du " + fr(a, { day: "numeric", month: "long" });
      let h = ""; for (let i = 0; i < 7; i++) { const d = ajJ(a, i); h += blocJour(d, pj.get(iso(d))); }
      v.innerHTML = `<div class="jours sem">${h}</div>`;
    } else if (VUE === "jour") {
      $("periode").textContent = maj(fr(a, { weekday: "long", day: "numeric", month: "long", year: "numeric" }));
      v.innerHTML = `<div class="jours">${blocJour(a, pj.get(iso(a)))}</div>`;
    } else {
      $("periode").textContent = "À venir";
      const jours = [...pj.keys()].filter(j => j >= iso(a) && j <= iso(b)).sort();
      v.innerHTML = jours.length ? `<div class="jours">${jours.map(j => blocJour(versDate(j), pj.get(j))).join("")}</div>`
        : '<div class="jour"><p class="vide">Rien de prévu dans les 60 prochains jours.</p></div>';
    }
  }
  function trouverOcc(cle) {
    const [id, j] = String(cle).split("@"), e = DATA.evenements.find(x => x.id === id); if (!e) return null;
    return occurrences(e, j, j).find(o => iso(o.debut) === j) || null;
  }

  /* ── Fenêtres ──────────────────────────────────────────────────────────── */
  /* Texte avec adresses web cliquables (échappé d'abord, puis liens https://, www., e-mails). */
  function avecLiens(t) {
    return esc(t).replace(/(https?:\/\/[^\s<]+[^\s<.,;:!?)\]'"])|(\bwww\.[^\s<]+[^\s<.,;:!?)\]'"])|([\w.+-]+@[\w-]+\.[\w.-]+\w)/g, (m, u, w, mail) =>
      mail ? `<a href="mailto:${mail}">${mail}</a>` : `<a href="${u || "https://" + w}" target="_blank" rel="noopener">${m}</a>`);
  }
  const libLien = u => { try { const x = new URL(u); return /meet\.google|zoom\.us|teams\.(microsoft|live)|webex|jitsi|whereby/i.test(x.hostname) ? "🎥 Rejoindre la visio" : "🔗 " + x.hostname.replace(/^www\./, ""); } catch { return "🔗 Ouvrir le lien"; } };

  /* ── Pièces jointes ─────────────────────────────────────────────────────── */
  const PJ_EXT = ["jpg", "jpeg", "png", "gif", "webp", "heic", "pdf", "doc", "docx", "odt", "rtf", "txt", "xls", "xlsx", "ods", "csv", "ppt", "pptx", "odp"];
  const PJ_ACCEPT = "image/*,.pdf,.doc,.docx,.odt,.rtf,.txt,.xls,.xlsx,.ods,.csv,.ppt,.pptx,.odp";
  const PJ_MAX = 8 * 1024 * 1024;
  function pjListe(e) { try { const a = JSON.parse((e && e.pj) || "[]"); return Array.isArray(a) ? a : []; } catch { return []; } }
  const pjIcone = p => /^image\//.test(p.type || "") || /\.(jpe?g|png|gif|webp|heic)$/i.test(p.nom) ? "🖼️" : /\.pdf$/i.test(p.nom) ? "📄" : /\.(xls|xlsx|ods|csv)$/i.test(p.nom) ? "📊" : "📝";
  const pjTaille = n => !n ? "" : n < 1024 * 1024 ? Math.max(1, Math.round(n / 1024)) + " Ko" : (n / 1048576).toFixed(1).replace(".", ",") + " Mo";
  const lireBase64 = fichier => new Promise((ok, ko) => { const r = new FileReader(); r.onload = () => ok(String(r.result).replace(/^data:[^,]*,/, "")); r.onerror = () => ko(new Error("Lecture du fichier impossible.")); r.readAsDataURL(fichier); });
  /* Photo lourde : réduite (2000 px, JPEG) avant l'envoi, pour aller vite même en 4G. */
  async function preparerPj(f) {
    if (!/^image\/(jpeg|png|webp)$/.test(f.type) || f.size < 1.5 * 1024 * 1024) return { nom: f.name, type: f.type || "", contenu64: await lireBase64(f) };
    try {
      const img = await new Promise((ok, ko) => { const i = new Image(); i.onload = () => ok(i); i.onerror = ko; i.src = URL.createObjectURL(f); });
      const k = Math.min(1, 2000 / Math.max(img.width, img.height)), c = document.createElement("canvas");
      c.width = Math.round(img.width * k); c.height = Math.round(img.height * k); c.getContext("2d").drawImage(img, 0, 0, c.width, c.height);
      const b64 = c.toDataURL("image/jpeg", 0.85).replace(/^data:[^,]*,/, "");
      return { nom: f.name.replace(/\.[^.]+$/, "") + ".jpg", type: "image/jpeg", contenu64: b64 };
    } catch { return { nom: f.name, type: f.type, contenu64: await lireBase64(f) }; }
  }
  async function ouvrirPj(e, p) {
    const j = await api("pj-lire", { evenement: e.id, pj: p.id });
    const bin = atob(j.contenu64), oct = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) oct[i] = bin.charCodeAt(i);
    const type = j.type || p.type || "application/octet-stream";
    afficherPj(p, URL.createObjectURL(new Blob([oct], { type })), type, true);
  }
  /* Aperçu d'une pièce jointe : image affichée, PDF intégré quand le navigateur sait l'afficher ; Ouvrir / Télécharger. */
  function afficherPj(p, url, type, liberer) {
    const image = /^image\//.test(type) && !/heic/i.test(type), pdf = /pdf/i.test(type) || /\.pdf$/i.test(p.nom);
    const grandEcran = window.matchMedia("(min-width: 700px)").matches;
    const f = fenetre(`<h2 style="word-break:break-word">${pjIcone(p)} ${esc(p.nom)}</h2>`
      + (image ? `<img src="${url}" alt="" style="max-width:100%;max-height:60vh;display:block;margin:8px auto;border-radius:8px">`
        : pdf && grandEcran ? `<iframe src="${url}" title="${esc(p.nom)}" style="width:100%;height:60vh;border:1px solid var(--line);border-radius:8px;margin:8px 0"></iframe>`
        : `<p class="sous">${esc(pjTaille(p.taille))}${pdf ? " · touchez « Ouvrir » pour lire le PDF" : ""}</p>`)
      + `<div class="actions"><button type="button" class="btn" data-a="fermer">Fermer</button>`
      + `<a class="btn" href="${url}" download="${esc(p.nom)}">⬇️ Télécharger</a>`
      + `<a class="btn prim" href="${url}" target="_blank" rel="noopener">Ouvrir</a></div>`);
    f.querySelector('[data-a="fermer"]').onclick = () => { f.fermer(); if (liberer) setTimeout(() => URL.revokeObjectURL(url), 60000); };
  }
  function fenetre(html) {
    const f = document.createElement("div"); f.className = "fond";
    f.innerHTML = `<div class="fen" role="dialog" aria-modal="true">${html}</div>`;
    document.body.appendChild(f);
    const fermer = () => { f.remove(); document.removeEventListener("keydown", k); };
    const k = e => { if (e.key === "Escape") fermer(); };
    f.addEventListener("mousedown", e => { if (e.target === f) fermer(); });
    document.addEventListener("keydown", k);
    f.fermer = fermer; return f;
  }
  function toast(t) {
    const x = document.createElement("div"); x.className = "toast"; x.textContent = t; document.body.appendChild(x);
    setTimeout(() => x.remove(), 3500);
  }
  const LIB_REP = Object.fromEntries(REPET);

  /* Supprimer : le créateur de l'événement, un administrateur de l'agenda ou le code administrateur commun (le serveur vérifie aussi). */
  const peutSupprimer = e => !!(SESSION && (SESSION.admin || e.auteur === SESSION.id));
  function detail(o) {
    const e = o.e, tags = idsEtq(e).map(etq).filter(Boolean);
    const quand = e.journee === "oui"
      ? (iso(o.debut) === iso(o.fin) ? fr(o.debut, { weekday: "long", day: "numeric", month: "long", year: "numeric" }) : "Du " + fr(o.debut, { day: "numeric", month: "long" }) + " au " + fr(o.fin, { day: "numeric", month: "long", year: "numeric" }))
      : (iso(o.debut) === iso(o.fin) ? fr(o.debut, { weekday: "long", day: "numeric", month: "long" }) + ", " + heure(o.debut) + "–" + heure(o.fin)
        : "Du " + fr(o.debut, { day: "numeric", month: "long" }) + " " + heure(o.debut) + " au " + fr(o.fin, { day: "numeric", month: "long" }) + " " + heure(o.fin));
    const grp = String(e.groupes || "").split(",").filter(Boolean).map(g => (DATA.groupes.find(x => x.id === g) || {}).nom || g);
    const part = String(e.participants || "").split(",").filter(Boolean).map(nomUtil);
    const serie = e.repetition && e.repetition !== "aucune";
    const f = fenetre(`<div class="detail"><h2>${e.prive === "oui" ? '<span title="Privé">🔒 </span>' : ""}${esc(e.titre)}</h2><p class="sous">${esc(quand)}</p>`
      + (e.prive === "oui" ? `<p class="prive-note">Événement privé : visible seulement par ${esc(nomUtil(e.auteur) || "son créateur")}${part.length ? " et les participants" : ""}.</p>` : "")
      + (e.lien ? `<p><a class="btn lien-ev" href="${esc(e.lien)}" target="_blank" rel="noopener">${esc(libLien(e.lien))}</a></p>` : "")
      + (serie ? `<p><span class="k">Répétition :</span> ${esc(libRepet(e.repetition, versDate(e.debut)))}${e.repetition_fin ? " jusqu'au " + esc(fr(versDate(e.repetition_fin), { day: "numeric", month: "long", year: "numeric" })) : ""}</p>` : "")
      + (e.lieu ? `<p><span class="k">Lieu :</span> ${avecLiens(e.lieu)}</p>` : "")
      + (part.length ? `<p><span class="k">Participants :</span> ${esc(part.join(", "))}</p>` : "")
      + (e.prive !== "oui" && DATA.groupes.length > 1 && grp.length ? `<p><span class="k">Visible par :</span> ${esc(grp.join(", "))}</p>` : "")
      + (tags.length ? `<div class="choix" style="margin:8px 0">${tags.map(t => `<span class="chip"><i style="background:${esc(t.couleur)}"></i>${esc(t.nom)}</span>`).join("")}</div>` : "")
      + (e.description ? `<p class="notes" style="white-space:pre-wrap;margin-top:10px">${avecLiens(e.description)}</p>` : "")
      + (pjListe(e).length ? `<div class="pj-l"><span class="k">Pièces jointes :</span>${pjListe(e).map(p => `<button type="button" class="pj" data-pj="${esc(p.id)}"><span>${pjIcone(p)} ${esc(p.nom)}</span><small>${esc(pjTaille(p.taille))}</small></button>`).join("")}</div>` : "")
      + `<details class="ajout-agenda"><summary>📅 Ajouter à mon agenda personnel</summary><div class="aj-b">`
      + `<a class="btn" href="${esc(lienGoogle(e, o))}" target="_blank" rel="noopener"><b class="g">G</b> Google Agenda</a>`
      + `<a class="btn" href="${esc(lienOutlook(e, o, "live"))}" target="_blank" rel="noopener"><b class="o">O</b> Outlook.com</a>`
      + `<a class="btn" href="${esc(lienOutlook(e, o, "office"))}" target="_blank" rel="noopener"><b class="o">O</b> Outlook Microsoft 365</a>`
      + `<a class="btn" href="#" data-a="ics1"><b class="i">📅</b> iPhone, Mac, autre (.ics)</a></div>`
      + (serie ? `<span class="k" style="font-size:.78rem">Google et le fichier .ics ajoutent toute la série ; Outlook ajoute seulement cette date.</span>` : "") + `</details>`
      + `<p class="par-detail">Créé par ${esc(nomUtil(e.auteur) || "—")}${e.cree_le ? " le " + esc(fr(new Date(e.cree_le), { day: "numeric", month: "long", year: "numeric" })) : ""}${e.modifie_par && (e.modifie_par !== e.auteur || (e.modifie_le && e.modifie_le !== e.cree_le)) ? " · modifié par " + esc(nomUtil(e.modifie_par)) + (e.modifie_le ? " le " + esc(fr(new Date(e.modifie_le), { day: "numeric", month: "long" })) : "") : ""}</p>`
      + `<div class="msg" aria-live="polite"></div>`
      + `<div class="actions"><button type="button" class="btn" data-a="fermer">Fermer</button>${peutSupprimer(e) ? `<button type="button" class="btn dang" data-a="suppr">Supprimer</button>` : ""}<button type="button" class="btn" data-a="depl">📅 Déplacer</button><button type="button" class="btn prim" data-a="modif">${serie ? "Modifier la série" : "Modifier"}</button></div></div>`);
    const box = f.querySelector(".fen"), dire = (t, c) => { const m = box.querySelector(".msg"); m.textContent = t; m.className = "msg " + (c || ""); };
    box.querySelector('[data-a="fermer"]').onclick = f.fermer;
    box.querySelector('[data-a="ics1"]').onclick = ev => { ev.preventDefault(); fichierIcs([e], String(e.titre || "evenement")); };
    box.querySelector('[data-a="modif"]').onclick = () => { f.fermer(); formulaire(e); };
    box.querySelector('[data-a="depl"]').onclick = () => { f.fermer(); deplacer(o); };
    box.querySelectorAll("[data-pj]").forEach(b => b.onclick = async () => {
      const p = pjListe(e).find(x => x.id === b.dataset.pj); if (!p) return;
      b.disabled = true; dire("Ouverture de « " + p.nom + " »…");
      try { await ouvrirPj(e, p); dire(""); } catch (er) { dire(er.message, "err"); }
      b.disabled = false;
    });
    if (box.querySelector('[data-a="suppr"]')) box.querySelector('[data-a="suppr"]').onclick = () => {
      const act = box.querySelector(".actions");
      act.innerHTML = serie
        ? `<button type="button" class="btn" data-s="non">Annuler</button><button type="button" class="btn dang" data-s="une">Seulement le ${esc(fr(o.debut, { day: "numeric", month: "long" }))}</button><button type="button" class="btn dang" data-s="tout">Toute la série</button>`
        : `<button type="button" class="btn" data-s="non">Annuler</button><button type="button" class="btn dang" data-s="tout">Oui, supprimer</button>`;
      dire(serie ? "Supprimer cette occurrence, ou toute la série ?" : "Supprimer cet événement pour tout le monde ?");
      act.querySelectorAll("[data-s]").forEach(b => b.onclick = async () => {
        if (b.dataset.s === "non") { f.fermer(); detail(o); return; }
        act.querySelectorAll("button").forEach(x => x.disabled = true); dire("Suppression…");
        const args = b.dataset.s === "une" ? { id: e.id, date: iso(o.debut) } : { id: e.id };
        const local = async () => { await ATTENTE.supprimer(args); garderDonnees(); f.fermer(); rendre(); toast("Supprimé sur l'appareil : envoi dès que le réseau revient."); };
        try {
          if (HORS_LIGNE || String(e.id).startsWith("att-")) return await local();
          /* La liste a pu être rechargée pendant que la fiche était ouverte (relecture en arrière-plan) : on marque l'événement
             dans la liste actuelle, retrouvé par son numéro, et pas seulement dans la copie affichée (20/12 : il restait visible). */
          const marquer = () => [e].concat(DATA.evenements.filter(x => x.id === e.id && x !== e)).forEach(x => {
            if (b.dataset.s === "une") { if (!String(x.exceptions || "").split(",").includes(iso(o.debut))) x.exceptions = [x.exceptions, iso(o.debut)].filter(Boolean).join(","); }
            else x.supprime = "oui";
          });
          try { await api("supprimer", args); }
          catch (er) { if (er.reseau || !/introuvable/i.test(er.message || "")) throw er; }   // déjà supprimé ailleurs : on le retire de l'écran
          marquer();
          garderDonnees(); f.fermer(); rendre(); toast("Supprimé.");
        } catch (er) { if (er.reseau) { HORS_LIGNE = true; marquerReseau(); return local(); } dire(er.message, "err"); act.querySelectorAll("button").forEach(x => x.disabled = false); }
      });
    };
  }

  /* 📅 Déplacer un rendez-vous (26/12, demande de Laurent : erreur de date, report…) : nouveau jour et nouvelle heure, même durée.
     L'ancienne date et le motif sont notés à la fin de la description (historique visible par tous). Série : seulement cette date
     (copie à la nouvelle date + date retirée de la série) ou toute la série (décalée d'autant). */
  function deplacer(o) {
    const e = o.e, serie = e.repetition && e.repetition !== "aucune", jour = e.journee === "oui";
    const duree = Math.max(0, o.fin - o.debut), avantTxt = jour ? fr(o.debut, { weekday: "long", day: "numeric", month: "long", year: "numeric" }) : fr(o.debut, { weekday: "long", day: "numeric", month: "long", year: "numeric" }) + ", " + heure(o.debut) + "–" + heure(o.fin);
    let quoi = "une";
    const f = fenetre(`<h2>📅 Déplacer le rendez-vous</h2><p class="sous">${esc(e.titre)} · actuellement ${esc(avantTxt)}</p>`
      + (serie ? `<div class="choix dep-serie"><button type="button" class="chip on" data-q="une">Seulement le ${esc(fr(o.debut, { day: "numeric", month: "long" }))}</button><button type="button" class="chip" data-q="tout">Toute la série</button></div>` : "")
      + `<div class="dep-l"><label class="champ"><span>Nouveau jour</span><input type="date" id="d-j" value="${esc(iso(o.debut))}"></label>`
      + (jour ? "" : `<label class="champ"><span>Nouvelle heure de début</span><input type="time" id="d-h" value="${esc(heure(o.debut))}"></label>`) + `</div>`
      + `<p class="petit" id="d-apres"></p>`
      + `<label class="champ"><span>Motif (facultatif, noté dans la description)</span><input type="text" id="d-m" maxlength="120" placeholder="ex. erreur de date, report demandé…"></label>`
      + `<div class="msg" aria-live="polite"></div><div class="actions"><button type="button" class="btn" data-a="x">Annuler</button><button type="button" class="btn prim" data-a="ok">📅 Déplacer</button></div>`);
    const box = f.querySelector(".fen"), q = x => box.querySelector(x), dire = (t, c) => { const m = q(".msg"); m.textContent = t; m.className = "msg " + (c || ""); };
    const nouv = () => { const j = q("#d-j").value; if (!j) return null; const h = jour ? "00:00" : (q("#d-h").value || heure(o.debut)); const d = versDate(j + "T" + h); return d ? { d, f: new Date(d.getTime() + duree) } : null; };
    const apres = () => { const n = nouv(); q("#d-apres").textContent = n ? "➡️ Nouveau créneau : " + (jour ? fr(n.d, { weekday: "long", day: "numeric", month: "long", year: "numeric" }) + (iso(n.f) !== iso(n.d) ? " au " + fr(n.f, { day: "numeric", month: "long" }) : "") : fr(n.d, { weekday: "long", day: "numeric", month: "long", year: "numeric" }) + ", " + heure(n.d) + "–" + heure(n.f)) + (serie && quoi === "tout" ? " (et toute la série décalée d'autant)" : "") : ""; };
    ["#d-j", "#d-h"].forEach(x => { const el = q(x); if (el) el.addEventListener("input", apres); });
    box.querySelectorAll("[data-q]").forEach(b => b.onclick = () => { quoi = b.dataset.q; box.querySelectorAll("[data-q]").forEach(x => x.classList.toggle("on", x === b)); apres(); });
    apres();
    q('[data-a="x"]').onclick = () => { f.fermer(); detail(o); };
    q('[data-a="ok"]').onclick = async () => {
      const n = nouv(); if (!n) return dire("Choisis le nouveau jour.", "err");
      if (n.d.getTime() === o.debut.getTime()) return dire("C'est le même créneau : choisis un autre jour ou une autre heure.", "err");
      if (HORS_LIGNE) return dire("Hors ligne : le déplacement se fait au retour du réseau.", "err");
      const fmt = d => jour ? iso(d) : iso(d) + "T" + heure(d), motif = q("#d-m").value.trim();
      const note = "📅 Déplacé le " + fr(new Date(), { day: "numeric", month: "long", year: "numeric" }) + (SESSION && SESSION.nom ? " par " + SESSION.nom : "") + " (avant : " + avantTxt + ")" + (motif ? ". Motif : " + motif : "") + ".";
      const desc = ((e.description || "").trim() + "\n\n" + note).trim().slice(-2000);
      const base = { id: e.id, titre: e.titre, debut: e.debut, fin: e.fin, journee: e.journee, lieu: e.lieu || "", description: e.description || "", etiquettes: e.etiquettes || "", groupes: e.groupes || "", participants: e.participants || "",
        repetition: e.repetition || "aucune", repetition_fin: e.repetition_fin || "", exceptions: e.exceptions || "", prive: e.prive || "non", lien: e.lien || "" };
      const ok = q('[data-a="ok"]'); ok.disabled = true; dire("⏳ Déplacement…");
      const garder = r => { const i = DATA.evenements.findIndex(x => x.id === r.id); if (i >= 0) DATA.evenements[i] = r; else DATA.evenements.push(r); };
      try {
        if (!serie || quoi === "tout") {
          const dec = n.d - o.debut, s0 = versDate(e.debut), f0 = versDate(e.fin) || s0;
          const ev = Object.assign({}, base, { debut: fmt(serie ? new Date(s0.getTime() + dec) : n.d), fin: fmt(serie ? new Date(f0.getTime() + dec) : n.f), description: desc,
            repetition_fin: serie && e.repetition_fin ? iso(new Date(versDate(e.repetition_fin).getTime() + dec)) : base.repetition_fin, exceptions: serie ? "" : base.exceptions });
          const j = await api("enregistrer", { evenement: ev }); garder(j.evenement || ev);
        } else {
          // une seule date d'une série : copie à la nouvelle date (sans répétition), puis cette date retirée de la série
          const copie = Object.assign({}, base, { id: "", debut: fmt(n.d), fin: fmt(n.f), repetition: "aucune", repetition_fin: "", exceptions: "", description: desc, pj: pjListe(e) });
          const j = await api("enregistrer", { evenement: copie }); garder(j.evenement || copie);
          await api("supprimer", { id: e.id, date: iso(o.debut) });
          DATA.evenements.filter(x => x.id === e.id).forEach(x => { if (!String(x.exceptions || "").split(",").includes(iso(o.debut))) x.exceptions = [x.exceptions, iso(o.debut)].filter(Boolean).join(","); });
        }
        garderDonnees(); f.fermer(); REF = new Date(n.d); REF.setHours(12); rendre(); toast("Rendez-vous déplacé au " + fr(n.d, { weekday: "long", day: "numeric", month: "long" }) + (jour ? "" : " à " + heure(n.d)) + ".");
        if (!(CHARGE.du && iso(REF) >= CHARGE.du && iso(REF) <= CHARGE.au)) charger(true);
      } catch (er) { if (er.reseau) { HORS_LIGNE = true; marquerReseau(); } dire(er.message, "err"); ok.disabled = false; }
    };
  }

  /* Lieux proposés : les salles de la commune, ceux réglés pour la commune, puis ceux déjà utilisés. */
  function lieuxFrequents() {
    const l = DATA.salles.map(s => s.nom).concat(P("lieux") || []);
    DATA.evenements.forEach(e => { if (e.lieu && e.supprime !== "oui") l.push(e.lieu); });
    return [...new Set(l.map(x => String(x).trim()).filter(Boolean))].slice(0, 30);
  }
  const PALETTE = ["#1F6B3A", "#2E7DB8", "#7A4FB3", "#B3382C", "#C97A14", "#0F8C8C", "#B3478A", "#5B6B2E", "#6A716B"];
  function formulaire(e, jour) {
    const neuf = !e;
    const hDef = String(P("heure_debut") || "09:00").split(":").map(Number);
    const s = e ? versDate(e.debut) : (() => { const d = jour ? versDate(jour) : new Date(REF); const n = new Date(); if (jour && jour !== AUJ()) d.setHours(hDef[0] || 9, hDef[1] || 0, 0, 0); else d.setHours(Math.min(n.getHours() + 1, 20), 0, 0, 0); return d; })();
    const f0 = e ? versDate(e.fin) || s : new Date(s.getTime() + (Number(P("duree_min")) || 60) * 60000);
    const st = {
      titre: e ? e.titre : "", journee: e ? e.journee === "oui" : false,
      dd: iso(s), hd: heure(s), df: iso(f0), hf: heure(f0),
      lieu: e ? e.lieu || "" : "", description: e ? e.description || "" : "",
      etq: new Set(e ? idsEtq(e) : []),
      grp: new Set(e ? String(e.groupes || "").split(",").filter(Boolean) : (SESSION.groupes.length ? SESSION.groupes : DATA.groupes.map(g => g.id)).slice(0, 1)),
      part: new Set(e ? String(e.participants || "").split(",").filter(Boolean) : []),
      rep: e ? e.repetition || "aucune" : "aucune", repFin: e ? e.repetition_fin || "" : "",
      nouvEtq: null, pj: e ? pjListe(e) : [], envois: 0, apercus: {},
      prive: e ? e.prive === "oui" : false, lien: e ? e.lien || "" : ""
    };
    if (neuf && !st.grp.size && DATA.groupes[0]) st.grp.add(DATA.groupes[0].id);
    const f = fenetre(""), box = f.querySelector(".fen");
    function dessiner() {
      box.innerHTML = `<h2>${neuf ? "Nouvel événement" : "Modifier l'événement"}</h2>`
        + (!neuf && st.rep !== "aucune" ? '<p class="sous">Les changements s\'appliquent à toute la série.</p>' : '<p class="sous">Visible par les membres des groupes choisis.</p>')
        + `<label class="champ"><span>Titre</span><input type="text" id="f-titre" maxlength="120" value="${esc(st.titre)}" placeholder="ex. Conseil municipal"></label>`
        + `<label class="case"><input type="checkbox" id="f-jour"${st.journee ? " checked" : ""}> Toute la journée</label>`
        + `<div class="deux"><label class="champ"><span>Début</span><input type="date" id="f-dd" value="${st.dd}"></label>`
        + (st.journee ? `<label class="champ"><span>Fin</span><input type="date" id="f-df" value="${st.df}"></label></div>`
          : `<label class="champ"><span>Heure</span><input type="time" id="f-hd" value="${st.hd}" step="300"></label></div>`
          + `<div class="deux"><label class="champ"><span>Fin</span><input type="date" id="f-df" value="${st.df}"></label><label class="champ"><span>Heure</span><input type="time" id="f-hf" value="${st.hf}" step="300"></label></div>`)
        + `<label class="champ"><span>Lieu</span><input type="text" id="f-lieu" maxlength="120" value="${esc(st.lieu)}" placeholder="ex. Salle du conseil" list="f-lieux"></label>`
        + `<datalist id="f-lieux">${lieuxFrequents().map(l => `<option value="${esc(l)}">`).join("")}</datalist>`
        + `<div class="champ"><span>Étiquettes</span><div class="choix" id="f-etq">`
        + DATA.etiquettes.map(t => `<button type="button" class="chip${st.etq.has(t.id) ? " on" : ""}" data-etq="${esc(t.id)}" style="--c:${esc(t.couleur)}" aria-pressed="${st.etq.has(t.id)}"><i style="background:${esc(t.couleur)}"></i>${esc(t.nom)}</button>`).join("")
        + (peutEtiquettes() ? `<button type="button" class="chip" data-etq-nouv="1">+ Nouvelle étiquette</button>` : (DATA.etiquettes.length ? "" : '<span class="vide">Aucune étiquette : la mairie les crée.</span>')) + `</div>`
        + (st.nouvEtq ? `<div style="margin-top:8px;padding:10px;border:1px solid var(--line);border-radius:10px"><input type="text" id="f-netq" maxlength="40" placeholder="Nom de l'étiquette" value="${esc(st.nouvEtq.nom)}">`
          + `<div class="palette" style="margin:8px 0">${PALETTE.map(c => `<button type="button" data-coul="${c}" class="${st.nouvEtq.couleur === c ? "on" : ""}" style="background:${c}" aria-label="Couleur ${c}"></button>`).join("")}</div>`
          + `<div class="actions" style="margin-top:4px"><button type="button" class="btn" data-netq="non">Annuler</button><button type="button" class="btn prim" data-netq="oui">Créer l'étiquette</button></div></div>` : "")
        + `</div>`
        + `<label class="case prive-case"><input type="checkbox" id="f-prive"${st.prive ? " checked" : ""}> 🔒 Privé : visible seulement par moi et les participants choisis</label>`
        + (!st.prive && DATA.groupes.length > 1 ? `<div class="champ"><span>Visible par</span><div class="choix">${DATA.groupes.map(g => `<button type="button" class="chip${st.grp.has(g.id) ? " on" : ""}" data-grp="${esc(g.id)}" aria-pressed="${st.grp.has(g.id)}">${esc(g.nom)}</button>`).join("")}</div></div>` : "")
        + (DATA.utilisateurs.length ? `<div class="champ"><span>Participants${st.prive ? " (ils seuls verront l'événement)" : ""}</span><div class="choix">${DATA.utilisateurs.map(u => `<button type="button" class="chip${st.part.has(u.id) ? " on" : ""}" data-part="${esc(u.id)}" aria-pressed="${st.part.has(u.id)}">${esc(u.nom)}${u.fonction ? " · " + esc(u.fonction) : ""}</button>`).join("")}</div></div>` : "")
        + `<div class="deux rep"><label class="champ"><span>Répétition</span><select id="f-rep">${REPET.map(r => `<option value="${r[0]}"${st.rep === r[0] ? " selected" : ""}>${esc(libRepet(r[0], versDate(st.dd)))}</option>`).join("")}</select></label>`
        + (st.rep !== "aucune" ? `<label class="champ"><span>Jusqu'au (facultatif)</span><input type="date" id="f-repfin" value="${esc(st.repFin)}"></label>` : "<span></span>") + `</div>`
        + `<label class="champ"><span>Lien (visio, document, site…)</span><input type="url" id="f-lien" maxlength="500" inputmode="url" value="${esc(st.lien)}" placeholder="https://…"></label>`
        + `<label class="champ"><span>Notes</span><textarea id="f-desc" maxlength="2000" placeholder="Ordre du jour, documents à apporter…">${esc(st.description)}</textarea></label>`
        + `<div class="champ" id="f-pjs"><span>Pièces jointes</span><div class="pj-l">${st.pj.map((p, i) => `<div class="pj">${st.apercus[p.id] && /^image\//.test(p.type || "") ? `<img class="pj-mini" src="${st.apercus[p.id]}" alt="">` : ""}<button type="button" class="pj-voir" data-pjv="${i}" title="Voir l'aperçu"><span>${st.apercus[p.id] && /^image\//.test(p.type || "") ? "" : pjIcone(p) + " "}${esc(p.nom)}</span><small>${esc(pjTaille(p.taille))} · aperçu</small></button><button type="button" class="pj-x" data-pjx="${i}" aria-label="Retirer ${esc(p.nom)}">✕</button></div>`).join("")}`
        + (st.envois ? `<div class="pj envoi"><span>⏳ Envoi de ${st.envois} fichier${st.envois > 1 ? "s" : ""}…</span></div>` : "") + `</div>`
        + (st.pj.length < 10 ? `<label class="btn pj-aj">📎 Ajouter une pièce jointe<input type="file" id="f-pj" multiple accept="${PJ_ACCEPT}" hidden></label><small class="k" style="display:block;margin-top:4px">Photo, PDF, Word, Excel, PowerPoint… 8 Mo au plus par fichier.</small>` : "") + `</div>`
        + `<div class="actions colle"><div class="msg" aria-live="polite" style="flex-basis:100%;margin:0"></div><button type="button" class="btn" data-a="annuler">Annuler</button><button type="button" class="btn prim" data-a="ok">${neuf ? "Ajouter" : "Enregistrer"}</button></div>`;
      lier();
    }
    function lire() {
      const v = id => { const x = box.querySelector("#" + id); return x ? x.value : null; };
      st.titre = v("f-titre"); st.lieu = v("f-lieu"); st.description = v("f-desc"); if (v("f-lien") != null) st.lien = v("f-lien");
      st.dd = v("f-dd") || st.dd; st.df = v("f-df") || st.df;
      if (v("f-hd") != null) st.hd = v("f-hd") || st.hd; if (v("f-hf") != null) st.hf = v("f-hf") || st.hf;
      if (v("f-repfin") != null) st.repFin = v("f-repfin");
      if (st.nouvEtq && v("f-netq") != null) st.nouvEtq.nom = v("f-netq");
    }
    const dire = (t, c) => { const m = box.querySelector(".msg"); if (m) { m.textContent = t; m.className = "msg " + (c || ""); if (t) m.scrollIntoView({ block: "nearest" }); } };
    function lier() {
      box.querySelector("#f-jour").onchange = ev => { lire(); st.journee = ev.target.checked; dessiner(); };
      box.querySelector("#f-prive").onchange = ev => { lire(); st.prive = ev.target.checked; dessiner(); };
      box.querySelector("#f-rep").onchange = ev => { lire(); st.rep = ev.target.value; dessiner(); };
      /* Début déplacé : la fin suit, durée conservée. */
      const dd = box.querySelector("#f-dd"), hd = box.querySelector("#f-hd");
      const suivre = () => {
        const avant = versDate(st.dd + "T" + st.hd), finAv = versDate(st.df + "T" + st.hf), duree = Math.max(0, finAv - avant);
        lire(); const ap = versDate(st.dd + "T" + st.hd); if (!ap) return;
        const nf = new Date(ap.getTime() + duree); st.df = iso(nf); st.hf = heure(nf);
        const df = box.querySelector("#f-df"), hf = box.querySelector("#f-hf"); if (df) df.value = st.df; if (hf) hf.value = st.hf;
      };
      dd.onchange = () => { suivre(); if (st.rep === "aucune") return; dessiner(); }; if (hd) hd.onchange = suivre;
      box.querySelectorAll("[data-etq]").forEach(b => b.onclick = () => { lire(); const k = b.dataset.etq; st.etq.has(k) ? st.etq.delete(k) : st.etq.add(k); dessiner(); });
      box.querySelectorAll("[data-grp]").forEach(b => b.onclick = () => { lire(); const k = b.dataset.grp; st.grp.has(k) ? st.grp.delete(k) : st.grp.add(k); dessiner(); });
      box.querySelectorAll("[data-part]").forEach(b => b.onclick = () => { lire(); const k = b.dataset.part; st.part.has(k) ? st.part.delete(k) : st.part.add(k); dessiner(); });
      const nb = box.querySelector("[data-etq-nouv]");
      if (nb) nb.onclick = () => { lire(); st.nouvEtq = { nom: "", couleur: PALETTE[DATA.etiquettes.length % PALETTE.length] }; dessiner(); const i = box.querySelector("#f-netq"); if (i) i.focus(); };
      box.querySelectorAll("[data-coul]").forEach(b => b.onclick = () => { lire(); st.nouvEtq.couleur = b.dataset.coul; dessiner(); });
      box.querySelectorAll("[data-netq]").forEach(b => b.onclick = async () => {
        lire();
        if (b.dataset.netq === "non") { st.nouvEtq = null; dessiner(); return; }
        const nom = (st.nouvEtq.nom || "").trim();
        if (!nom) return dire("Donne un nom à l'étiquette.", "err");
        if (DATA.etiquettes.some(t => t.nom.toLowerCase() === nom.toLowerCase())) return dire("Cette étiquette existe déjà.", "err");
        b.disabled = true;
        try { const j = await api("etiquette", { nom, couleur: st.nouvEtq.couleur }); DATA.etiquettes.push(j.etiquette); st.etq.add(j.etiquette.id); st.nouvEtq = null; dessiner(); rendreFiltres(); }
        catch (er) { dire(er.message, "err"); b.disabled = false; }
      });
      box.querySelectorAll("[data-pjx]").forEach(b => b.onclick = () => { lire(); st.pj.splice(Number(b.dataset.pjx), 1); dessiner(); });
      box.querySelectorAll("[data-pjv]").forEach(b => b.onclick = async () => {
        const p = st.pj[Number(b.dataset.pjv)]; if (!p) return;
        if (st.apercus[p.id]) return afficherPj(p, st.apercus[p.id], p.type || "", false);
        if (!e || !pjListe(e).some(x => x.id === p.id)) return;
        b.disabled = true; dire("Ouverture de « " + p.nom + " »…");
        try { await ouvrirPj(e, p); dire(""); } catch (er) { dire(er.message, "err"); }
        b.disabled = false;
      });
      const fp = box.querySelector("#f-pj");
      if (fp) fp.onchange = async () => {
        lire(); const fichiers = [...fp.files].slice(0, 10 - st.pj.length); fp.value = "";
        for (const fi of fichiers) {
          const ext = (fi.name.split(".").pop() || "").toLowerCase();
          if (!PJ_EXT.includes(ext)) { dire("« " + fi.name + " » : type de fichier non accepté.", "err"); continue; }
          st.envois++; dessiner();
          try {
            const d = await preparerPj(fi);
            if (d.contenu64.length * 3 / 4 > PJ_MAX) throw new Error("« " + fi.name + " » est trop lourd : 8 Mo au plus.");
            if (HORS_LIGNE) throw new Error("Hors ligne : les pièces jointes s'ajoutent quand le réseau revient (l'événement, lui, peut être enregistré).");
            const j = await api("pj-ajouter", d);
            st.apercus[j.pj.id] = URL.createObjectURL(d.nom === fi.name ? fi : await (await fetch("data:" + d.type + ";base64," + d.contenu64)).blob());
            st.pj.push(j.pj); dire("");
          } catch (er) { dire(er.message, "err"); }
          st.envois--; lire(); dessiner();
        }
      };
      box.querySelector('[data-a="annuler"]').onclick = f.fermer;
      box.querySelector('[data-a="ok"]').onclick = enregistrer;
    }
    async function enregistrer() {
      lire();
      /* Champ manquant ou faux : message, et on se place dessus (défilement, encadré rouge, curseur). */
      const manque = (sel, t) => {
        dire(t, "err");
        const el = box.querySelector(sel); if (!el) return;
        const cadre = el.closest(".champ") || el;
        cadre.classList.add("a-corriger"); setTimeout(() => cadre.classList.remove("a-corriger"), 2500);
        el.scrollIntoView({ block: "center", behavior: "smooth" });
        setTimeout(() => { try { el.focus({ preventScroll: true }); } catch {} }, 250);
      };
      const titre = (st.titre || "").trim();
      if (!titre) return manque("#f-titre", "Donne un titre à l'événement.");
      const debut = st.journee ? st.dd : st.dd + "T" + st.hd, fin = st.journee ? (st.df || st.dd) : st.df + "T" + st.hf;
      if (!st.dd || !versDate(st.dd)) return manque("#f-dd", "Indique la date de début.");
      if (!st.journee && !st.hd) return manque("#f-hd", "Indique l'heure de début.");
      if (!versDate(fin)) return manque(st.journee ? "#f-df" : (!st.df ? "#f-df" : "#f-hf"), st.journee || !st.df ? "Indique la date de fin." : "Indique l'heure de fin.");
      if (!versDate(debut)) return manque("#f-dd", "Date ou heure de début incomplète.");
      if (versDate(fin) < versDate(debut)) return manque(st.journee || st.df !== st.dd ? "#f-df" : "#f-hf", "La fin est avant le début.");
      let lien = (st.lien || "").trim();
      if (lien && !/^[a-z][a-z0-9+.-]*:/i.test(lien)) lien = "https://" + lien;
      if (lien && !/^(https?:\/\/[^\s.]+\.[^\s]+|mailto:\S+|tel:\S+)$/i.test(lien)) return manque("#f-lien", "Lien invalide : collez une adresse comme https://…");
      if (!st.prive && DATA.groupes.length > 1 && !st.grp.size) return manque("[data-grp]", "Choisis au moins un groupe qui verra l'événement.");
      if (st.rep !== "aucune" && st.repFin && st.repFin < st.dd) return manque("#f-repfin", "La date de fin de répétition est avant le début.");
      if (st.envois) return dire("Attends la fin de l'envoi des pièces jointes.", "err");
      const ev = {
        pj: st.pj, prive: st.prive ? "oui" : "non", lien,
        id: e ? e.id : "", titre, debut, fin, journee: st.journee ? "oui" : "non", lieu: (st.lieu || "").trim(), description: (st.description || "").trim(),
        etiquettes: [...st.etq].join(","), groupes: [...st.grp].join(","), participants: [...st.part].join(","),
        repetition: st.rep, repetition_fin: st.rep !== "aucune" ? st.repFin || "" : "", exceptions: e ? e.exceptions || "" : ""
      };
      const ok = box.querySelector('[data-a="ok"]'); ok.disabled = true; dire("Enregistrement…");
      // Sans réseau (ou événement encore en attente) : gardé sur l'appareil, envoyé au retour du réseau.
      const local = async () => { await ATTENTE.enregistrer(ev); garderDonnees(); f.fermer(); REF = versDate(st.dd); REF.setHours(12); rendre(); toast("Enregistré sur l'appareil : envoi dès que le réseau revient."); };
      try {
        if (HORS_LIGNE || String(ev.id).startsWith("att-")) return await local();
        const j = await api("enregistrer", { evenement: ev });
        const r = j.evenement || ev, i = DATA.evenements.findIndex(x => x.id === r.id);
        if (i >= 0) DATA.evenements[i] = r; else DATA.evenements.push(r);
        garderDonnees(); f.fermer(); REF = versDate(st.dd); REF.setHours(12); rendre(); toast(neuf ? "Événement ajouté." : "Événement enregistré.");
        if (!(CHARGE.du && iso(REF) >= CHARGE.du && iso(REF) <= CHARGE.au)) charger(true);
      } catch (er) { if (er.reseau) { HORS_LIGNE = true; marquerReseau(); return local(); } dire(er.message, "err"); ok.disabled = false; }
    }
    dessiner();
    setTimeout(() => { const t = box.querySelector("#f-titre"); if (t && neuf) t.focus(); }, 30);
  }

  /* ── Menu : étiquettes, export, déconnexion ───────────────────────────── */
  /* ── En haut à droite, comme dans Salles : ⚙️ Paramètres (étiquettes, salles, abonnement, Drive) et 👤 Mon compte ── */
  function menu(type) {
    const param = type === "param";
    const f = fenetre(`<h2>${param ? "Paramètres" : "Mon compte"}</h2><p class="sous">${esc(param ? "Agenda " + ((CONF.commune && CONF.commune.nom) || "") : SESSION && SESSION.nom ? "Connecté : " + SESSION.nom : "")}</p>`
      + `<div class="actions" style="flex-direction:column">`
      + (param ? `<button type="button" class="btn" data-m="etq">Gérer les étiquettes</button>`
        + `<button type="button" class="btn" data-m="salles">${SESSION && SESSION.admin ? "Gérer les salles" : "Salles de la commune"}</button>`
        + (SESSION && SESSION.admin ? `<button type="button" class="btn" data-m="drive">📁 Dossier Drive des pièces jointes</button>` : "")
        + (SESSION && SESSION.admin ? `<button type="button" class="btn" data-m="secours">🛡️ Secours : urgence, sauvegardes, agenda papier${DATA.urgence ? " (🚨 urgence ACTIVE)" : ""}</button>` : "")
        + (SESSION && SESSION.admin ? `<button type="button" class="btn" data-m="menage" title="Supprimer les événements créés pour essayer l'agenda, avec leurs pièces jointes (réservé aux administrateurs)">🧹 Ménage des essais</button>` : "")
        + `<button type="button" class="btn" data-m="abo">S'abonner depuis Google Agenda, Outlook ou le téléphone</button>`
        + `<button type="button" class="btn" data-m="ics">Télécharger l'agenda (.ics)</button>`
      : `<button type="button" class="btn" data-m="moncode">Mon code d'accès et mon QR code</button>`
        + `<div class="theme-ch" role="group" aria-label="Apparence"><span>Apparence</span>${[["auto", "Automatique"], ["clair", "Fond blanc"], ["sombre", "Fond noir"]].map(x => `<button type="button" class="btn${(lire("pav-agenda-theme") || "auto") === x[0] ? " on" : ""}" data-theme="${x[0]}">${x[1]}</button>`).join("")}</div>`
        + `<button type="button" class="btn" data-m="installer">Installer l'agenda sur ce téléphone ou cet ordinateur</button>`
        + `<button type="button" class="btn dang" data-m="sortir">Se déconnecter de ce navigateur</button>`)
      + `<button type="button" class="btn" data-m="fermer">Fermer</button></div><div class="msg" aria-live="polite"></div>`
      + (param ? "" : `<p class="par-detail" style="text-align:center">Version ${esc(VERSION || "—")} · <a href="#" data-m="verif" style="color:inherit">vérifier les mises à jour</a></p>`));
    const box = f.querySelector(".fen"), dire = (t, c) => { const m = box.querySelector(".msg"); m.textContent = t; m.className = "msg " + (c || ""); };
    const sur = (m, fn) => { const b = box.querySelector('[data-m="' + m + '"]'); if (b) b.onclick = fn; };
    box.querySelector('[data-m="fermer"]').onclick = f.fermer;
    box.querySelectorAll("[data-theme]").forEach(b => b.onclick = () => {
      const t = b.dataset.theme; ecrire("pav-agenda-theme", t);
      if (t === "auto") document.documentElement.removeAttribute("data-theme"); else document.documentElement.setAttribute("data-theme", t);
      box.querySelectorAll("[data-theme]").forEach(x => x.classList.toggle("on", x === b));
    });
    sur("verif", async ev => {
      ev.preventDefault(); dire("Vérification…");
      const v = await fetch("version.json?t=" + Date.now(), { cache: "no-store" }).then(r => r.ok ? r.json() : null).then(j => j && j.version).catch(() => null);
      if (!v) return dire("Vérification impossible pour le moment.", "err");
      if (v === VERSION) return dire("L'agenda est à jour.", "bon");
      dire("Nouvelle version : mise à jour…");
      await Promise.all(["index.html", "agenda.js", "mock.js"].map(x => fetch(x, { cache: "reload" }).catch(() => null)));
      location.replace(location.pathname + "?maj=" + Date.now() + location.hash);
    });
    sur("etq", () => { f.fermer(); etiquettes(); });
    sur("salles", () => { f.fermer(); sallesCommune(); });
    sur("drive", () => { f.fermer(); dossierDrive(); });
    sur("menage", () => { f.fermer(); ouvrirMenage(); });
    sur("secours", () => { f.fermer(); fenetreSecours(); });
    sur("ics", () => { telechargerIcs(); });
    sur("moncode", () => { f.fermer(); monCode(); });
    sur("installer", () => { f.fermer(); INSTALL.ouvrir(true); });
    sur("sortir", () => { ecrire("pav-agenda-secours", null); ecrire("pav-agenda-code", null); CODE = ""; SESSION = null; f.fermer(); ecranCode("Déconnecté. Saisis un code d'accès pour revenir."); });
    sur("abo", async () => {
      /* Code administrateur commun (bouton « Agenda 🔑 » de la console) : il n'appartient à personne, donc pas d'abonnement. */
      if (SESSION && SESSION.id === "admin") return dire("Tu es connecté avec le code administrateur commun (bouton « Agenda 🔑 » de la console). L'abonnement est propre à chaque personne : connecte-toi avec ton code agent (icône 👤 Mon compte → « Mon code d'accès et mon QR code » → Changer de code), puis recommence.", "err");
      dire("Création du lien…");
      try {
        const j = await api("ics-lien");
        f.fermer(); abonnement(j.url);
      } catch (er) { dire(er.message, "err"); }
    });
  }
  /* Abonnement : le lien personnel, un bouton Copier, et pour chaque agenda la façon la plus simple de l'ajouter
     (liens directs quand l'agenda en propose, sinon les étapes). L'appli Google Agenda du téléphone ne sait pas
     ajouter un agenda par adresse : on le fait une fois sur le site Google Agenda, puis on l'active dans l'appli. */
  function abonnement(url) {
    const f = fenetre(""), box = f.querySelector(".fen");
    const webcal = url.replace(/^https?:/, "webcal:");
    const nom = "Agenda " + ((CONF.commune && CONF.commune.nom) || "mairie");
    const google = "https://calendar.google.com/calendar/r?cid=" + encodeURIComponent(webcal);
    const outlook = h => "https://outlook." + h + "/calendar/0/addfromweb?url=" + encodeURIComponent(url) + "&name=" + encodeURIComponent(nom);
    const ios = /iphone|ipad|ipod|macintosh/i.test(navigator.userAgent), android = /android/i.test(navigator.userAgent);
    const bloc = (id, titre, ouvert, corps) => `<details class="abo"${ouvert ? " open" : ""} data-abo="${id}"><summary>${titre}</summary><div class="abo-c">${corps}</div></details>`;
    box.innerHTML = `<h2>S'abonner à l'agenda</h2>`
      + `<p class="sous">L'agenda de la mairie s'affiche dans ton agenda habituel, à côté des tiens, et se met à jour tout seul (en lecture seule : on crée et on modifie toujours ici).</p>`
      + `<div class="champ"><span>Ton lien personnel — ne le partage pas</span><div style="display:flex;gap:6px"><input type="text" readonly value="${esc(url)}" id="abo-url" style="flex:1;min-width:0"><button type="button" class="btn prim" data-abo-c="1">Copier</button></div></div>`
      + bloc("google", "Google Agenda", android || (!ios && !android),
          `<a class="btn" href="${esc(google)}" target="_blank" rel="noopener">Ajouter à Google Agenda</a>`
          + `<ol><li>Le bouton ouvre Google Agenda <b>dans le navigateur</b> (l'appli Google Agenda du téléphone ne sait pas ajouter un agenda par lien). Connecte-toi à ton compte Google si besoin, puis valide « Ajouter ».</li>`
          + `<li>Si le bouton ne marche pas : sur un <b>ordinateur</b>, calendar.google.com → à gauche « Autres agendas » <b>+</b> → « À partir de l'URL » → colle le lien.</li>`
          + `<li>Sur le téléphone, dans l'appli Google Agenda : menu ☰ → <b>Paramètres</b> → touche le nouvel agenda → active <b>Synchronisation</b>. Il apparaît alors dans l'appli.</li></ol>`
          + `<p class="k">Google relit l'agenda toutes les quelques heures : un changement peut mettre un moment à apparaître.</p>`)
      + bloc("ios", "iPhone, iPad, Mac (Calendrier d'Apple)", ios,
          `<a class="btn" href="${esc(webcal)}">S'abonner dans Calendrier</a>`
          + `<ol><li>Touche le bouton, puis « S'abonner » et « Ajouter ».</li>`
          + `<li>Sinon : <b>Réglages</b> → <b>Calendrier</b> → <b>Comptes</b> → Ajouter un compte → Autre → <b>Ajouter un calendrier avec abonnement</b> → colle le lien.</li></ol>`)
      + bloc("outlook", "Outlook", false,
          `<div class="aj-b"><a class="btn" href="${esc(outlook("live.com"))}" target="_blank" rel="noopener">Outlook.com (perso)</a><a class="btn" href="${esc(outlook("office.com"))}" target="_blank" rel="noopener">Outlook Microsoft 365 (pro)</a></div>`
          + `<ol><li>Le bouton ouvre Outlook sur le web avec le lien déjà rempli : valide « Importer ».</li>`
          + `<li>Sinon : Outlook sur le web → Calendrier → <b>Ajouter un calendrier</b> → <b>S'abonner à partir du web</b> → colle le lien.</li>`
          + `<li>L'agenda apparaît ensuite aussi dans l'appli Outlook du téléphone.</li></ol>`)
      + `<div class="msg" aria-live="polite"></div><div class="actions"><button type="button" class="btn" data-abo-f="1">Fermer</button></div>`;
    const dire = (t, c) => { const m = box.querySelector(".msg"); m.textContent = t; m.className = "msg " + (c || ""); };
    box.querySelector("[data-abo-f]").onclick = f.fermer;
    box.querySelector("[data-abo-c]").onclick = async () => {
      try { await navigator.clipboard.writeText(url); dire("Lien copié.", "bon"); }
      catch { const i = box.querySelector("#abo-url"); i.select(); dire("Lien sélectionné : copie-le (appui long → Copier)."); }
    };
  }
  function etiquettes() {
    const f = fenetre(""), box = f.querySelector(".fen");
    let edit = null;
    function dessiner(msg, cl) {
      const droit = peutEtiquettes();
      box.innerHTML = `<h2>Étiquettes</h2><p class="sous">Partagées par tous les utilisateurs de l'agenda de la commune.${droit ? (SESSION && SESSION.admin ? "" : " Seuls les administrateurs de l'agenda les suppriment.") : " Seuls les administrateurs de l'agenda les créent et les modifient."}</p>`
        + DATA.etiquettes.map(t => edit && edit.id === t.id
          ? `<div style="padding:8px 0;border-bottom:1px solid var(--soft)"><input type="text" id="e-nom" maxlength="40" value="${esc(edit.nom)}"><div class="palette" style="margin:8px 0">${PALETTE.map(c => `<button type="button" data-coul="${c}" class="${edit.couleur === c ? "on" : ""}" style="background:${c}"></button>`).join("")}</div>`
            + (edit.confirmer
              ? `<p style="margin:4px 0 8px">Supprimer « ${esc(edit.nom)} » ?${(n => n ? ` Elle sera retirée de ${n} événement${n > 1 ? "s" : ""} ; les événements eux-mêmes sont gardés.` : "")(DATA.evenements.filter(e => e.supprime !== "oui" && idsEtq(e).includes(edit.id)).length)}</p>`
                + `<div class="actions" style="margin-top:0"><button type="button" class="btn" data-e="garder">Garder</button><button type="button" class="btn dang" data-e="suppr-oui">Oui, supprimer</button></div></div>`
              : `<div class="actions" style="margin-top:0">${SESSION && SESSION.admin ? `<button type="button" class="btn dang" data-e="suppr">Supprimer</button>` : ""}<button type="button" class="btn" data-e="annuler">Annuler</button><button type="button" class="btn prim" data-e="ok">Enregistrer</button></div></div>`)
          : `<div class="etq"><i style="background:${esc(t.couleur)}"></i><span>${esc(t.nom)}</span>${droit ? `<button type="button" class="btn" data-edit="${esc(t.id)}" style="padding:4px 10px;font-size:.82rem">Modifier</button>` : ""}</div>`).join("")
        + (DATA.etiquettes.length ? "" : `<p class="vide">Aucune étiquette pour l'instant${droit ? " : crée-les depuis un événement (« + Nouvelle étiquette »)" : ""}.</p>`)
        + `<div class="msg${cl ? " " + cl : ""}" aria-live="polite">${esc(msg || "")}</div><div class="actions"><button type="button" class="btn" data-e="fermer">Fermer</button></div>`;
      box.querySelectorAll("[data-edit]").forEach(b => b.onclick = () => { const t = etq(b.dataset.edit); edit = { id: t.id, nom: t.nom, couleur: t.couleur }; dessiner(); });
      box.querySelectorAll("[data-coul]").forEach(b => b.onclick = () => { edit.nom = box.querySelector("#e-nom").value; edit.couleur = b.dataset.coul; dessiner(); });
      box.querySelector('[data-e="fermer"]').onclick = f.fermer;
      const an = box.querySelector('[data-e="annuler"]'); if (an) an.onclick = () => { edit = null; dessiner(); };
      const ok = box.querySelector('[data-e="ok"]');
      if (ok) ok.onclick = async () => {
        edit.nom = box.querySelector("#e-nom").value.trim(); if (!edit.nom) return dessiner("Donne un nom.", "err");
        try { const j = await api("etiquette", edit); const i = DATA.etiquettes.findIndex(t => t.id === edit.id); DATA.etiquettes[i] = j.etiquette; edit = null; dessiner("Étiquette enregistrée.", "bon"); rendre(); }
        catch (er) { dessiner(er.message, "err"); }
      };
      const sp = box.querySelector('[data-e="suppr"]');
      if (sp) sp.onclick = () => { edit.nom = box.querySelector("#e-nom").value; edit.confirmer = true; dessiner(); };
      const ga = box.querySelector('[data-e="garder"]'); if (ga) ga.onclick = () => { edit.confirmer = false; dessiner(); };
      const so = box.querySelector('[data-e="suppr-oui"]');
      if (so) so.onclick = async () => {
        try {
          await api("etiquette", { id: edit.id, supprimer: true });
          DATA.etiquettes = DATA.etiquettes.filter(t => t.id !== edit.id);
          DATA.evenements.forEach(e => { e.etiquettes = idsEtq(e).filter(i => i !== edit.id).join(","); });
          FILTRE.delete(edit.id); edit = null; dessiner("Étiquette supprimée.", "bon"); rendre();
        } catch (er) { dessiner(er.message, "err"); }
      };
    }
    dessiner();
  }

  /* ── Mon code d'accès : le voir, en changer, et son QR personnel (pour ouvrir l'agenda sur un autre appareil),
     comme dans la collecte. ── */
  /* ── Dossier Drive des pièces jointes (administrateurs) : l'ouvrir, voir qui y a accès, le partager ── */
  function dossierDrive() {
    const f = fenetre(""), box = f.querySelector(".fen");
    const ROLES = { owner: "Propriétaire", writer: "Modification", commenter: "Commentaire", reader: "Lecture" };
    let info = null;
    function dessiner(msg, cl) {
      const acces = info && info.partages.length ? `<ul class="dd-l">${info.partages.map(p => `<li><span>${esc(p.email || p.nom)}</span><i>${esc(ROLES[p.role] || p.role)}</i></li>`).join("")}</ul>` : "";
      box.innerHTML = `<h2>📁 Dossier Drive</h2><p class="sous">Les fichiers joints aux événements sont rangés dans le dossier « ${esc(info ? info.nom : "PAV Agenda")} » du Drive de la mairie.</p>`
        + (!info ? `<p class="vide">Lecture…</p>` : info.dossier ? `<div class="actions" style="margin-top:0"><a class="btn" href="${esc(info.lien)}" target="_blank" rel="noopener">📂 Ouvrir le dossier</a></div>${acces}`
          : `<p class="vide">Pas encore de dossier : il sera créé au premier fichier joint, ou dès un premier partage ci-dessous.</p>`)
        + `<label class="champ"><span>Partager avec (adresse Google)</span><input type="email" id="dd-email" placeholder="adresse@gmail.com" autocomplete="email"></label>`
        + `<div class="dd-r" role="group" aria-label="Droit"><label><input type="radio" name="dd-role" value="reader" checked> Lecture</label><label><input type="radio" name="dd-role" value="writer"> Modification</label></div>`
        + `<div class="msg${cl ? " " + cl : ""}" aria-live="polite">${esc(msg || "")}</div>`
        + `<div class="actions"><button type="button" class="btn" data-d="fermer">Fermer</button><button type="button" class="btn prim" data-d="partager">Partager</button></div>`;
      box.querySelector('[data-d="fermer"]').onclick = f.fermer;
      box.querySelector('[data-d="partager"]').onclick = async ev => {
        const email = box.querySelector("#dd-email").value.trim(), role = box.querySelector('[name="dd-role"]:checked').value;
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return dessiner("Adresse e-mail invalide.", "err");
        ev.target.disabled = true;
        try { info = await api("drive-partager", { email, role }); dessiner("Partagé avec " + info.partage + " : Google lui envoie un e-mail, le dossier apparaît dans « Partagés avec moi ».", "bon"); }
        catch (er) { dessiner(er.reseau ? "Réseau indisponible : réessaie dans un instant." : er.message, "err"); }
      };
    }
    dessiner();
    api("drive").then(j => { info = j; dessiner(); }, er => dessiner(er.reseau ? "Réseau indisponible : réessaie dans un instant." : er.message, "err"));
  }

  function monCode() {
    const f = fenetre(""), box = f.querySelector(".fen");
    const lien = location.origin + location.pathname + "#code=" + encodeURIComponent(CODE);
    let voir = false;
    function dessiner(msg, cl) {
      box.innerHTML = `<h2>Mon code d'accès</h2><p class="sous">${esc(SESSION && SESSION.nom ? SESSION.nom + " — " : "")}le code remis par la mairie, le même que pour la collecte.</p>`
        + `<div class="etq" style="justify-content:space-between"><b style="font:600 1.15rem var(--font-mono);letter-spacing:.06em">${esc(voir ? CODE : "••••••" + CODE.slice(-2))}</b>`
        + `<button type="button" class="btn" data-c="voir">${voir ? "Masquer" : "Afficher"}</button></div>`
        + `<div style="text-align:center;margin:12px 0 4px"><svg id="c-qr" role="img" aria-label="QR code personnel" style="width:200px;height:200px;background:#fff;border-radius:12px;padding:8px;border:1px solid var(--line)"></svg></div>`
        + `<p class="sous" style="text-align:center">À scanner avec un autre téléphone (ou une tablette) : l'agenda s'y ouvre déjà connecté. Ce QR vaut accès : ne le montre qu'à toi-même.</p>`
        + `<label class="champ"><span>Changer de code</span><input type="text" id="c-nouveau" autocomplete="off" autocapitalize="characters" spellcheck="false" placeholder="nouveau code remis par la mairie"></label>`
        + `<div class="msg${cl ? " " + cl : ""}" aria-live="polite">${esc(msg || "")}</div>`
        + `<div class="actions"><button type="button" class="btn" data-c="copier">Copier mon lien</button><button type="button" class="btn prim" data-c="changer">Changer de code</button><button type="button" class="btn" data-c="fermer">Fermer</button></div>`;
      import("./qr.js").then(m => { if (!m.dessiner(box.querySelector("#c-qr"), lien)) throw 0; })
        .catch(() => { const s = box.querySelector("#c-qr"); if (s) s.replaceWith(Object.assign(document.createElement("p"), { className: "vide", textContent: "QR indisponible : utilise « Copier mon lien »." })); });
      box.querySelector('[data-c="voir"]').onclick = () => { voir = !voir; dessiner(); };
      box.querySelector('[data-c="fermer"]').onclick = f.fermer;
      box.querySelector('[data-c="copier"]').onclick = async () => {
        try { await navigator.clipboard.writeText(lien); dessiner("Lien copié : il contient ton code, garde-le pour toi.", "bon"); } catch { dessiner("Copie impossible : " + lien); }
      };
      box.querySelector('[data-c="changer"]').onclick = () => {
        const n = box.querySelector("#c-nouveau").value.trim().toUpperCase();
        if (!n) return dessiner("Saisis le nouveau code.", "err");
        if (n === CODE) return dessiner("C'est déjà ton code.", "err");
        f.fermer(); entrer(n);
      };
    }
    dessiner();
  }

  /* ── Salles de la commune : ajout, modification et suppression par les administrateurs de l'agenda ── */
  function sallesCommune() {
    const f = fenetre(""), box = f.querySelector(".fen");
    let edit = null;   // { id ("" = nouvelle), nom, description, confirmer }
    function dessiner(msg, cl) {
      const droit = !!(SESSION && SESSION.admin);
      const form = () => `<div style="padding:8px 0;border-bottom:1px solid var(--soft)"><label class="champ"><span>Nom de la salle</span><input type="text" id="s-nom" maxlength="60" value="${esc(edit.nom)}" placeholder="ex. Salle des fêtes"></label>`
        + `<label class="champ"><span>Description (facultatif)</span><input type="text" id="s-desc" maxlength="300" value="${esc(edit.description)}" placeholder="ex. rez-de-chaussée, accès PMR"></label>`
        + (edit.confirmer
          ? `<p style="margin:4px 0 8px">Supprimer la salle « ${esc(edit.nom)} » ? Les événements déjà prévus y gardent leur lieu.</p><div class="actions" style="margin-top:0"><button type="button" class="btn" data-s="garder">Garder</button><button type="button" class="btn dang" data-s="suppr-oui">Oui, supprimer</button></div></div>`
          : `<div class="actions" style="margin-top:0">${edit.id ? `<button type="button" class="btn dang" data-s="suppr">Supprimer</button>` : ""}<button type="button" class="btn" data-s="annuler">Annuler</button><button type="button" class="btn prim" data-s="ok">${edit.id ? "Enregistrer" : "Ajouter la salle"}</button></div></div>`);
      box.innerHTML = `<h2>Salles de la commune</h2><p class="sous">Proposées dans le champ « Lieu » des événements.${droit ? "" : " Seuls les administrateurs de l'agenda les ajoutent et les modifient."}</p>`
        + DATA.salles.map(s => edit && edit.id === s.id ? form()
          : `<div class="etq"><span>🏛 <b>${esc(s.nom)}</b>${s.description ? `<br><small style="color:var(--muted)">${esc(s.description)}</small>` : ""}</span>${droit ? `<button type="button" class="btn" data-sedit="${esc(s.id)}" style="padding:4px 10px;font-size:.82rem">Modifier</button>` : ""}</div>`).join("")
        + (DATA.salles.length ? "" : `<p class="vide">Aucune salle pour l'instant.</p>`)
        + (edit && !edit.id ? form() : "")
        + `<div class="msg${cl ? " " + cl : ""}" aria-live="polite">${esc(msg || "")}</div><div class="actions">`
        + (droit && !edit ? `<button type="button" class="btn prim" data-s="nouv">+ Ajouter une salle</button>` : "")
        + `<button type="button" class="btn" data-s="fermer">Fermer</button></div>`;
      const q = s => box.querySelector(s), lire = () => { if (q("#s-nom")) { edit.nom = q("#s-nom").value; edit.description = q("#s-desc").value; } };
      box.querySelectorAll("[data-sedit]").forEach(b => b.onclick = () => { const s = DATA.salles.find(x => x.id === b.dataset.sedit); edit = { id: s.id, nom: s.nom, description: s.description || "" }; dessiner(); });
      q('[data-s="fermer"]').onclick = f.fermer;
      const nv = q('[data-s="nouv"]'); if (nv) nv.onclick = () => { edit = { id: "", nom: "", description: "" }; dessiner(); q("#s-nom").focus(); };
      const an = q('[data-s="annuler"]'); if (an) an.onclick = () => { edit = null; dessiner(); };
      const sp = q('[data-s="suppr"]'); if (sp) sp.onclick = () => { lire(); edit.confirmer = true; dessiner(); };
      const ga = q('[data-s="garder"]'); if (ga) ga.onclick = () => { edit.confirmer = false; dessiner(); };
      const ok = q('[data-s="ok"]');
      if (ok) ok.onclick = async () => {
        lire(); edit.nom = edit.nom.trim(); if (!edit.nom) return dessiner("Donne un nom à la salle.", "err");
        ok.disabled = true;
        try {
          const j = await api("salle", { id: edit.id, nom: edit.nom, description: edit.description.trim() });
          const i = DATA.salles.findIndex(s => s.id === j.salle.id);
          if (i >= 0) DATA.salles[i] = j.salle; else DATA.salles.push(j.salle);
          DATA.salles.sort((a, b) => a.nom.localeCompare(b.nom, "fr"));
          const neuve = !edit.id; edit = null; dessiner(neuve ? "Salle ajoutée." : "Salle enregistrée.", "bon");
        } catch (er) { dessiner(er.message, "err"); }
      };
      const so = q('[data-s="suppr-oui"]');
      if (so) so.onclick = async () => {
        try { await api("salle", { id: edit.id, supprimer: true }); DATA.salles = DATA.salles.filter(s => s.id !== edit.id); edit = null; dessiner("Salle supprimée.", "bon"); }
        catch (er) { dessiner(er.message, "err"); }
      };
    }
    dessiner();
  }

  /* ── Export .ics (fichier, au moment du clic) ─────────────────────────── */
  function icsTexte(evs) {
    const plie = l => { const o = []; let s = l; while (s.length > 74) { o.push(s.slice(0, 74)); s = " " + s.slice(74); } o.push(s); return o.join("\r\n"); };
    const t = s => String(s || "").replace(/\\/g, "\\\\").replace(/;/g, "\\;").replace(/,/g, "\\,").replace(/\r?\n/g, "\\n");
    const dt = s => s.replace(/[-:]/g, "") + (s.length > 10 ? "00" : "");
    const FREQ = { quotidien: "FREQ=DAILY", hebdo: "FREQ=WEEKLY", bihebdo: "FREQ=WEEKLY;INTERVAL=2", mensuel: "FREQ=MONTHLY", annuel: "FREQ=YEARLY" };
    const freq = e => e.repetition === "mensuel_jour" ? (d => "FREQ=MONTHLY;BYDAY=" + rang(d) + ["SU", "MO", "TU", "WE", "TH", "FR", "SA"][d.getDay()])(versDate(e.debut)) : FREQ[e.repetition];
    const maint = new Date().toISOString().replace(/[-:]/g, "").replace(/\.\d+/, "");
    const l = ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Pack mairies//Agenda mairie//FR", "CALSCALE:GREGORIAN", "X-WR-CALNAME:" + t("Agenda " + ((CONF.commune && CONF.commune.nom) || "mairie")), "X-WR-TIMEZONE:Europe/Paris"];
    evs.forEach(e => {
      if (e.supprime === "oui") return;
      const jour = e.journee === "oui";
      l.push("BEGIN:VEVENT", "UID:" + t(e.id) + "@agenda-mairie", "DTSTAMP:" + maint, "SUMMARY:" + t(e.titre));
      if (jour) { l.push("DTSTART;VALUE=DATE:" + dt(e.debut.slice(0, 10)), "DTEND;VALUE=DATE:" + dt(iso(ajJ(versDate(e.fin || e.debut), 1)))); }
      else { l.push("DTSTART;TZID=Europe/Paris:" + dt(e.debut.slice(0, 16)), "DTEND;TZID=Europe/Paris:" + dt((e.fin || e.debut).slice(0, 16))); }
      if (e.lieu) l.push("LOCATION:" + t(e.lieu));
      if (e.description || e.lien) l.push("DESCRIPTION:" + t([e.description, e.lien].filter(Boolean).join("\n")));
      if (e.lien) l.push("URL:" + t(e.lien));
      const cats = idsEtq(e).map(etq).filter(Boolean).map(x => t(x.nom)); if (cats.length) l.push("CATEGORIES:" + cats.join(","));
      /* UNTIL : une date pour un événement à la journée, sinon un instant UTC (fin de journée à Paris). */
      if (freq(e)) l.push("RRULE:" + freq(e) + (e.repetition_fin ? ";UNTIL=" + dt(e.repetition_fin) + (jour ? "" : "T225959Z") : ""));
      String(e.exceptions || "").split(",").filter(Boolean).forEach(x => l.push(jour ? "EXDATE;VALUE=DATE:" + dt(x) : "EXDATE;TZID=Europe/Paris:" + dt(x + e.debut.slice(10, 16))));
      l.push("END:VEVENT");
    });
    l.push("END:VCALENDAR");
    return l.map(plie).join("\r\n") + "\r\n";
  }
  function fichierIcs(evs, nom) {
    const b = new Blob([icsTexte(evs)], { type: "text/calendar;charset=utf-8" });
    const a = document.createElement("a"); a.href = URL.createObjectURL(b);
    a.download = String(nom).toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 60) + ".ics";
    document.body.appendChild(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
  }
  function telechargerIcs() { fichierIcs(DATA.evenements, "agenda-" + ((CONF.commune && CONF.commune.nom) || "mairie")); }
  /* Un événement dans l'agenda personnel de chacun : liens « ajouter » de Google Agenda et d'Outlook (rien à installer). */
  function lienGoogle(e, o) {
    const serie = e.repetition && e.repetition !== "aucune", jour = e.journee === "oui";
    const d0 = serie ? e.debut : (jour ? iso(o.debut) : e.debut), d1 = serie ? (e.fin || e.debut) : (jour ? iso(o.fin) : (e.fin || e.debut));
    const dt = s => s.replace(/[-:]/g, "") + (s.length > 10 ? "00" : "");
    const dates = jour ? dt(d0.slice(0, 10)) + "/" + dt(iso(ajJ(versDate(d1.slice(0, 10)), 1))) : dt(d0.slice(0, 16)) + "/" + dt(d1.slice(0, 16));
    const p = new URLSearchParams({ action: "TEMPLATE", text: e.titre || "", dates, ctz: "Europe/Paris" });
    if (e.lieu) p.set("location", e.lieu);
    if (e.description || e.lien) p.set("details", [e.description, e.lien].filter(Boolean).join("\n"));
    if (serie) {
      const ics = icsTexte([e]).split("\r\n"), r = ics.find(x => x.startsWith("RRULE:"));
      if (r) p.set("recur", r);
    }
    return "https://calendar.google.com/calendar/render?" + p.toString();
  }
  function lienOutlook(e, o, type) {
    const jour = e.journee === "oui", h = d => iso(d) + "T" + heure(d) + ":00";
    const p = new URLSearchParams({ path: "/calendar/action/compose", rru: "addevent", subject: e.titre || "",
      startdt: jour ? iso(o.debut) : h(o.debut), enddt: jour ? iso(ajJ(o.fin, 1)) : h(o.fin) });
    if (jour) p.set("allday", "true");
    if (e.lieu) p.set("location", e.lieu);
    if (e.description || e.lien) p.set("body", [e.description, e.lien].filter(Boolean).join("\n"));
    return "https://outlook." + (type === "office" ? "office.com" : "live.com") + "/calendar/0/deeplink/compose?" + p.toString();
  }
  window.PAV_AGENDA_ICS = icsTexte; // pour les tests

  /* ── Événements de l'interface ─────────────────────────────────────────── */
  function bouger(sens) {
    if (VUE === "mois") { REF = new Date(REF.getFullYear(), REF.getMonth() + sens, 1, 12); }
    else if (VUE === "semaine") REF = ajJ(REF, 7 * sens);
    else if (VUE === "jour") REF = ajJ(REF, sens);
    else return;
    charger(false);
  }
  /* ── Mini-calendrier du mois (titre de la période), même geste que l'appli Salles :
     ‹ › change de mois et le planning suit tout de suite ; un jour y mène ; le nom du mois ouvre la vue mois. ── */
  let MOIS = null;
  function miniCal() {
    const m = $("mcal"), a = MOIS.getFullYear(), mo = MOIS.getMonth(), aujI = AUJ(), sel = iso(REF);
    const debut = lundi(new Date(a, mo, 1, 12)), lun = iso(lundi(REF)), dim = iso(ajJ(lundi(REF), 6));
    const occ = new Set(parJour(visibles(iso(debut), iso(ajJ(debut, 41)))).keys());
    let h = `<div class="mcal-t"><button type="button" data-mm="-1" aria-label="Mois précédent">‹</button><button type="button" class="mcal-m" data-mvue="1" title="Voir tout le mois dans l'agenda">${esc(maj(fr(new Date(a, mo, 1, 12), { month: "long", year: "numeric" })))}</button><button type="button" data-mm="1" aria-label="Mois suivant">›</button></div><div class="mcal-g">`
      + ["L", "M", "M", "J", "V", "S", "D"].map(j => `<span class="js">${j}</span>`).join("");
    for (let i = 0; i < 42; i++) {
      const d = ajJ(debut, i), di = iso(d);
      if (i === 35 && d.getMonth() !== mo) break;
      const cl = [d.getMonth() !== mo ? "hors" : "", di === aujI ? "auj" : "", VUE === "jour" ? (di === sel ? "sel" : "") : VUE === "semaine" ? (di >= lun && di <= dim ? "sem" : "") : "", occ.has(di) ? "occ" : ""].filter(Boolean).join(" ");
      h += `<button type="button" class="${cl}" data-md="${di}" aria-label="${esc(fr(d, { weekday: "long", day: "numeric", month: "long" }))}">${d.getDate()}</button>`;
    }
    m.innerHTML = h + `</div><div class="mcal-p"><button type="button" data-md="${aujI}">Aujourd'hui</button></div><p class="mcal-aide">‹ › change de mois · touche un jour pour y aller · touche le mois pour le voir en entier</p>`;
  }
  function ouvrirMini(ouvrir) {
    const m = $("mcal"), b = $("b-periode");
    if (ouvrir === undefined) ouvrir = m.hidden;
    m.hidden = !ouvrir; b.setAttribute("aria-expanded", String(ouvrir));
    if (ouvrir) {
      const r = VUE === "liste" ? new Date() : REF;
      MOIS = new Date(r.getFullYear(), r.getMonth(), 1, 12); miniCal();
      const nav = b.parentNode, x = Math.min(b.offsetLeft, Math.max(14, nav.clientWidth - m.offsetWidth - 14));
      m.style.left = x + "px"; m.style.top = (b.offsetTop + b.offsetHeight) + "px";
    }
  }
  $("b-periode").onclick = ev => { ev.stopPropagation(); ouvrirMini(); };
  $("mcal").addEventListener("click", ev => {
    ev.stopPropagation();
    const mm = ev.target.closest("[data-mm]"), md = ev.target.closest("[data-md]");
    if (mm) {
      MOIS = new Date(MOIS.getFullYear(), MOIS.getMonth() + Number(mm.dataset.mm), 1, 12);
      if (VUE === "liste") { VUE = "mois"; ecrire("agenda-vue", VUE); }   // « À venir » n'a pas de mois : on montre le mois choisi
      const dernier = new Date(MOIS.getFullYear(), MOIS.getMonth() + 1, 0).getDate();
      REF = VUE === "mois" ? new Date(MOIS) : new Date(MOIS.getFullYear(), MOIS.getMonth(), Math.min(REF.getDate(), dernier), 12);
      miniCal();
      Promise.resolve(charger(false)).then(() => { if (!$("mcal").hidden) miniCal(); });
      return;
    }
    if (ev.target.closest("[data-mvue]")) { VUE = "mois"; ecrire("agenda-vue", VUE); REF = new Date(MOIS); ouvrirMini(false); charger(false); return; }
    if (md) { REF = versDate(md.dataset.md); REF.setHours(12, 0, 0, 0); if (VUE === "liste") { VUE = "jour"; ecrire("agenda-vue", VUE); } ouvrirMini(false); charger(false); }
  });
  document.addEventListener("click", ev => { if (!$("mcal").hidden && !ev.target.closest("#mcal")) ouvrirMini(false); });
  document.addEventListener("keydown", ev => { if (ev.key === "Escape" && !$("mcal").hidden) ouvrirMini(false); });

  $("b-prec").onclick = () => bouger(-1);
  $("b-suiv").onclick = () => bouger(1);
  $("b-auj").onclick = () => { REF = new Date(); REF.setHours(12, 0, 0, 0); charger(false); };
  $("b-menu").onclick = () => { if (SESSION) menu("compte"); };
  $("b-param").onclick = () => { if (SESSION) menu("param"); };
  $("b-creer").onclick = () => formulaire(null, VUE === "jour" ? iso(REF) : null);
  document.querySelectorAll(".vues button").forEach(b => b.onclick = () => { VUE = b.dataset.vue; ecrire("agenda-vue", VUE); charger(false); });
  $("filtres").addEventListener("click", ev => {
    const b = ev.target.closest("[data-filtre]"); if (!b) return;
    const k = b.dataset.filtre; FILTRE.has(k) ? FILTRE.delete(k) : FILTRE.add(k); rendre();
  });
  $("vue").addEventListener("click", ev => {
    const o = ev.target.closest("[data-occ]");
    if (o) { ev.stopPropagation(); const x = trouverOcc(o.dataset.occ); if (x) detail(x); return; }
    if (ev.target.closest("[data-vueliste]")) { VUE = "liste"; charger(false); return; }
    const a = ev.target.closest("[data-ajout]"); if (a) { formulaire(null, a.dataset.ajout); return; }
    /* Vue mois : le numéro du jour ou « +N » ouvrent la vue Jour (toute la case sur téléphone) ;
       ailleurs dans la case, nouvel événement ce jour-là, et on reste sur le mois. */
    const j = ev.target.closest("[data-jourmois]");
    if (j) {
      /* Téléphone : case vide = nouvel événement ce jour-là ; case avec des événements = vue Jour (les barres de couleur
         sont trop fines pour être touchées une à une). */
      const tel = matchMedia("(max-width: 640px)").matches;
      if (ev.target.closest(".n, .plus") || (tel && j.querySelector(".ev"))) { REF = versDate(j.dataset.jourmois); REF.setHours(12); VUE = "jour"; charger(false); }
      else formulaire(null, j.dataset.jourmois);
    }
  });
  $("code-ok").onclick = () => entrer($("code-in").value);
  $("code-in").addEventListener("keydown", e => { if (e.key === "Enter") entrer($("code-in").value); });
  addEventListener("hashchange", () => { const avant = lire("pav-agenda-code"); lireCodeAdresse(); const ap = lire("pav-agenda-code"); if (ap && ap !== avant) entrer(ap); else if (VOIR && SESSION) ouvrirVoir(); });
  /* Retour sur l'onglet : les autres utilisateurs ont peut-être ajouté des événements. */
  document.addEventListener("visibilitychange", () => { if (!document.hidden && SESSION) charger(true); });

  /* ── Démarrage ─────────────────────────────────────────────────────────── */
  (async function demarrer() {
    lireCodeAdresse();
    // Configuration : la copie gardée sur l'appareil sert tout de suite ; la version du site est relue en arrière-plan
    // (elle sert au prochain démarrage). Sans copie : on attend config.json (3 s au plus grâce au service worker).
    const relire = () => fetch("config.json", { cache: "no-cache" }).then(r => r.ok ? r.json() : null).then(c => { if (c) ecrire("pav-agenda-conf", JSON.stringify(c)); return c; }).catch(() => null);
    let cg = null; try { cg = JSON.parse(lire("pav-agenda-conf") || "null"); } catch {}
    if (window.PAV_AGENDA_CONF) CONF = window.PAV_AGENDA_CONF;
    else if (cg && !/[?&#]demo\b/.test(location.href)) { CONF = cg; relire(); }
    else CONF = (await relire()) || {};
    window.PAV_AGENDA_CONF_LU = CONF; // lu par le serveur simulé (règles de la commune)
    DEMO = /[?&#]demo\b/.test(location.href) || CONF.demo === true || (!endpoint() && typeof window.PAV_AGENDA_DEMO === "function");
    if (DEMO) { $("demo").hidden = false; if (!lire("pav-agenda-code")) ecrire("pav-agenda-code", "DEMO-000001"); }
    const nom = (CONF.commune && CONF.commune.nom) || "";
    const titre = P("titre") || (nom ? "Agenda — " + nom : "Agenda mairie");
    $("t-commune").textContent = titre;
    document.title = P("titre") || (nom ? "Agenda " + nom : "Agenda mairie");
    if (/^#[0-9a-f]{6}$/i.test(P("couleur") || "")) {
      document.documentElement.style.setProperty("--brand", P("couleur"));
      /* Texte des boutons pleins : blanc sur une couleur foncée, foncé sur une couleur claire (lisible en mode clair comme sombre). */
      const h = P("couleur").slice(1), lum = [0, 2, 4].map(i => parseInt(h.substr(i, 2), 16) / 255).map(c => c <= .03928 ? c / 12.92 : Math.pow((c + .055) / 1.055, 2.4));
      document.documentElement.style.setProperty("--brand-ink", (.2126 * lum[0] + .7152 * lum[1] + .0722 * lum[2]) > .4 ? "#14201A" : "#FFFFFF");
    }
    { const m = document.querySelector('meta[name="theme-color"]'), cadre = P("couleur_cadre"); if (m) m.content = /^#[0-9a-f]{6}$/i.test(cadre || "") ? cadre : "#E8B000"; }
    if (P("logo")) { const i = document.createElement("img"); i.src = P("logo"); i.alt = ""; i.className = "logo"; i.onerror = () => i.remove(); $("t-commune").parentNode.before(i); }
    if (!VUES.includes(VUE)) VUE = matchMedia("(max-width: 640px)").matches ? (P("vue_mobile") || "liste") : (P("vue_bureau") || "mois");
    if (!VUES.includes(VUE)) VUE = "mois";
    const c = lire("pav-agenda-code");
    if (c) entrer(c); else ecranCode();
    surveillerVersion();
    if ("serviceWorker" in navigator && !DEMO) navigator.serviceWorker.register("sw.js").catch(() => {});
    /* INSTALL est défini plus bas : on attend la fin du chargement du script (sinon « Cannot access INSTALL before initialization » quand la config arrive vite). */
    Promise.resolve().then(() => INSTALL.demarrer());
  })();

  /* ── Installation sur l'écran d'accueil (téléphone) ou comme application (ordinateur), comme la collecte.
     Chrome / Edge / Android : la fenêtre d'installation du système. iPhone : le geste à faire.
     Proposée d'office tant que l'agenda n'est pas installé ; « Plus tard » : reproposé 3 jours après. */
  const INSTALL = (() => {
    const b = $("inst"), txt = $("inst-txt"), ok = $("inst-ok"), non = $("inst-non");
    const installe = matchMedia("(display-mode: standalone)").matches || navigator.standalone === true;
    const ios = /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
    const mobile = matchMedia("(max-width: 640px)").matches || /android|iphone|ipad/i.test(navigator.userAgent);
    let invite = null;
    const B = s => `<b style="display:inline">${s}</b>`;
    function preparer(manuel) {
      non.textContent = manuel ? "Fermer" : "Plus tard";
      if (installe) { txt.innerHTML = "L'agenda est déjà installé sur cet appareil : ouvre-le depuis son icône."; ok.textContent = "J'ai compris"; }
      else if (invite) { txt.textContent = mobile ? "Une icône sur l'écran d'accueil : l'agenda s'ouvre en plein écran, comme une vraie application." : "Une icône sur le bureau et dans le menu Démarrer : l'agenda s'ouvre dans sa propre fenêtre."; ok.textContent = "Installer"; }
      else if (ios) { txt.innerHTML = "Touche " + B("Partager") + " (le carré avec une flèche ⬆️) en bas de Safari, puis " + B("« Sur l'écran d'accueil »") + ". Garde ton code : il te sera redemandé une fois."; ok.textContent = "J'ai compris"; }
      else { txt.innerHTML = mobile ? "Ouvre le menu du navigateur (" + B("⋮") + ") puis " + B("« Ajouter à l'écran d'accueil »") + " ou " + B("« Installer l'application »") + "."
        : "Dans Chrome ou Edge : l'icône " + B("Installer") + " à droite de la barre d'adresse, ou le menu " + B("⋮") + " → " + B("« Caster, enregistrer et partager » → « Installer la page en tant qu'application »") + "."; ok.textContent = "J'ai compris"; }
    }
    function ouvrir(manuel) { preparer(manuel); b.hidden = false; }
    function demarrer() {
      if (DEMO) return;
      addEventListener("beforeinstallprompt", e => {
        e.preventDefault(); invite = e;
        if (!b.hidden) preparer(non.textContent === "Fermer");
        else if (!installe && Date.now() - (Number(lire("agenda-install-plus-tard")) || 0) > 3 * 864e5) setTimeout(() => { if (SESSION) ouvrir(false); }, 3000);
      });
      addEventListener("appinstalled", () => { b.hidden = true; invite = null; });
      ok.onclick = () => {
        if (!invite || installe) { b.hidden = true; return; }
        invite.prompt();
        (invite.userChoice || Promise.resolve({})).then(c => { b.hidden = true; invite = null; if (!c || c.outcome !== "accepted") ecrire("agenda-install-plus-tard", String(Date.now())); });
      };
      non.onclick = () => { b.hidden = true; if (non.textContent !== "Fermer") ecrire("agenda-install-plus-tard", String(Date.now())); };
      /* iPhone : pas de fenêtre système, le mode d'emploi s'affiche une fois connecté. */
      if (ios && !installe && Date.now() - (Number(lire("agenda-install-plus-tard")) || 0) > 3 * 864e5) setTimeout(() => { if (SESSION) ouvrir(false); }, 6000);
    }
    return { ouvrir, demarrer };
  })();

  /* ── Nouvelle version (version.json, écrit à chaque diffusion) : bandeau « Mettre à jour », comme la collecte.
     Vérifié chaque minute et au retour sur l'appli. */
  let VERSION = "";
  function surveillerVersion() {
    let vue = null, affiche = false;
    const lireV = () => fetch("version.json?t=" + Date.now(), { cache: "no-store" }).then(r => r.ok ? r.json() : null).then(j => j && j.version ? String(j.version) : null).catch(() => null);
    const verifier = async () => {
      if (affiche || document.hidden) return;
      const v = await lireV(); if (!v) return;
      if (vue === null) { vue = window.__vCharge || v; VERSION = vue; if (v === vue) return; }   // ouvert avec la version gardée : le bandeau propose la nouvelle
      if (v === vue) return;
      affiche = true;
      const b = document.createElement("div"); b.className = "maj"; b.setAttribute("role", "alert");
      b.innerHTML = `🆕 Nouvelle version de l'agenda disponible.<button type="button">Mettre à jour maintenant</button>`;
      b.querySelector("button").onclick = async () => {
        b.querySelector("button").disabled = true;
        await Promise.all(["index.html", "agenda.js", "mock.js", "manifest.webmanifest"].map(f => fetch(f, { cache: "reload" }).catch(() => null)));
        location.replace(location.pathname + "?maj=" + Date.now() + location.hash);
      };
      document.body.appendChild(b);
    };
    verifier();
    setInterval(verifier, 60 * 1000);
    document.addEventListener("visibilitychange", verifier);
    addEventListener("focus", verifier);
  }
})();
