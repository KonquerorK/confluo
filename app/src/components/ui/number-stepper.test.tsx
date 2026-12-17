import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { describe, expect, it } from "vitest";
import { NumberStepper } from "./number-stepper";

function Harness({ onChange }: { onChange?: (n: number) => void }) {
  const [value, setValue] = useState(14);
  return (
    <NumberStepper
      label="Taille de police"
      value={value}
      min={10}
      max={24}
      step={2}
      unit="px"
      presets={[
        { label: "12 px", value: 12 },
        { label: "16 px", value: 16 },
      ]}
      onChange={(n) => {
        setValue(n);
        onChange?.(n);
      }}
    />
  );
}

describe("NumberStepper", () => {
  it("augmente, diminue et borne la valeur", async () => {
    const user = userEvent.setup();
    const seen: number[] = [];
    render(<Harness onChange={(n) => seen.push(n)} />);
    const spin = screen.getByRole("spinbutton", { name: "Taille de police" });
    expect(spin).toHaveValue("14");
    await user.click(screen.getByRole("button", { name: "Taille de police : augmenter" }));
    expect(spin).toHaveValue("16");
    await user.click(screen.getByRole("button", { name: "Taille de police : diminuer" }));
    expect(spin).toHaveValue("14");
    expect(seen).toEqual([16, 14]);
    expect(screen.getByText("px")).toBeInTheDocument();
  });

  it("accepte une saisie clavier puis Entrée et applique un préréglage", async () => {
    const user = userEvent.setup();
    render(<Harness />);
    const spin = screen.getByRole("spinbutton", { name: "Taille de police" });
    await user.clear(spin);
    await user.type(spin, "99{Enter}");
    expect(spin).toHaveValue("24");
    await user.clear(spin);
    await user.type(spin, "abc{Escape}");
    expect(spin).toHaveValue("24");
    await user.click(screen.getByRole("button", { name: "12 px" }));
    expect(spin).toHaveValue("12");
    expect(screen.getByRole("button", { name: "12 px" })).toHaveAttribute("aria-pressed", "true");
  });
});
