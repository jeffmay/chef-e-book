import { ServerUrl } from "@recipe-book/shared";
import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { AiServerChoice } from "../../../hooks/useServerAiStatus.ts";
import { ImportAiOptions } from "../ImportAiOptions.tsx";

const HOME = ServerUrl.type.assert("https://home.example.com");
const WORK = ServerUrl.type.assert("https://work.example.com");

function ready(server: ServerUrl): AiServerChoice {
  return {
    server,
    state: "ready",
    status: { available: true, engine: "ollama", jobs: true, license_required: true },
    license: "unlimited (family)",
  };
}

function Options() {
  return (
    <ImportAiOptions
      choices={[ready(HOME), ready(WORK)]}
      server={HOME}
      onServerChange={vi.fn()}
      useAi
      organize
      interpret={false}
      containers={false}
      canInterpret
      onUseAiChange={vi.fn()}
      onOrganizeChange={vi.fn()}
      onInterpretChange={vi.fn()}
      onContainersChange={vi.fn()}
    />
  );
}

describe("ImportAiOptions", () => {
  it("gives each instance its own field ids", () => {
    const { container } = render(
      <>
        <Options />
        <Options />
      </>,
    );

    const ids = [...container.querySelectorAll("input, select")].map((field) => field.id);
    expect(ids).toHaveLength(10);
    expect(ids.every((id) => id !== "")).toBe(true);
    expect(new Set(ids).size).toBe(ids.length);
    // Each "Server" label names its own select
    const selects = screen.getAllByLabelText("Server");
    expect(selects).toHaveLength(2);
    expect(selects[0]).not.toBe(selects[1]);
  });

  it("names each server once beside why it cannot be used", () => {
    render(
      <ImportAiOptions
        choices={[
          { server: HOME, state: "unusable", reason: "It could not be reached." },
          { server: WORK, state: "unusable", reason: "Ollama is not reachable." },
        ]}
        server={null}
        onServerChange={vi.fn()}
        useAi={false}
        organize={false}
        interpret={false}
        containers={false}
        canInterpret={false}
        onUseAiChange={vi.fn()}
        onOrganizeChange={vi.fn()}
        onInterpretChange={vi.fn()}
        onContainersChange={vi.fn()}
      />,
    );

    expect(screen.getByText(`${HOME}: It could not be reached.`)).toBeInTheDocument();
    expect(screen.getByText(`${WORK}: Ollama is not reachable.`)).toBeInTheDocument();
  });
});
