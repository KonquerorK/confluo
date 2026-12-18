// Audit réel de l'interface (Edge headless via CDP) : chaque page est ouverte
// dans un onglet isolé ; vérifie présence des éléments (insensible à la casse),
// débordements, contrastes WCAG calculés sur le DOM rendu, absence de curseurs,
// erreurs console, et capture un PNG. Script de vérification temporaire.
import { mkdirSync, writeFileSync } from "node:fs";

const CDP = "http://127.0.0.1:9222";
const BASE = "http://127.0.0.1:1420";
const OUT = process.argv[2] ?? "screenshots";
mkdirSync(OUT, { recursive: true });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

class Session {
  constructor(wsUrl) {
    this.ws = new WebSocket(wsUrl);
    this.id = 0;
    this.pending = new Map();
    this.errors = [];
    this.loaded = false;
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
      } else if (d.method === "Page.loadEventFired") {
        this.loaded = true;
      } else if (d.method === "Runtime.exceptionThrown") {
        this.errors.push(
          "exception: " + d.params.exceptionDetails.text + " " + (d.params.exceptionDetails.exception?.description ?? ""),
        );
      } else if (d.method === "Runtime.consoleAPICalled" && d.params.type === "error") {
        const msg = d.params.args.map((a) => a.value ?? a.description ?? "").join(" ");
        if (!msg.includes("kaspersky")) this.errors.push("console: " + msg);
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
  async eval(expression) {
    const r = await this.send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) {
      throw new Error(r.exceptionDetails.text + " " + (r.exceptionDetails.exception?.description ?? ""));
    }
    return r.result.value;
  }
  async init(width = 1280, height = 860) {
    await this.send("Page.enable");
    await this.send("Runtime.enable");
    await this.send("Emulation.setDeviceMetricsOverride", {
      width,
      height,
      deviceScaleFactor: 1,
      mobile: false,
    });
  }
  async navigate(url) {
    this.loaded = false;
    await this.send("Page.navigate", { url });
    for (let i = 0; i < 60 && !this.loaded; i += 1) await sleep(100);
    // Attend la fin de la transition de thème éventuelle avant de mesurer.
    for (let i = 0; i < 40; i += 1) {
      await sleep(150);
      try {
        const busy = await this.eval(
          `document.documentElement.classList.contains("cf-theme-transition") || !document.querySelector("main, [role='dialog']")`,
        );
        if (!busy && i >= 6) break;
      } catch {
        /* navigation en cours */
      }
    }
    await sleep(600);
  }
  async shot(file) {
    const r = await this.send("Page.captureScreenshot", { format: "png" });
    writeFileSync(file, Buffer.from(r.data, "base64"));
  }
  close() {
    this.ws.close();
  }
}

