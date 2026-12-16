import { fixedId, ServerUrl, UserId, type BookAccessResponse } from "@recipe-book/shared";
import { render, screen } from "@testing-library/react";
import { MemoryRouter, Outlet, Route, Routes } from "react-router";
import { describe, expect, it, vi } from "vitest";
import { BookServersContext } from "../../contexts/bookServersContext.ts";
import type { BookServer, BookServerSyncStore } from "../../hooks/useBookServerSync.ts";
import Settings from "../settings.tsx";

const SERVER = ServerUrl.type.assert("https://sync.example.com");
const ADA = fixedId(UserId, "ada");

function onServer(at: number): BookServer {
  return {
    server: SERVER,
    on_server: true,
    status: { state: "synced", role: "owner", at },
    access: { members: { [ADA]: { role: "owner", added_at: 1 } }, requests: {}, updated_at: 1 },
    role: "owner",
    my_request: undefined,
  };
}

function store(servers: BookServer[], access: BookServerSyncStore["access"]): BookServerSyncStore {
  const done = async () => null;
  return {
    servers,
    pendingRequests: 0,
    syncNow: vi.fn(),
    shareTo: done,
    requestRole: done,
    withdrawRequest: done,
    approve: done,
    decline: done,
    owners: async () => [],
    access,
  };
}

function Page({ sharing }: { sharing: BookServerSyncStore }) {
  const context = { bookName: "Family recipes", onRename: vi.fn(), onDelete: vi.fn() };
  return (
    <BookServersContext.Provider value={sharing}>
      <MemoryRouter>
        <Routes>
          <Route element={<Outlet context={context} />}>
            <Route index element={<Settings />} />
          </Route>
        </Routes>
      </MemoryRouter>
    </BookServersContext.Provider>
  );
}

describe("Settings", () => {
  it("asks for the members once, not again each time the page draws", async () => {
    const reply = {
      members: [{ user_id: ADA, name: "Ada", username: "ada", role: "owner", added_at: 1 }],
      requests: [],
    } as const satisfies BookAccessResponse;
    const access = vi.fn(async () => reply);
    const { rerender } = render(<Page sharing={store([onServer(1)], access)} />);
    await screen.findByRole("list", { name: `Members on ${SERVER}` });

    // A new sync draws the page again with a new store object, as the live hook does
    rerender(<Page sharing={store([onServer(2)], access)} />);
    rerender(<Page sharing={store([onServer(3)], access)} />);
    await screen.findByRole("list", { name: `Members on ${SERVER}` });

    expect(access).toHaveBeenCalledTimes(1);
  });
});
