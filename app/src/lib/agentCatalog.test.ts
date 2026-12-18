import { describe, expect, it } from "vitest";
import {
  AGENT_TEMPLATES,
  argsToLines,
  commandToLine,
  envToLines,
  lineToCommand,
  linesToArgs,
  linesToEnv,
} from "./agentCatalog";

describe("agentCatalog", () => {
  it("convertit arguments et variables entre le formulaire et la définition", () => {
    expect(linesToArgs("rovodev\n\n acp \n")).toEqual(["rovodev", "acp"]);
    expect(argsToLines(["a", "b"])).toBe("a\nb");
    expect(linesToEnv("CLE=valeur\nSECRET=secret:token\nignore")).toEqual({
      CLE: "valeur",
      SECRET: "secret:token",
    });
    expect(envToLines({ A: "1", B: "secret:x" })).toBe("A=1\nB=secret:x");
    expect(lineToCommand(" acli  rovodev auth ")).toEqual(["acli", "rovodev", "auth"]);
    expect(commandToLine(["acli", "rovodev", "acp"])).toBe("acli rovodev acp");
  });

  it("propose le modèle Rovo Dev en ACP", () => {
    const rovo = AGENT_TEMPLATES.find((t) => t.id === "rovodev");
    expect(rovo).toBeDefined();
    expect(rovo?.def.kind).toBe("acp");
    expect(rovo?.def.command).toBe("acli");
    expect(rovo?.def.args).toEqual(["rovodev", "acp"]);
    expect(rovo?.def.auth?.login).toEqual(["acli", "rovodev", "auth", "login"]);
  });
});