const AUDIT_JS = `(() => {
  const vis = (el) => {
    const cs = getComputedStyle(el);
    if (cs.visibility === "hidden" || cs.display === "none" || Number(cs.opacity) === 0) return false;
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  };
  const parse = (s) => {
    const m = s.match(/rgba?\\(([^)]+)\\)/);
    if (!m) return null;
    const p = m[1].split(/[,/ ]+/).filter(Boolean).map(Number);
    return { r: p[0], g: p[1], b: p[2], a: p.length > 3 ? p[3] : 1 };
  };
  const lum = ({ r, g, b }) => {
    const ch = [r, g, b].map((v) => {
      const c = v / 255;
      return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * ch[0] + 0.7152 * ch[1] + 0.0722 * ch[2];
  };
  const bgOf = (el) => {
    let cur = el;
    while (cur) {
      const c = parse(getComputedStyle(cur).backgroundColor);
      if (c && c.a > 0.9) return c;
      cur = cur.parentElement;
    }
    return { r: 255, g: 255, b: 255, a: 1 };
  };
  const contrast = (a, b) => {
    const l1 = lum(a), l2 = lum(b);
    return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
  };
  const failures = [];
  let sampled = 0;
  for (const el of document.querySelectorAll("body *")) {
    if (!vis(el)) continue;
    const hasText = [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim().length > 1);
    if (!hasText) continue;
    const cs = getComputedStyle(el);
    const fg = parse(cs.color);
    if (!fg || fg.a < 0.9) continue;
    const size = parseFloat(cs.fontSize);
    const bold = Number(cs.fontWeight) >= 700;
    const need = size >= 24 || (size >= 18.66 && bold) ? 3 : 4.5;
    const ratio = contrast(fg, bgOf(el));
    sampled += 1;
    if (ratio < need) {
      failures.push({
        text: (el.textContent ?? "").trim().slice(0, 40),
        ratio: Math.round(ratio * 100) / 100,
        need,
        color: cs.color,
        size,
        cls: (el.className || "").toString().slice(0, 70),
      });
    }
  }
  failures.sort((a, b) => a.ratio - b.ratio);
  const over = [];
  for (const el of document.querySelectorAll("body *")) {
    if (!vis(el)) continue;
    const r = el.getBoundingClientRect();
    if (r.right > window.innerWidth + 1.5 && r.width < window.innerWidth * 1.5) {
      over.push({ tag: el.tagName, cls: (el.className || "").toString().slice(0, 60), right: Math.round(r.right) });
      if (over.length >= 4) break;
    }
  }
  return {
    text: document.body.innerText,
    ranges: document.querySelectorAll('input[type="range"]').length,
    tips: document.querySelectorAll("[data-tip]").length,
    spinbuttons: document.querySelectorAll('[role="spinbutton"]').length,
    theme: document.documentElement.dataset.theme,
    motion: document.documentElement.dataset.motion,
    docOverflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    overflowers: over,
    sampled,
    failures: failures.slice(0, 6),
    failureCount: failures.length,
  };
})()`;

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

const pages = [
  { name: "models", url: "/?demo&settings=models", expect: ["Hubs", "Hugging Face", "ModelScope", "Ollama", "LM Studio", "Import local"] },
  { name: "mcp", url: "/?demo&settings=mcp", expect: ["Installés", "Catalogue", "Ajout manuel"] },
  { name: "integrations", url: "/?demo&settings=integrations", expect: ["Agents CLI", "API OpenAI", "Personnalisés", "Tester", "Fournisseur personnalisé"] },
  { name: "diagnostics", url: "/?demo&settings=diagnostics", expect: ["Tester un fournisseur", "Effacer le journal", "Chat direct", "Passerelle locale", "Copier en curl"] },
  { name: "appearance-dark", url: "/?demo&settings=appearance", expect: ["Polices personnalisées", "Importer une police", "Taille du texte"] },
  { name: "appearance-light", url: "/?demo&settings=appearance&theme=light", expect: ["Polices personnalisées"] },
  { name: "voice", url: "/?demo&settings=voice", expect: ["Débit de lecture", "Tester"] },
  { name: "chat-light", url: "/?demo&theme=light", expect: ["Confluo", "Entrée pour envoyer"] },
  { name: "general-dark", url: "/?demo&settings=general", expect: ["Apparence", "Modèles"] },
  { name: "providers-light", url: "/?demo&settings=providers&theme=light", expect: ["Apparence", "Modèles"] },
  { name: "server-light", url: "/?demo&settings=server&theme=light", expect: ["Apparence", "Modèles"] },
  { name: "privacy-light", url: "/?demo&settings=privacy&theme=light", expect: ["Apparence", "Modèles"] },
  { name: "models-light", url: "/?demo&settings=models&theme=light", expect: ["Hubs", "Hugging Face", "ModelScope"] },
  { name: "mcp-light", url: "/?demo&settings=mcp&theme=light", expect: ["Installés", "Catalogue", "Ajout manuel"] },
  { name: "integrations-light", url: "/?demo&settings=integrations&theme=light", expect: ["Agents CLI", "API OpenAI", "Tester"] },
  { name: "diagnostics-light", url: "/?demo&settings=diagnostics&theme=light", expect: ["Tester un fournisseur", "Copier en curl"] },
  { name: "voice-light", url: "/?demo&settings=voice&theme=light", expect: ["Débit de lecture", "Tester"] },
  { name: "minuit-light", url: "/?demo&settings=appearance&theme=light&palette=minuit", expect: ["Polices personnalisées"] },
  { name: "sable-dark", url: "/?demo&settings=appearance&palette=sable", expect: ["Polices personnalisées"] },
];

