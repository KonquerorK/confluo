// Parcours utilisateur réels dans le navigateur (Edge headless via CDP) sur le
// backend simulé : envoi de message, téléchargement de hub, catalogue MCP,
// fournisseur personnalisé, contrôles d'apparence, réglage voix, mode Code.
// Script de vérification temporaire.
const CDP = "http://127.0.0.1:9222";
const BASE = "http://127.0.0.1:1420";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const H = `
const byAria = (l) => [...document.querySelectorAll("[aria-label]")].find((e) => e.getAttribute("aria-label") === l);
const byText = (sel, t) => [...document.querySelectorAll(sel)].find((e) => e.textContent.trim() === t);
const field = (label) => {
  const direct = [...document.querySelectorAll("[aria-label]")].find((e) => e.getAttribute("aria-label") === label);
  if (direct) return direct;
  const lab = [...document.querySelectorAll("label")].find((l) => l.textContent.trim() === label);
  if (lab) {
    const id = lab.getAttribute("for");
    if (id) return document.getElementById(id);
    const inner = lab.querySelector("input, textarea, select");
    if (inner) return inner;
  }
  return [...document.querySelectorAll("input, textarea")].find((e) => e.placeholder === label) ?? null;
};
const click = (e) => {
  if (!e) {
    const buttons = [...document.querySelectorAll("button")].map((b) => b.textContent.trim().slice(0, 24)).join(" | ");
    throw new Error("élément introuvable (boutons: " + buttons + ")");
  }
  e.click();
};
const setV = (e, v) => {
  if (!e) throw new Error("champ introuvable");
  const proto = e instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, "value").set.call(e, v);
  e.dispatchEvent(new Event("input", { bubbles: true }));
};
const txt = () => document.body.innerText;
`;

class Session {
  constructor(wsUrl) {
    this.ws = new WebSocket(wsUrl);
    this.id = 0;
    this.pending = new Map();
    this.loaded = false;
    this.errors = [];
  }
  async open() {
    await new Promise((res, rej) => {
      this.ws.onopen = res;
      this.ws.onerror = rej;
    });
    this.ws.onmessage = (m) => {
      const d = JSON.parse(m.data);
      if (d.id) {
        const p = this.pending.get(d.id);
        this.pending.delete(d.id);
        if (d.error) p.reject(new Error(JSON.stringify(d.error)));
        else p.resolve(d.result);
      } else if (d.method === "Page.loadEventFired") this.loaded = true;
      else if (d.method === "Runtime.exceptionThrown")
        this.errors.push(d.params.exceptionDetails.exception?.description ?? d.params.exceptionDetails.text);
      else if (d.method === "Runtime.consoleAPICalled" && d.params.type === "error") {
        const msg = d.params.args.map((a) => a.value ?? a.description ?? "").join(" ");
        if (!msg.includes("kaspersky")) this.errors.push(msg);
      }
    };
  }
  send(method, params = {}) {
    const id = ++this.id;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }
  async raw(expression) {
    const r = await this.send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) {
      throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
    }
    return r.result.value;
  }
  async run(code) {
    return this.raw(`(() => { ${H} ${code} })()`);
  }
  async init() {
    await this.send("Page.enable");
    await this.send("Runtime.enable");
    await this.send("Emulation.setDeviceMetricsOverride", { width: 1280, height: 860, deviceScaleFactor: 1, mobile: false });
  }
  async navigate(url) {
    this.loaded = false;
    await this.send("Page.navigate", { url });
    for (let i = 0; i < 80 && !this.loaded; i += 1) await sleep(100);
    for (let i = 0; i < 50; i += 1) {
      await sleep(150);
      try {
        const ready = await this.raw(
          `!document.documentElement.classList.contains("cf-theme-transition") && !!document.querySelector("main, [role='dialog']")`,
        );
        if (ready && i >= 5) break;
      } catch {
        /* chargement */
      }
    }
    await sleep(400);
  }
  async waitFor(code, label, timeout = 15000) {
    const start = Date.now();
    while (Date.now() - start < timeout) {
      try {
        if (await this.run(`return Boolean(${code});`)) return true;
      } catch {
        /* expression transitoire */
      }
      await sleep(150);
    }
    throw new Error(`délai dépassé : ${label}`);
  }
  async expectText(text, label, timeout = 15000) {
    await this.waitFor(`txt().includes(${JSON.stringify(text)})`, `${label} (texte « ${text} »)`, timeout);
  }
  close() {
    this.ws.close();
  }
}

