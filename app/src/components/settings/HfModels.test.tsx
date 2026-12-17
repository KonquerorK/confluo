import { QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it } from "vitest";
import "../../i18n";
import { resetMock } from "@/lib/mock";
import { createQueryClient } from "@/lib/queries";
import { formatBytes, HfModels } from "./HfModels";

function renderPanel() {
  return render(
    <QueryClientProvider client={createQueryClient()}>
      <HfModels />
    </QueryClientProvider>,
  );
}

describe("HfModels", () => {
  beforeEach(() => resetMock({ delay: 0 }));

  it("formate les tailles", () => {
    expect(formatBytes(0)).toBe("—");
    expect(formatBytes(2_500_000_000)).toBe("2.3 Go");
    expect(formatBytes(512)).toBe("512 o");
  });

  it("cherche un dépôt, liste les quantizations et télécharge", { timeout: 20_000 }, async () => {
    const user = userEvent.setup();
    renderPanel();
    await user.type(screen.getByLabelText("Rechercher sur Hugging Face"), "llama{Enter}");
    const repo = await screen.findByText("bartowski/Llama-3.2-3B-Instruct-GGUF");
    await user.click(repo);
    expect(await screen.findByText("Q4_K_M")).toBeInTheDocument();
    const [first] = screen.getAllByRole("button", { name: /Télécharger/ });
    if (!first) throw new Error("bouton de téléchargement absent");
    await user.click(first);
    await waitFor(() => expect(screen.getByText(/Terminé/)).toBeInTheDocument(), { timeout: 10_000 });
  });
});
