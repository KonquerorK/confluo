import { QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it } from "vitest";
import "../i18n";
import { resetMock } from "@/lib/mock";
import { createQueryClient } from "@/lib/queries";
import { CodeFilesPanel } from "./CodeFilesPanel";

function renderPanel(workspace = "C:\\projets\\demo") {
  return render(
    <QueryClientProvider client={createQueryClient()}>
      <CodeFilesPanel workspace={workspace} />
    </QueryClientProvider>,
  );
}

describe("CodeFilesPanel", () => {
  beforeEach(() => resetMock({ delay: 0 }));

  it("parcourt les dossiers et affiche le contenu d'un fichier", async () => {
    const user = userEvent.setup();
    renderPanel();
    expect(await screen.findByRole("button", { name: /src/ })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /README\.md/ })).toBeInTheDocument();
    // Entrer dans src puis ouvrir main.rs.
    await user.click(screen.getByRole("button", { name: /src/ }));
    const main = await screen.findByRole("button", { name: /main\.rs/ });
    await user.click(main);
    expect(await screen.findByText(/fn main\(\)/)).toBeInTheDocument();
    // Fermer l'aperçu revient à la liste du dossier courant.
    await user.click(screen.getByRole("button", { name: "Fermer l'aperçu" }));
    expect(await screen.findByRole("button", { name: /lib\.ts/ })).toBeInTheDocument();
    // Remonter à la racine.
    await user.click(screen.getByRole("button", { name: "Dossier parent" }));
    expect(await screen.findByRole("button", { name: /README\.md/ })).toBeInTheDocument();
  });

  it("édite et enregistre un fichier du projet", async () => {
    const user = userEvent.setup();
    renderPanel();
    await user.click(await screen.findByRole("button", { name: /README\.md/ }));
    expect(await screen.findByText(/# Projet de démonstration/)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Modifier" }));
    const editor = await screen.findByRole("textbox", { name: "Contenu du fichier" });
    await user.clear(editor);
    await user.type(editor, "# Projet modifié");
    await user.click(screen.getByRole("button", { name: "Enregistrer" }));
    expect(await screen.findByRole("status")).toHaveTextContent("Fichier enregistré");
    expect(await screen.findByText(/# Projet modifié/)).toBeInTheDocument();
  });

  it("invite à choisir un dossier de travail", () => {
    renderPanel("");
    expect(screen.getByText(/Choisissez un dossier de travail/)).toBeInTheDocument();
  });
});
