import { ServerUrl } from "@recipe-book/shared";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import type { AiServerChoice } from "../../../hooks/useServerAiStatus.ts";
import { ImportAiOptions } from "../ImportAiOptions.tsx";

const HOME = ServerUrl.type.assert("https://home.example.com");

function ready(server: ServerUrl): AiServerChoice {
  return {
    server,
    state: "ready",
    status: { available: true, engine: "ollama", jobs: true, license_required: true },
    license: "unlimited (family)",
  };
}

const CALLBACKS = {
  onFailure: vi.fn(),
  onUseAiChange: vi.fn(),
  onOrganizeChange: vi.fn(),
  onInterpretChange: vi.fn(),
  onContainersChange: vi.fn(),
};

function Options() {
  return (
    <ImportAiOptions
      {...CALLBACKS}
      linked
      choice={ready(HOME)}
      useAi
      organize
      interpret={false}
      containers={false}
      canInterpret
    />
  );
}

/** The options before anything is ticked, with `choice` as the AI server. */
function renderUnticked(choice: AiServerChoice) {
  const onFailure = vi.fn();
  const onUseAiChange = vi.fn();
  render(
    <ImportAiOptions
      {...CALLBACKS}
      onFailure={onFailure}
      onUseAiChange={onUseAiChange}
      linked
      choice={choice}
      useAi={false}
      organize={false}
      interpret={false}
      containers={false}
      canInterpret={false}
    />,
  );
  return {
    onFailure,
    onUseAiChange,
    useAi: screen.getByRole("checkbox", { name: "Use server AI" }),
  };
}

describe("ImportAiOptions", () => {
  it("gives each instance its own field ids", () => {
    const { container } = render(
      <>
        <Options />
        <Options />
      </>,
    );

    const ids = [...container.querySelectorAll("input")].map((field) => field.id);
    expect(ids).toHaveLength(8);
    expect(ids.every((id) => id !== "")).toBe(true);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("turns the AI on for a server that can run it", async () => {
    const { useAi, onUseAiChange, onFailure } = renderUnticked(ready(HOME));

    expect(screen.getByText(`On ${HOME}, licensed: unlimited (family)`)).toBeInTheDocument();
    await userEvent.click(useAi);

    expect(onUseAiChange).toHaveBeenCalledExactlyOnceWith(true);
    expect(onFailure).not.toHaveBeenCalled();
  });

  it("says why a server cannot be used, and reports it when AI is asked for", async () => {
    const reason = "It could not be reached.";
    const { useAi, onUseAiChange, onFailure } = renderUnticked({
      server: HOME,
      state: "unusable",
      reason,
    });

    expect(screen.getByText(`${HOME}: ${reason}`)).toBeInTheDocument();
    expect(onFailure).not.toHaveBeenCalled();
    await userEvent.click(useAi);

    expect(onFailure).toHaveBeenCalledExactlyOnceWith({ server: HOME, reason });
    expect(onUseAiChange).not.toHaveBeenCalled();
    expect(useAi).not.toBeChecked();
  });

  it("waits for a server that is still being asked", () => {
    const { useAi } = renderUnticked({ server: HOME, state: "checking" });

    expect(useAi).toBeDisabled();
    expect(screen.getByRole("status")).toHaveTextContent(`Checking ${HOME}…`);
  });
});