async function withTab(fn) {
  const t = await (await fetch(`${CDP}/json/new?about:blank`, { method: "PUT" })).json();
  const s = new Session(t.webSocketDebuggerUrl);
  await s.open();
  await s.init();
  try {
    return await fn(s);
  } finally {
    s.close();
    await fetch(`${CDP}/json/close/${t.id}`).catch(() => {});
  }
}

const flows = [
  {
    name: "chat-envoi-et-streaming",
    async run(s) {
      await s.navigate(`${BASE}/?demo`);
      await s.run(`setV(document.querySelector("textarea"), "Test interactif"); return true;`);
      await s.waitFor(`!byAria("Envoyer").disabled`, "bouton Envoyer actif");
      await s.run(`click(byAria("Envoyer")); return true;`);
      await s.expectText("Test interactif", "message envoyé");
      await s.expectText("Réponse simulée à : Test interactif", "réponse simulée", 20000);
      await s.waitFor(`!byAria("Arrêter")`, "fin du flux (bouton Arrêter masqué)", 20000);
      return ["envoi + streaming + fin du flux OK"];
    },
  },
  {
    name: "hub-telechargement-pause-charger",
    async run(s) {
      await s.navigate(`${BASE}/?demo&settings=models`);
      await s.run(`setV(byAria("Rechercher sur Hugging Face"), "llama"); click(byText("button", "Rechercher")); return true;`);
      await s.expectText("bartowski/Llama-3.2-3B-Instruct-GGUF", "résultat de recherche");
      await s.run(`click([...document.querySelectorAll("button")].find((e) => e.textContent.includes("bartowski/Llama-3.2-3B-Instruct-GGUF"))); return true;`);
      await s.waitFor(`[...document.querySelectorAll("span")].some((e) => e.textContent.trim() === "Q4_K_M")`, "quantification");
      await s.run(`const b = [...document.querySelectorAll("button")].filter((e) => e.textContent.trim() === "Télécharger"); click(b[0]); return true;`);
      await s.expectText("En cours", "téléchargement démarré");
      await s.run(`click(byAria("Pause")); return true;`);
      await s.expectText("En pause", "état En pause");
      await s.run(`click(byAria("Reprendre")); return true;`);
      await s.expectText("Importé dans les modèles locaux", "téléchargement terminé", 20000);
      await s.run(`const b = [...document.querySelectorAll("button")].find((e) => e.textContent.trim() === "Charger"); click(b); return true;`);
      await s.expectText("Le modèle est chargé", "chargement du modèle local");
      return ["recherche + téléchargement + pause/reprise + import + chargement OK"];
    },
  },
  {
    name: "mcp-catalogue-et-exemple",
    async run(s) {
      await s.navigate(`${BASE}/?demo&settings=mcp`);
      await s.run(`click(byText('[role="tab"]', "Catalogue")); return true;`);
      await s.expectText("Système de fichiers", "catalogue affiché");
      await s.run(`setV(field("Dossier autorisé"), "C:\\\\Temp"); const b = [...document.querySelectorAll("button")].filter((e) => e.textContent.trim() === "Installer"); click(b[0]); return true;`);
      await s.expectText("Connexion réussie", "test automatique du serveur installé");
      await s.expectText("filesystem", "serveur installé");
      await s.run(`click(byText('[role="tab"]', "Ajout manuel")); return true;`);
      await s.expectText("Exemple prêt à l'emploi", "onglet manuel affiché");
      await s.run(`click(byText("button", "Remplir le formulaire")); return true;`);
      const prefill = await s.run(`return { nom: field("Nom").value, cmd: field("Commande").value };`);
      if (prefill.nom !== "fichiers" || prefill.cmd !== "npx") throw new Error("exemple non prérempli : " + JSON.stringify(prefill));
      await s.run(`click(byText("button", "Enregistrer")); return true;`);
      await s.expectText("Serveur « fichiers » enregistré.", "enregistrement manuel");
      return ["catalogue + test + exemple prérempli + enregistrement OK"];
    },
  },
  {
    name: "integrations-fournisseur-personnalise",
    async run(s) {
      await s.navigate(`${BASE}/?demo&settings=integrations`);
      await s.run(`click(byText("button", "Fournisseur personnalisé")); return true;`);
      await s.run(`setV(field("Nom"), "Mon fournisseur"); setV(field("URL de base"), "https://api.exemple.fr/v1"); setV(field("Modèle par défaut"), "modele-1"); click(byText("button", "Ajouter le fournisseur")); return true;`);
      await s.expectText("Mon fournisseur", "carte personnalisée");
      await s.run(`const card = [...document.querySelectorAll("section")].find((e) => e.textContent.includes("Mon fournisseur")); click([...card.querySelectorAll("button")].find((e) => e.textContent.trim() === "Tester")); return true;`);
      await s.expectText("API joignable · 3 modèles", "test d'endpoint");
      await s.run(`click(byText('[role="tab"]', "Personnalisés")); return true;`);
      const onlyCustom = await s.run(`return txt().includes("Mon fournisseur") && !txt().includes("free-pi-cli");`);
      if (!onlyCustom) throw new Error("filtre Personnalisés incorrect");
      await s.run(`click(byText('[role="tab"]', "Toutes")); setV(byAria("Rechercher un client ou un fournisseur…"), "claw"); return true;`);
      await s.expectText("Claw Code", "recherche claw");
      const filtered = await s.run(`return !txt().includes("free-pi-cli");`);
      if (!filtered) throw new Error("recherche non filtrante");
      return ["ajout + test endpoint + filtre catégorie + recherche OK"];
    },
  },
  {
    name: "apparence-controles-sans-curseur",
    async run(s) {
      await s.navigate(`${BASE}/?demo&settings=appearance`);
      const before = await s.run(`return { val: byAria("Taille du texte").value, fs: getComputedStyle(document.documentElement).getPropertyValue("--font-size").trim() };`);
      if (before.val !== "14" || before.fs !== "14px") throw new Error("taille initiale inattendue " + JSON.stringify(before));
      await s.run(`click(byAria("Taille du texte : augmenter")); return true;`);
      await s.waitFor(`byAria("Taille du texte").value === "15"`, "taille 15 px");
      const after = await s.run(`return { val: byAria("Taille du texte").value, fs: getComputedStyle(document.documentElement).getPropertyValue("--font-size").trim() };`);
      if (after.fs !== "15px") throw new Error("pas de mise à jour px " + JSON.stringify(after));
      await sleep(200);
      await s.run(`click(byText("button", "16 px")); return true;`);
      await s.waitFor(`byAria("Taille du texte").value === "16"`, "préréglage 16 px");
      await s.run(`click(byAria("Animations")); return true;`);
      await s.waitFor(`document.documentElement.dataset.motion === "off"`, "animations coupées");
      await s.run(`click(byText("button", "Minuit").closest("button") ?? byText("button", "Minuit")); return true;`).catch(() => {});
      await s.run(`const r = [...document.querySelectorAll('[role="radio"]')].find((e) => e.textContent.trim() === "Minuit"); click(r); return true;`);
      await s.waitFor(`document.documentElement.dataset.palette === "minuit"`, "palette Minuit");
      await s.run(`const r = [...document.querySelectorAll("button")].find((e) => e.textContent.trim() === "Clair"); click(r); return true;`);
      await s.waitFor(`document.documentElement.dataset.theme === "light"`, "thème clair");
      const accentText = await s.run(`return getComputedStyle(document.documentElement).getPropertyValue("--accent-text").trim();`);
      if (!/^#[0-9a-f]{6}$/i.test(accentText)) throw new Error("--accent-text non calculé : " + accentText);
      return [`stepper ${before.fs} → ${after.fs}, préréglage 16 px, animations off, palette minuit, thème clair, accent-text ${accentText}`];
    },
  },
  {
    name: "voix-debit-sans-curseur",
    async run(s) {
      await s.navigate(`${BASE}/?demo&settings=voice`);
      await s.waitFor(`byAria("Débit de lecture").value === "1.0"`, "débit initial 1.0");
      await s.run(`click(byAria("Débit de lecture : augmenter")); return true;`);
      await s.waitFor(`byAria("Débit de lecture").value === "1.1"`, "débit 1.1");
      await s.run(`click(byText("button", "1,5×")); return true;`);
      await s.waitFor(`byAria("Débit de lecture").value === "1.5"`, "préréglage 1,5×");
      const voices = await s.run(`const sel = document.querySelector("#vo-voice"); return sel ? sel.options.length : -1;`);
      if (voices < 2) throw new Error("voix non listées : " + voices);
      await s.run(`click(byText("button", "Lire un test")); return true;`);
      await sleep(500);
      const alert = await s.run(`return document.querySelector('[role="alert"]')?.textContent ?? "";`);
      if (alert) throw new Error("erreur au test voix : " + alert);
      return [`débit 1.0 → 1.1 → 1.5, ${voices} voix listées, test voix sans erreur`];
    },
  },
  {
    name: "code-contexte-fichiers-et-envoi",
    async run(s) {
      await s.navigate(`${BASE}/`);
      await s.run(`localStorage.setItem("confluo.code.workspace", "C:\\\\projet"); localStorage.setItem("confluo.code.contextPanel", "1"); localStorage.setItem("confluo.code.contextFiles", "{}"); localStorage.removeItem("confluo.code.panelWidth"); return true;`);
      await s.navigate(`${BASE}/?demo`);
      await s.run(`click(byText("button", "Code")); return true;`);
      await s.expectText("feat/v2-lots", "branche Git");
      await s.run(`setV(byAria("Chemin relatif, ex. src/lib.rs"), "src/main.rs"); click(byAria("Inclure ce fichier")); return true;`);
      await s.expectText("src/main.rs", "fichier inclus");
      await s.run(`setV(byAria("Chemin relatif, ex. src/lib.rs"), "absent.txt"); click(byAria("Inclure ce fichier")); return true;`);
      await s.expectText("introuvable", "fichier manquant signalé");
      await s.run(`click(byText("button", "Plan")); return true;`);
      await s.waitFor(`byText("button", "Plan").getAttribute("aria-pressed") === "true"`, "mode Plan actif");
      await s.run(`click(byText("button", "Manuel")); return true;`);
      await s.waitFor(`byText("button", "Manuel").getAttribute("aria-pressed") === "true"`, "mode Manuel actif");
      await s.run(`setV(document.querySelector("textarea"), "Explique le projet"); return true;`);
      await s.waitFor(`!byAria("Envoyer").disabled`, "envoi Code actif");
      await s.run(`click(byAria("Envoyer")); return true;`);
      await s.expectText("Explique le projet", "prompt Code affiché");
      await s.expectText("Réponse simulée à : Explique le projet", "réponse Code", 20000);
      await s.waitFor(`!byAria("Arrêter")`, "fin du flux Code", 20000);
      // Panneau à onglets : diff, tâches, points de contrôle (événements du mode Code).
      await s.waitFor(`byAria("Voir le diff (3 ajoutées, 1 retirées)")`, "badge de diff", 10000);
      await s.run(`click(byAria("Voir le diff (3 ajoutées, 1 retirées)")); return true;`);
      await s.expectText("src/demo.ts", "fichier modifié dans la vue diff");
      await s.expectText("+const demo = true;", "ligne ajoutée du diff");
      await s.run(`document.querySelector('[role="tab"][aria-label="Tâches"]').click(); return true;`);
      await s.expectText("Rédiger la réponse", "tâches du plan");
      await s.run(`document.querySelector('[role="tab"][aria-label="Points"]').click(); return true;`);
      await s.expectText("Avant modification de src/demo.ts", "point de contrôle");
      await s.expectText("Revenir à ce point", "bouton de restauration");
      // Volet redimensionnable au clavier (poignée ARIA).
      await s.run(`(() => { const sep = document.querySelector('[role="separator"][aria-label="Redimensionner le panneau"]'); sep.focus(); sep.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true })); return true; })()`);
      await s.waitFor(`document.querySelector("[data-code-panel]").style.width === "336px"`, "redimensionnement du panneau au clavier");
      // Volet Fichiers : parcours du dossier et aperçu texte.
      await s.run(`document.querySelector('[role="tab"][aria-label="Fichiers"]').click(); return true;`);
      await s.waitFor(`[...document.querySelectorAll("button")].some((b) => b.textContent.includes("README.md"))`, "liste des fichiers du projet");
      await s.run(`[...document.querySelectorAll("button")].find((b) => b.textContent.includes("README.md")).click(); return true;`);
      await s.expectText("# Projet de démonstration", "aperçu du fichier README");
      // Édition puis enregistrement du fichier.
      await s.run(`click(byText("button", "Modifier")); return true;`);
      await s.run(`setV(byAria("Contenu du fichier"), "# Projet modifié"); return true;`);
      await s.run(`click(byText("button", "Enregistrer")); return true;`);
      await s.expectText("Fichier enregistré", "confirmation d'enregistrement");
      await s.expectText("# Projet modifié", "aperçu après enregistrement");
      // Volet Terminal : terminal interactif xterm + état vide de l'historique.
      await s.run(`document.querySelector('[role="tab"][aria-label="Terminal"]').click(); return true;`);
      await s.waitFor(`Boolean(document.querySelector('[data-code-terminal-live] .xterm'))`, "terminal interactif xterm monté");
      await s.waitFor(`(document.querySelector('[data-code-terminal-live]')?.textContent || "").includes("terminal simulé")`, "accueil du terminal simulé");
      await s.expectText("Aucune commande exécutée dans cette session.", "historique de commandes vide");
      // Commentaire de diff envoyé à l'agent.
      await s.run(`document.querySelector('[role="tab"][aria-label="Diff"]').click(); return true;`);
      await s.waitFor(`Boolean(document.querySelector('[data-code-diff] button[aria-label*="+const demo = true;"]'))`, "ligne de diff commentable");
      await s.run(`document.querySelector('[data-code-diff] button[aria-label*="+const demo = true;"]').click(); return true;`);
      await s.run(`setV(byAria("Décrivez la modification souhaitée sur cette ligne…"), "Ajoute un commentaire utile"); return true;`);
      await s.run(`click(byText("button", "Envoyer le commentaire")); return true;`);
      await s.expectText("Commentaire sur src/demo.ts ligne 1", "commentaire de diff envoyé à l'agent", 10000);
      await s.waitFor(`!byAria("Arrêter")`, "fin du tour après commentaire", 20000);
      return [
        "contexte + fichiers inclus/introuvable + modes Plan/Manuel + envoi agent OK",
        "panneau: diff +3 −1, tâches 1/2, point de contrôle restaurable OK",
        "panneau: redimensionnement clavier, volet Fichiers (lecture + édition/enregistrement) et Terminal interactif xterm OK",
        "commentaire de diff transmis à l'agent OK",
      ];
    },
  },
  {
    name: "agents-acp-cli-et-moteur-code",
    async run(s) {
      await s.navigate(`${BASE}/?demo&settings=integrations`);
      await s.expectText("Agents (ACP / CLI)", "section des agents");
      await s.expectText("Rovo Dev (démo)", "agent ACP simulé listé");
      // Test de l'agent ACP (commande + poignée de main).
      await s.run(`(() => {
        const sec = document.querySelector('[data-agents-section]');
        const btn = [...sec.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Tester');
        if (!btn) throw new Error('bouton Tester introuvable');
        btn.click();
      })();`);
      await s.expectText("Connexion ACP réussie.", "test ACP réussi");
      await s.expectText("Protocole ACP : version 1", "version du protocole");
      // Assistant d'ajout : modèle CLI puis enregistrement.
      await s.run(`const sec = document.querySelector('[data-agents-section]'); [...sec.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Ajouter un agent').click(); return true;`);
      await s.run(`const sec = document.querySelector('[data-agents-section]'); [...sec.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Enveloppe CLI').click(); return true;`);
      await s.run(`(() => {
        const sec = document.querySelector('[data-agents-section]');
        setV(sec.querySelector('[aria-label="Identifiant"]'), 'mon-cli');
        setV(sec.querySelector('[aria-label="Nom affiché"]'), 'Mon CLI');
        setV(sec.querySelector('[aria-label="Commande"]'), 'node');
      })();`);
      await s.run(`const sec = document.querySelector('[data-agents-section]'); [...sec.querySelectorAll('button')].find((b) => b.textContent.trim() === "Enregistrer l'agent").click(); return true;`);
      await s.expectText("Mon CLI", "agent CLI enregistré");
      // Mode Code : l'agent devient le moteur de la session.
      await s.run(`localStorage.setItem("confluo.code.workspace", "C:\\\\projet"); return true;`);
      await s.navigate(`${BASE}/?demo`);
      await s.run(`click(byText("button", "Code")); return true;`);
      await s.waitFor(`byAria("Choisir le moteur (agent ou modèle)")`, "sélecteur de moteur");
      await s.run(`byAria("Choisir le moteur (agent ou modèle)").click(); return true;`);
      await s.waitFor(`[...document.querySelectorAll('[cmdk-item]')].some((e) => e.textContent.includes("Rovo Dev (démo)"))`, "agent dans la liste");
      await s.run(`[...document.querySelectorAll('[cmdk-item]')].find((e) => e.textContent.includes("Rovo Dev (démo)")).click(); return true;`);
      await s.expectText("Agent · Rovo Dev (démo)", "pastille agent active");
      await s.run(`setV(document.querySelector("textarea"), "Analyse le projet"); return true;`);
      await s.waitFor(`!byAria("Envoyer").disabled`, "envoi actif avec agent");
      await s.run(`click(byAria("Envoyer")); return true;`);
      await s.expectText("Réponse simulée à : Analyse le projet", "réponse de l'agent simulé", 20000);
      return ["liste + test ACP + ajout CLI + sélection agent en mode Code + envoi OK"];
    },
  },
  {
    name: "diagnostics-journal-et-test-provider",
    async run(s) {
      await s.navigate(`${BASE}/?demo&settings=diagnostics`);
      await s.expectText("Tester un fournisseur", "section de test");
      await s.expectText("demo/confluo-demo", "journal des requêtes");
      await s.expectText("Passerelle locale", "route passerelle");
      await s.run(`
        const el = byAria("Fournisseur à tester");
        Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value").set.call(el, "demo");
        el.dispatchEvent(new Event("change", { bubbles: true }));
        return true;`);
      await s.run(`click(byText("button", "Tester")); return true;`);
      await s.expectText("2 modèles disponibles", "test fournisseur OK", 8000);
      await s.run(`click(byText("button", "Effacer le journal")); return true;`);
      await s.expectText("Aucune requête enregistrée", "journal effacé", 8000);
      return ["journal affiché + test provider démo + effacement OK"];
    },
  },
];

async function main() {
  const results = [];
  for (const f of flows) {
    try {
      const steps = await withTab((s) => f.run(s));
      results.push({ flow: f.name, ok: true, steps });
    } catch (e) {
      results.push({ flow: f.name, ok: false, error: String(e.message ?? e) });
    }
  }
  console.log(JSON.stringify(results, null, 2));
  if (results.some((r) => !r.ok)) process.exit(1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