function summarize(name, p, a, missing, errors) {
  return {
    page: name,
    missing: p.expect.filter((x) => !a.text.toLowerCase().includes(x.toLowerCase())),
    ranges: a.ranges,
    tips: a.tips,
    spinbuttons: a.spinbuttons,
    theme: a.theme,
    motion: a.motion,
    overflow: a.docOverflow,
    overflowers: a.overflowers,
    contrast: `${a.failureCount}/${a.sampled}`,
    worst: a.failures.slice(0, 4),
    errors,
  };
}

async function main() {
  const report = [];
  for (const p of pages) {
    const r = await withTab(async (s) => {
      await s.navigate(BASE + p.url);
      const a = await s.eval(AUDIT_JS);
      await s.shot(`${OUT}/${p.name}.png`);
      return summarize(p.name, p, a, [], s.errors.slice(0, 4));
    });
    report.push(r);
  }
  const code = await withTab(async (s) => {
    await s.navigate(BASE + "/");
    await s.eval(`(() => {
      localStorage.setItem("confluo.code.workspace", "C:\\\\projet");
      localStorage.setItem("confluo.code.contextPanel", "1");
      localStorage.setItem("confluo.code.contextFiles", JSON.stringify({ "C:\\\\projet": ["src/lib.rs"] }));
    })()`);
    await s.navigate(BASE + "/?demo");
    await s.eval(`(() => {
      const btn = [...document.querySelectorAll("button")].find((b) => b.textContent.trim() === "Code");
      if (btn) btn.click();
    })()`);
    await sleep(1200);
    const a = await s.eval(AUDIT_JS);
    await s.shot(`${OUT}/code-context.png`);
    return summarize(
      "code-context",
      { expect: ["Contexte", "Mode de permission", "Fenêtre de contexte", "Instructions projet", "Fichiers inclus", "Outils MCP actifs"] },
      a,
      [],
      s.errors.slice(0, 4),
    );
  });
  report.push(code);
  const codeLight = await withTab(async (s) => {
    await s.navigate(BASE + "/");
    await s.eval(`(() => {
      localStorage.setItem("confluo.code.workspace", "C:\\projet");
      localStorage.setItem("confluo.code.contextPanel", "1");
      localStorage.setItem("confluo.code.contextFiles", JSON.stringify({ "C:\\projet": ["src/lib.rs"] }));
    })()`);
    await s.navigate(BASE + "/?demo&theme=light");
    await s.eval(`(() => {
      const btn = [...document.querySelectorAll("button")].find((b) => b.textContent.trim() === "Code");
      if (btn) btn.click();
    })()`);
    await sleep(1200);
    const a = await s.eval(AUDIT_JS);
    await s.shot(`${OUT}/code-context-light.png`);
    return summarize(
      "code-context-light",
      { expect: ["Contexte", "Mode de permission", "Fenêtre de contexte", "Instructions projet", "Fichiers inclus", "Outils MCP actifs"] },
      a,
      [],
      s.errors.slice(0, 4),
    );
  });
  report.push(codeLight);

  // Panneau à onglets du mode Code : diff, tâches et points de contrôle.
  const auditCodePanel = async (name, url, tabText, expect) => {
    const r = await withTab(async (s) => {
      await s.navigate(BASE + "/");
      await s.eval(`(() => {
        localStorage.setItem("confluo.code.workspace", "C:\\\\projet");
        localStorage.setItem("confluo.code.contextPanel", "1");
        localStorage.setItem("confluo.code.contextFiles", "{}");
      })()`);
      await s.navigate(BASE + url);
      await s.eval(`(() => {
        const btn = [...document.querySelectorAll("button")].find((b) => b.textContent.trim() === "Code");
        if (btn) btn.click();
      })()`);
      await sleep(800);
      // Envoie une tâche : le backend simulé émet tâches, point de contrôle et édition.
      await s.eval(`(() => {
        const ta = document.querySelector("textarea");
        const proto = HTMLTextAreaElement.prototype;
        Object.getOwnPropertyDescriptor(proto, "value").set.call(ta, "Explique le projet");
        ta.dispatchEvent(new Event("input", { bubbles: true }));
      })()`);
      await sleep(200);
      await s.eval(`(() => {
        const btn = [...document.querySelectorAll("button")].find((b) => b.getAttribute("aria-label") === "Envoyer");
        if (btn) btn.click();
      })()`);
      for (let i = 0; i < 80; i += 1) {
        const ready = await s.eval(`Boolean(document.querySelector('[aria-label^="Voir le diff"]'))`);
        if (ready) break;
        await sleep(150);
      }
      await s.eval(`(() => {
        const badge = document.querySelector('[aria-label^="Voir le diff"]');
        if (badge) badge.click();
        if (${JSON.stringify(tabText)}) {
          const tab = document.querySelector('[role="tab"][aria-label=' + JSON.stringify(${JSON.stringify(tabText)}) + ']');
          if (tab) tab.click();
        }
      })()`);
      await sleep(400);
      const a = await s.eval(AUDIT_JS);
      await s.shot(`${OUT}/${name}.png`);
      return summarize(name, { expect }, a, [], s.errors.slice(0, 4));
    });
    report.push(r);
  };
  await auditCodePanel("code-diff", "/?demo", null, ["src/demo.ts", "+const demo = true;"]);
  await auditCodePanel("code-diff-light", "/?demo&theme=light", null, ["src/demo.ts", "+const demo = true;"]);
  await auditCodePanel("code-points-light", "/?demo&theme=light", "Points", ["Avant modification de src/demo.ts", "Revenir à ce point"]);
  await auditCodePanel("code-taches-dark", "/?demo", "Tâches", ["Rédiger la réponse", "1 sur 2 terminées"]);
  await auditCodePanel("code-fichiers-dark", "/?demo", "Fichiers", ["README.md", "src", "Cliquez un fichier pour le lire ou l'éditer"]);
  await auditCodePanel("code-terminal-light", "/?demo&theme=light", "Terminal", [
    "Terminal interactif",
    "Aucune commande exécutée dans cette session.",
  ]);

  // Section « Agents (ACP / CLI) » en bas de l'onglet Intégrations.
  const auditAgents = async (name, url) => {
    const r = await withTab(async (s) => {
      await s.navigate(BASE + url);
      await s.eval(`(() => {
        const scrollables = [...document.querySelectorAll('*')].filter((e) => e.scrollHeight > e.clientHeight + 20);
        for (const el of scrollables) el.scrollTop = el.scrollHeight;
      })()`);
      await sleep(700);
      const a = await s.eval(AUDIT_JS);
      await s.shot(`${OUT}/${name}.png`);
      return summarize(name, { expect: ["Agents (ACP / CLI)", "Rovo Dev (démo)", "Ajouter un agent"] }, a, [], s.errors.slice(0, 4));
    });
    report.push(r);
  };
  await auditAgents("agents-dark", "/?demo&settings=integrations");
  await auditAgents("agents-light", "/?demo&settings=integrations&theme=light");
  console.log(JSON.stringify(report, null, 2));
}

main().catch((e) => {
  console.error("AUDIT FAILED:", e);
  process.exit(1);
});
