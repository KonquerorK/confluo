// Polices embarquées (aucune ressource distante).
import "@fontsource-variable/inter";
import "@fontsource-variable/geist";
import "@fontsource-variable/ibm-plex-sans";
import "@fontsource-variable/source-sans-3";
import "@fontsource-variable/jetbrains-mono";
import "@fontsource-variable/geist-mono";
import "@fontsource-variable/fira-code";
import "@fontsource/ibm-plex-mono/400.css";
import "@fontsource/ibm-plex-mono/600.css";
import "katex/dist/katex.min.css";
import "./styles/globals.css";
import { QueryClientProvider } from "@tanstack/react-query";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import "./i18n";
import { api, isTauri } from "./lib/api";
import { registerCustomFonts } from "./lib/customFonts";
import { createQueryClient } from "./lib/queries";
import { useUi, type SettingsTab } from "./lib/store";

// Polices personnalisées importées par l'utilisateur (stockage local).
void registerCustomFonts();

const queryClient = createQueryClient();
const root = document.getElementById("root");
if (!root) throw new Error("#root introuvable");

// Navigateur uniquement : `?demo` crée une conversation d'exemple dans le backend simulé.
if (!isTauri() && new URLSearchParams(window.location.search).has("demo")) {
  void (async () => {
    const conv = await api.createConversation("demo/echo-large");
    await api.sendMessage({
      conversationId: conv.id,
      parentId: null,
      text: "Compare les sources cloud et locales en un tableau",
      model: "demo/echo-large",
    });
    useUi.getState().setActiveConversation(conv.id);
  })();
  const params = new URLSearchParams(window.location.search);
  const tab = params.get("settings");
  if (tab) useUi.getState().openSettings(tab as SettingsTab);
  if (params.has("context")) useUi.getState().setContextOpen(true);
  const palette = params.get("palette");
  const theme = params.get("theme");
  if (palette || theme) {
    void api.getSettings().then((s) =>
      api.saveSettings({
        ...s,
        appearance: {
          ...s.appearance,
          palette: palette ?? s.appearance.palette,
          theme: theme === "light" || theme === "dark" ? theme : s.appearance.theme,
        },
      }),
    ).then(() => queryClient.invalidateQueries());
  }
}

// Modèle de dictée local : téléchargement en arrière-plan au premier lancement
// (progression et état visibles dans Réglages → Voix et dans le composer).
if (typeof navigator === "undefined" || navigator.onLine !== false) {
  setTimeout(() => {
    void import("./lib/whisper")
      .then((m) => m.prepareWhisper())
      .catch(() => {
        /* erreur exposée dans le store whisper */
      });
  }, 1500);
}

createRoot(root).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <App />
    </QueryClientProvider>
  </StrictMode>,
);
