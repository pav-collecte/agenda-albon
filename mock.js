/* Serveur simulé de l'agenda (mode démonstration et tests).
   Respecte le contrat du webhook n8n « pav-agenda » : mêmes actions, mêmes
   réponses, mêmes refus. Les données restent dans le navigateur (localStorage).
   Actif quand l'adresse contient « demo » (?demo ou #demo), quand config.json
   indique "demo": true, ou quand aucun serveur n'est configuré.
   Codes de test : tout code est accepté, sauf « REFUS… » (pas de droit agenda). */
(function () {
  "use strict";
  const CLE = "pav-agenda-demo";
  const p2 = n => String(n).padStart(2, "0");
  const iso = d => d.getFullYear() + "-" + p2(d.getMonth() + 1) + "-" + p2(d.getDate());
  const ajJ = (d, n) => { const x = new Date(d); x.setDate(x.getDate() + n); return x; };
  const id = p => p + "-" + Math.random().toString(36).slice(2, 8);

  function graines() {
    const auj = new Date(); auj.setHours(0, 0, 0, 0);
    const lun = ajJ(auj, -((auj.getDay() + 6) % 7));
    const d = (n, h) => iso(ajJ(lun, n)) + (h ? "T" + h : "");
    const premierJeudi = (() => { const x = new Date(auj.getFullYear(), auj.getMonth(), 1); while (x.getDay() !== 4) x.setDate(x.getDate() + 1); return x; })();
    const etq = [
      { id: "conseil", nom: "Conseil municipal", couleur: "#1F6B3A" },
      { id: "commission", nom: "Commission", couleur: "#2E7DB8" },
      { id: "permanence", nom: "Permanence", couleur: "#C97A14" },
      { id: "public", nom: "Événement public", couleur: "#B3478A" },
      { id: "travaux", nom: "Travaux", couleur: "#6A716B" }
    ];
    const ev = (o) => Object.assign({ id: id("ev"), journee: "non", lieu: "", description: "", etiquettes: "", groupes: "mairie", participants: "", repetition: "aucune", repetition_fin: "", exceptions: "", auteur: "u1", modifie_par: "", supprime: "non" }, o);
    return {
      groupes: [{ id: "mairie", nom: "Mairie" }],
      utilisateurs: [
        { id: "u1", nom: "Laurent Duc", fonction: "conseiller municipal", code: "DEMO-000001", agenda: "admin" },
        { id: "u2", nom: "Marie Martin", fonction: "adjointe aux affaires scolaires", code: "DEMO-000002" },
        { id: "u3", nom: "Paul Durand", fonction: "secrétaire de mairie" },
        { id: "u4", nom: "Sophie Bernard", fonction: "adjointe à l'urbanisme" }
      ],
      etiquettes: etq,
      salles: [{ id: "salle-conseil", nom: "Salle du conseil", description: "1er étage de la mairie" }, { id: "salle-fetes", nom: "Salle des fêtes", description: "" }],
      evenements: [
        ev({ titre: "Conseil municipal", debut: iso(premierJeudi) + "T20:00", fin: iso(premierJeudi) + "T22:30", lieu: "Salle du conseil", etiquettes: "conseil", repetition: "mensuel_jour", participants: "u1,u2,u3,u4", description: "Ordre du jour envoyé 5 jours avant." }),
        ev({ titre: "Permanence des élus", debut: d(5, "09:30"), fin: d(5, "11:30"), lieu: "Mairie, bureau du maire", etiquettes: "permanence", repetition: "hebdo", auteur: "u3" }),
        ev({ titre: "Commission urbanisme", debut: d(1, "18:00"), fin: d(1, "19:30"), lieu: "Salle des commissions", etiquettes: "commission", participants: "u1,u4", auteur: "u4" }),
        ev({ titre: "Réfection de la voirie, rue du Dauphiné", debut: d(2), fin: d(4), journee: "oui", etiquettes: "travaux", description: "Circulation alternée." }),
        ev({ titre: "Marché de Noël", debut: d(12, "10:00"), fin: d(12, "18:00"), lieu: "Place de la mairie", etiquettes: "public,commission", participants: "u2" }),
        ev({ titre: "Rendez-vous architecte des bâtiments de France", debut: d(3, "14:00"), fin: d(3, "15:00"), lieu: "Mairie", etiquettes: "", participants: "u4,u3", auteur: "u3" })
      ],
      jetons: {}
    };
  }
  /* Copie en mémoire : la démonstration marche aussi quand le navigateur refuse localStorage. */
  let MEM = null;
  const charger = () => { if (MEM) return MEM; try { const d = JSON.parse(localStorage.getItem(CLE) || "null"); if (d && d.evenements) return (MEM = d); } catch {} MEM = graines(); sauver(MEM); return MEM; };
  const sauver = d => { MEM = d; try { localStorage.setItem(CLE, JSON.stringify(d)); } catch {} };
  const pause = ms => new Promise(r => setTimeout(r, ms));
  const refus = (motif) => { const e = new Error(motif); e.refus = true; return e; };

  /* Réponses copiées, comme si elles venaient du réseau : l'appli ne doit jamais modifier les données du « serveur » par accident. */
  window.PAV_AGENDA_DEMO = async function (corps) { return JSON.parse(JSON.stringify(await traiter(JSON.parse(JSON.stringify(corps))))); };
  async function traiter(corps) {
    await pause(120);
    const code = String(corps.code || "").toUpperCase();
    if (!code) throw refus("Code d'accès manquant.");
    if (/^REFUS/.test(code)) throw refus("Ce code n'a pas accès à l'agenda : demande à la mairie de cocher « Agenda » sur ton accès.");
    const D = charger();
    const moi = D.utilisateurs.find(u => u.code === code) || D.utilisateurs[0];
    const visible = e => e.prive === "oui" ? (e.auteur === moi.id || String(e.participants || "").split(",").includes(moi.id)) : String(e.groupes || "").split(",").some(g => ["mairie"].includes(g));
    const SEC = window.__sec = window.__sec || { urgence: false, sauvegardes: [], papiers: [], fichiers: {}, email: "" };
    if (SEC.urgence && !["session", "lister", "pj-lire", "urgence", "drive", "menage-lister"].includes(corps.action) && !/^secours-/.test(corps.action)) return { ok: false, urgence: true, motif: "🚨 Mode urgence : l'agenda est en lecture seule pour le moment." };
    switch (corps.action) {
      case "urgence": SEC.urgence = corps.actif === true; return { ok: true, urgence: SEC.urgence };
      case "secours-email": SEC.email = corps.email || ""; return { ok: true, email: SEC.email };
      case "secours-nuit": case "secours-papier": { const id = "drv" + Math.random().toString(36).slice(2, 12) + "xx", pdf = corps.action === "secours-papier";
        SEC.fichiers[id] = pdf ? btoa("%PDF-1.4\n%%EOF") : btoa(unescape(encodeURIComponent(JSON.stringify({ v: 1, onglets: { Agenda_Evenements: [["id"]].concat(D.evenements.map(e => [e.id])) } }))));
        return { ok: true, nb: D.evenements.length, pj: { id: "sec", nom: pdf ? "Agenda.pdf" : "Sauvegarde agenda.json", drive: id, sorte: pdf ? "papier" : "sauvegarde" } }; }
      case "secours-noter": { (corps.sorte === "papier" ? SEC.papiers : SEC.sauvegardes).unshift({ le: new Date().toISOString(), nom: corps.nom, drive: corps.drive, nb: { evenements: D.evenements.length } }); return { ok: true, jeter: [], envoyer: corps.sorte === "papier" ? SEC.email : "" }; }
      case "secours-envoyer": return { ok: true, envoye: SEC.email };
      case "secours-liste": return { ok: true, urgence: SEC.urgence, email: SEC.email, sauvegardes: SEC.sauvegardes, papiers: SEC.papiers };
      case "secours-lire": return { ok: true, contenu64: SEC.fichiers[corps.drive] };
      case "secours-restaurer": return { ok: true, bilan: { Agenda_Evenements: corps.cliche.onglets.Agenda_Evenements.length - 1 } };
      case "session":
        return { ok: true, id: moi.id, nom: moi.nom, groupes: ["mairie"], admin: moi.agenda === "admin" };
      case "lister": {
        /* Le vrai serveur ne renvoie que les événements qui touchent la période
           (ou une série encore active) et visibles par les groupes de l'utilisateur. */
        const du = corps.du || "0000", au = corps.au || "9999";
        const ev = D.evenements.filter(e => e.supprime !== "oui" && visible(e) && (
          (e.repetition && e.repetition !== "aucune") ? (e.debut.slice(0, 10) <= au && (!e.repetition_fin || e.repetition_fin >= du))
            : (e.debut.slice(0, 10) <= au && (e.fin || e.debut).slice(0, 10) >= du)));
        return { ok: true, urgence: !!(window.__sec || {}).urgence, codeCommun: true, evenements: JSON.parse(JSON.stringify(ev)), etiquettes: D.etiquettes, groupes: D.groupes, salles: D.salles || [],
          utilisateurs: D.utilisateurs.map(u => ({ id: u.id, nom: u.nom, fonction: u.fonction })) };
      }
      case "enregistrer": {
        const e = Object.assign({}, corps.evenement || {});
        if (!String(e.titre || "").trim()) return { ok: false, motif: "Titre manquant." };
        if (!e.debut) return { ok: false, motif: "Date de début manquante." };
        const maint = new Date().toISOString();
        if (Array.isArray(e.pj)) e.pj = e.pj.length ? JSON.stringify(e.pj) : "";
        if (e.id) {
          const i = D.evenements.findIndex(x => x.id === e.id);
          if (i < 0 || D.evenements[i].supprime === "oui") return { ok: false, motif: "Cet événement a été supprimé entre-temps." };
          if (e.pj === undefined) e.pj = D.evenements[i].pj || "";
          e.auteur = D.evenements[i].auteur; e.cree_le = D.evenements[i].cree_le; e.modifie_le = maint; e.modifie_par = moi.id; e.supprime = "non";
          D.evenements[i] = e;
        } else { e.id = id("ev"); e.auteur = moi.id; e.cree_le = maint; e.modifie_le = maint; e.modifie_par = moi.id; e.supprime = "non"; D.evenements.push(e); }
        sauver(D); return { ok: true, evenement: e };
      }
      /* Pièces jointes : gardées en mémoire seulement (perdues au rechargement de la démo). */
      case "pj-ajouter": {
        const sha = Array.from({ length: 40 }, () => "0123456789abcdef"[Math.floor(Math.random() * 16)]).join("");
        (window.__pjDemo = window.__pjDemo || {})[sha] = corps.contenu64;
        return { ok: true, pj: { id: id("pj"), nom: corps.nom, type: corps.type || "", taille: Math.floor(String(corps.contenu64 || "").length * 3 / 4), sha } };
      }
      case "pj-lire": {
        const e = D.evenements.find(x => x.id === corps.evenement); let l = []; try { l = JSON.parse((e && e.pj) || "[]"); } catch {}
        const p = l.find(x => x.id === corps.pj), c = p && (window.__pjDemo || {})[p.sha];
        if (!c) return { ok: false, motif: "Pièce jointe introuvable (en démonstration, les fichiers ne sont pas gardés après rechargement)." };
        return { ok: true, nom: p.nom, type: p.type, contenu64: c };
      }
      case "drive":
      case "drive-partager": {
        const P = window.__driveDemo = window.__driveDemo || [{ email: "pav.collecte@gmail.com", role: "owner" }];
        if (corps.action === "drive-partager") P.push({ email: String(corps.email).toLowerCase(), role: corps.role === "reader" ? "reader" : "writer" });
        return { ok: true, nom: "PAV Agenda — Démo", dossier: "demo", lien: "https://drive.google.com/", partages: P, partage: corps.email || "" };
      }
      case "supprimer": {
        const e = D.evenements.find(x => x.id === corps.id);
        if (!e) return { ok: false, motif: "Événement introuvable." };
        if (moi.agenda !== "admin" && e.auteur !== moi.id) return { ok: false, motif: "Seul le créateur de l'événement ou un administrateur de l'agenda peut le supprimer." };
        if (corps.date) e.exceptions = [e.exceptions, corps.date].filter(Boolean).join(",");
        else e.supprime = "oui";
        e.modifie_par = moi.id; e.modifie_le = new Date().toISOString();
        sauver(D); return { ok: true };
      }
      case "salle": {
        if (moi.agenda !== "admin") return { ok: false, motif: "Seuls les administrateurs de l'agenda gèrent les salles." };
        D.salles = D.salles || [];
        const ex = corps.id && D.salles.find(x => x.id === corps.id);
        if (corps.id && !ex) return { ok: false, motif: "Salle introuvable." };
        if (corps.supprimer) { D.salles = D.salles.filter(x => x.id !== corps.id); sauver(D); return { ok: true }; }
        const nom = String(corps.nom || "").trim(); if (!nom) return { ok: false, motif: "Nom de salle manquant." };
        if (D.salles.some(x => x.id !== corps.id && x.nom.toLowerCase() === nom.toLowerCase())) return { ok: false, motif: "Cette salle existe déjà." };
        let s = ex; if (s) { s.nom = nom; s.description = corps.description || ""; } else { s = { id: id("salle"), nom, description: corps.description || "" }; D.salles.push(s); }
        sauver(D); return { ok: true, salle: s };
      }
      case "etiquette": {
        const regle = ((window.PAV_AGENDA_CONF_LU || {}).agenda || {}).etiquettes_creation;
        if (regle === "admin" && moi.agenda !== "admin") return { ok: false, motif: "Seuls les administrateurs de l'agenda créent et modifient les étiquettes." };
        if (corps.supprimer) {
          if (moi.agenda !== "admin") return { ok: false, motif: "Seuls les administrateurs de l'agenda suppriment les étiquettes." };
          D.etiquettes = D.etiquettes.filter(t => t.id !== corps.id);
          D.evenements.forEach(e => { e.etiquettes = String(e.etiquettes || "").split(",").filter(x => x && x !== corps.id).join(","); });
          sauver(D); return { ok: true };
        }
        const nom = String(corps.nom || "").trim(); if (!nom) return { ok: false, motif: "Nom d'étiquette manquant." };
        if (D.etiquettes.some(t => t.id !== corps.id && t.nom.toLowerCase() === nom.toLowerCase())) return { ok: false, motif: "Cette étiquette existe déjà." };
        let t = corps.id && D.etiquettes.find(x => x.id === corps.id);
        if (t) { t.nom = nom; t.couleur = corps.couleur || t.couleur; }
        else { t = { id: id("etq"), nom, couleur: corps.couleur || "#1F6B3A", cree_par: moi.id }; D.etiquettes.push(t); }
        sauver(D); return { ok: true, etiquette: t };
      }
      case "ics-lien":
        return { ok: false, motif: "Le lien d'abonnement sera disponible une fois l'agenda branché sur le serveur de la commune. En attendant, « Télécharger l'agenda (.ics) » donne une copie à importer." };
      default:
        return { ok: false, motif: "Action inconnue : " + corps.action };
    }
  }
})();
