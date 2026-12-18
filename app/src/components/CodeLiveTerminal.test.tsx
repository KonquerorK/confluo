import { render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import "../i18n";
import { resetMock } from "@/lib/mock";
import { CodeLiveTerminal } from "./CodeLiveTerminal";

const hoisted = vi.hoisted(() => ({
  writes: [] as string[],
  dataHandlers: [] as ((data: string) => void)[],
}));

vi.mock("@xterm/xterm", () => ({
  Terminal: class {
    cols = 80;
    rows = 24;
    loadAddon() {}
    open() {}
    write(data: string) {
      hoisted.writes.push(data);
    }
    onData(cb: (data: string) => void) {
      hoisted.dataHandlers.push(cb);
      return { dispose() {} };
    }
    onResize() {
      return { dispose() {} };
    }
    dispose() {}
  },
}));

vi.mock("@xterm/addon-fit", () => ({
  FitAddon: class {
    fit() {}
  },
}));

describe("CodeLiveTerminal", () => {
  beforeEach(() => {
    resetMock({ delay: 0 });
    hoisted.writes.length = 0;
    hoisted.dataHandlers.length = 0;
  });

  it("ouvre le terminal simulé et transmet la saisie au backend", async () => {
    const { unmount } = render(
      <CodeLiveTerminal workspace={"C:\\projets\\demo"} conversationId="c1" />,
    );
    expect(screen.getByText("Terminal interactif")).toBeInTheDocument();
    await waitFor(() => expect(hoisted.writes.join("")).toContain("terminal simulé"));
    expect(hoisted.dataHandlers.length).toBeGreaterThan(0);
    // Saisie d'une commande : écho et réponse du shell simulé.
    hoisted.dataHandlers[0]!("pwd\r");
    await waitFor(() => expect(hoisted.writes.join("")).toContain("C:\\projets\\demo"));
    unmount();
  });

  it("invite à choisir un dossier sans dossier de travail", () => {
    render(<CodeLiveTerminal workspace="" conversationId={null} />);
    expect(screen.getByText(/Choisissez un dossier de travail/)).toBeInTheDocument();
  });
});
