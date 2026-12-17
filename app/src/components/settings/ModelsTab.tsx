/**
 * Onglet « Modèles » : accès unifié aux sources de modèles (hubs Hugging Face /
 * ModelScope, Ollama, LM Studio, import local) via des sous-onglets.
 */
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { cn } from "@/lib/utils";
import { HubsPanel } from "./HubsPanel";
import { LmStudioModels } from "./LmStudioModels";
import { LocalModels } from "./LocalModels";
import { OllamaModels } from "./OllamaModels";

type SourceTab = "hubs" | "ollama" | "lmstudio" | "local";

export function ModelsTab() {
  const { t } = useTranslation();
  const [tab, setTab] = useState<SourceTab>("hubs");
  const tabs: { id: SourceTab; label: string }[] = [
    { id: "hubs", label: t("models.tabs.hubs") },
    { id: "ollama", label: t("models.tabs.ollama") },
    { id: "lmstudio", label: t("models.tabs.lmstudio") },
    { id: "local", label: t("models.tabs.local") },
  ];

  return (
    <div className="flex flex-col gap-4">
      <div
        role="tablist"
        aria-label={t("models.sources")}
        className="flex flex-wrap gap-1 rounded-[var(--radius)] border border-border bg-bg p-1"
      >
        {tabs.map((x) => (
          <button
            key={x.id}
            type="button"
            role="tab"
            aria-selected={tab === x.id}
            onClick={() => setTab(x.id)}
            className={cn(
              "cf-press rounded px-2.5 py-1 text-[0.82rem] transition-colors",
              tab === x.id ? "bg-surface-2 text-fg shadow-sm" : "text-muted hover:text-fg",
            )}
          >
            {x.label}
          </button>
        ))}
      </div>
      {tab === "hubs" ? <HubsPanel /> : null}
      {tab === "ollama" ? <OllamaModels /> : null}
      {tab === "lmstudio" ? <LmStudioModels /> : null}
      {tab === "local" ? <LocalModels /> : null}
    </div>
  );
}
