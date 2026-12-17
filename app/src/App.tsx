import { useCallback, useEffect } from "react";
import { useTranslation } from "react-i18next";
import { CommandPalette } from "./components/CommandPalette";
import { ChatView } from "./components/ChatView";
import { CodeView } from "./components/CodeView";
import { SettingsDialog } from "./components/settings/SettingsDialog";
import { Sidebar } from "./components/Sidebar";
import { applyAppearance, watchSystemTheme } from "./lib/appearance";
import { useHotkey } from "./lib/hooks";
import { useChatEvents, useSettings } from "./lib/queries";
import { useUi } from "./lib/store";

export function App() {
  const { i18n } = useTranslation();
  const { data: settings } = useSettings();
  const sidebarOpen = useUi((s) => s.sidebarOpen);
  const mode = useUi((s) => s.mode);
  useChatEvents();

  // Apparence et langue appliquées en direct.
  useEffect(() => {
    if (!settings) return;
    const apply = () => applyAppearance(settings.appearance);
    apply();
    if (settings.appearance.theme !== "system") return;
    return watchSystemTheme(apply);
  }, [settings]);

  useEffect(() => {
    if (settings && i18n.language !== settings.language) void i18n.changeLanguage(settings.language);
    document.documentElement.lang = settings?.language ?? "fr";
  }, [settings, i18n]);

  useHotkey(
    "k",
    useCallback((e: KeyboardEvent) => {
      e.preventDefault();
      const ui = useUi.getState();
      ui.setPaletteOpen(!ui.paletteOpen);
    }, []),
  );
  useHotkey(
    "n",
    useCallback((e: KeyboardEvent) => {
      e.preventDefault();
      useUi.getState().setActiveConversation(null);
    }, []),
  );
  useHotkey(
    "i",
    useCallback((e: KeyboardEvent) => {
      e.preventDefault();
      useUi.getState().toggleContext();
    }, []),
  );
  useHotkey(
    ",",
    useCallback((e: KeyboardEvent) => {
      e.preventDefault();
      useUi.getState().openSettings();
    }, []),
  );

  return (
    <div className="flex h-full">
      {sidebarOpen ? <Sidebar /> : null}
      {mode === "code" ? <CodeView /> : <ChatView />}
      <SettingsDialog />
      <CommandPalette />
    </div>
  );
}
