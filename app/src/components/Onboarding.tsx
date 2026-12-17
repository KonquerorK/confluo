import { useQueryClient } from "@tanstack/react-query";
import { Cloud, HardDrive, RefreshCw } from "lucide-react";
import { useTranslation } from "react-i18next";
import { keys } from "@/lib/queries";
import { useUi } from "@/lib/store";
import { Logo } from "./Logo";
import { Button } from "./ui/button";

export function Onboarding() {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const openSettings = useUi((s) => s.openSettings);
  return (
    <div className="mx-auto flex max-w-xl flex-col items-center gap-6 px-6 py-16 text-center">
      <Logo size={36} />
      <div>
        <h1 className="text-[1.3rem] font-semibold">{t("onboarding.title")}</h1>
        <p className="mt-1 text-[0.9rem] text-muted">{t("onboarding.subtitle")}</p>
      </div>
      <div className="grid w-full gap-3 text-left sm:grid-cols-2">
        <div className="flex flex-col gap-2 rounded-[var(--radius)] border border-border bg-surface p-4">
          <Cloud className="size-5 text-accent-text" />
          <div className="font-medium">{t("onboarding.cloudTitle")}</div>
          <p className="flex-1 text-[0.84rem] text-muted">{t("onboarding.cloudText")}</p>
          <Button variant="accent" onClick={() => openSettings("providers")}>
            {t("onboarding.addProvider")}
          </Button>
        </div>
        <div className="flex flex-col gap-2 rounded-[var(--radius)] border border-border bg-surface p-4">
          <HardDrive className="size-5 text-accent-text" />
          <div className="font-medium">{t("onboarding.localTitle")}</div>
          <p className="text-[0.84rem] text-muted">{t("onboarding.localText")}</p>
          <code className="rounded border border-border bg-bg px-2 py-1 font-mono text-[0.8rem]">ollama serve</code>
          <code className="rounded border border-border bg-bg px-2 py-1 font-mono text-[0.8rem]">ollama pull llama3.2:3b</code>
          <Button onClick={() => void qc.invalidateQueries({ queryKey: keys.models })}>
            <RefreshCw /> {t("onboarding.refresh")}
          </Button>
        </div>
      </div>
    </div>
  );
}
