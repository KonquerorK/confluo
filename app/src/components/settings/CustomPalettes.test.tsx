import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useEffect, useState } from "react";
import { beforeEach, describe, expect, it } from "vitest";
import "../../i18n";
import { applyAppearance } from "@/lib/appearance";
import type { AppearanceSettings, CustomPalette } from "@/lib/contract";
import { CustomPalettes } from "./CustomPalettes";

const base: AppearanceSettings = {
  theme: "dark",
  accent: "#f2622e",
  fontUi: "Inter",
  fontMono: "JetBrains Mono",
  fontSize: 14,
  density: "compact",
  palette: "graphite",
  customPalettes: [],
  animations: false,
};

let current: AppearanceSettings = base;

function Harness({ initial }: { initial?: AppearanceSettings }) {
  const [a, setA] = useState<AppearanceSettings>(initial ?? base);
  current = a;
  useEffect(() => applyAppearance(a), [a]);
  const set = (patch: Partial<AppearanceSettings>) => setA((prev) => ({ ...prev, ...patch }));
  return <CustomPalettes a={a} set={set} />;
}

const existing: CustomPalette = { id: "custom-nuit-1", name: "Nuit bleue", colors: ["#1e3a8a", "#60a5fa"] };

describe("CustomPalettes", () => {
  beforeEach(() => {
    current = base;
    document.documentElement.removeAttribute("data-palette");
    for (const p of ["--c-bg", "--c-surface", "--tone-2", "--tone-3"]) {
      document.documentElement.style.removeProperty(p);
    }
  });

  it("crée une palette de 1 à 3 couleurs avec aperçu en direct puis l'enregistre", async () => {
    const user = userEvent.setup();
    render(<Harness />);

    await user.click(screen.getByRole("button", { name: /Créer une palette/ }));
    await user.type(screen.getByLabelText("Nom de la palette"), "Nuit bleue");

    // 1 couleur par défaut, l'aperçu en direct applique un fond dérivé.
    expect(screen.getAllByLabelText(/Couleur principale/).length).toBeGreaterThan(0);
    expect(document.documentElement.style.getPropertyValue("--c-bg")).toMatch(/^#[0-9a-f]{6}$/);
    expect(document.documentElement.dataset.palette).toMatch(/^custom-/);

    // Ajout d'une deuxième puis d'une troisième couleur ; le bouton disparaît ensuite.
    await user.click(screen.getByRole("button", { name: "Ajouter une couleur" }));
    expect(screen.getByLabelText("Deuxième couleur")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Ajouter une couleur" }));
    expect(screen.getByLabelText("Troisième couleur")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Ajouter une couleur" })).toBeNull();

    await user.click(screen.getByRole("button", { name: /Enregistrer/ }));

    // Enregistrée, sélectionnée et couleur principale reprise en accent.
    expect(current.customPalettes).toHaveLength(1);
    const saved = current.customPalettes[0]!;
    expect(saved.name).toBe("Nuit bleue");
    expect(saved.colors).toHaveLength(3);
    expect(saved.id).toMatch(/^custom-/);
    expect(current.palette).toBe(saved.id);
    expect(current.accent).toBe(saved.colors[0]);
    expect(screen.getByRole("radio", { name: /Nuit bleue/ })).toHaveAttribute("aria-checked", "true");
  });

  it("annule l'édition et restaure l'apparence enregistrée", async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await user.click(screen.getByRole("button", { name: /Créer une palette/ }));
    await user.type(screen.getByLabelText("Nom de la palette"), "Brouillon");
    expect(document.documentElement.dataset.palette).toMatch(/^custom-/);

    await user.click(screen.getByRole("button", { name: "Annuler" }));
    expect(document.documentElement.dataset.palette).toBe("graphite");
    expect(document.documentElement.style.getPropertyValue("--c-bg")).toBe("");
    expect(current.customPalettes).toHaveLength(0);
    expect(screen.queryByRole("radio")).toBeNull();
  });

  it("sélectionne, modifie puis supprime une palette personnalisée", async () => {
    const user = userEvent.setup();
    render(<Harness initial={{ ...base, customPalettes: [existing] }} />);

    const radio = screen.getByRole("radio", { name: /Nuit bleue/ });
    expect(radio).toHaveAttribute("aria-checked", "false");
    await user.click(radio);
    expect(current.palette).toBe(existing.id);
    expect(current.accent).toBe("#1e3a8a");
    expect(document.documentElement.dataset.palette).toBe(existing.id);

    // Modification du nom.
    await user.click(screen.getByRole("button", { name: /Modifier la palette Nuit bleue/ }));
    const name = screen.getByLabelText("Nom de la palette");
    await user.clear(name);
    await user.type(name, "Nuit polaire");
    await user.click(screen.getByRole("button", { name: /Enregistrer/ }));
    expect(current.customPalettes[0]!.name).toBe("Nuit polaire");
    expect(current.customPalettes).toHaveLength(1);

    // Suppression : retour sur la palette par défaut.
    await user.click(screen.getByRole("button", { name: /Supprimer la palette Nuit polaire/ }));
    expect(current.customPalettes).toHaveLength(0);
    expect(current.palette).toBe("graphite");
    expect(document.documentElement.dataset.palette).toBe("graphite");
  });

  it("désactive l'enregistrement tant que le nom est vide", async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await user.click(screen.getByRole("button", { name: /Créer une palette/ }));
    expect(screen.getByRole("button", { name: /Enregistrer/ })).toBeDisabled();
    await user.type(screen.getByLabelText("Nom de la palette"), "Ok");
    expect(screen.getByRole("button", { name: /Enregistrer/ })).toBeEnabled();
  });
});
