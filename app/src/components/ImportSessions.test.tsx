import { QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import "../i18n";
import { resetMock } from "@/lib/mock";
import { createQueryClient } from "@/lib/queries";
import { useUi } from "@/lib/store";
import { ImportSessionsDialog } from "./ImportSessions";

describe("ImportSessionsDialog", () => {
  beforeEach(() => {
    resetMock({ delay: 0 });
    useUi.setState({ activeConversationId: null });
  });

  it("liste les sessions et importe la choisie", { timeout: 20_000 }, async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    render(
      <QueryClientProvider client={createQueryClient()}>
        <ImportSessionsDialog open onClose={onClose} />
      </QueryClientProvider>,
    );
    expect(await screen.findByText("Lis README")).toBeInTheDocument();
    expect(screen.getByText("Greeting Response")).toBeInTheDocument();
    // Filtre par titre.
    await user.type(screen.getByLabelText("Filtrer par titre ou dossier…"), "greeting");
    expect(screen.queryByText("Lis README")).toBeNull();
    await user.click(screen.getByRole("button", { name: "Importer" }));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(useUi.getState().activeConversationId).not.toBeNull();
  });
});
