import {
  assertDefined,
  createRecipeFolder,
  DeviceId,
  ensureBookMeta,
  fixedId,
  getRecipes,
  type RecipeCandidate,
  RecipeBookId,
  ServerUrl,
  type UserServerApi,
  UserId,
} from "@recipe-book/shared";
import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router";
import { beforeEach, describe, expect, it, vi } from "vitest";
import * as Y from "yjs";
import { BookDocContext } from "../../contexts/docContext.ts";
import { UserContext, type UserContextValue } from "../../contexts/userContext.ts";
import type { LinkedServer, LinkedServersStore } from "../../hooks/useLinkedServers.ts";
import { fakeUserServer } from "../../server/__tests__/fakeUserServer.ts";
import { flushAsyncEffects } from "../../testUtils.ts";
import { RecipeCreatorPage, type RecipeCreatorPageProps } from "../RecipeCreatorPage.tsx";

// The AI steps have their own tests (ImportModalAi.test.tsx)
vi.mock("../../hooks/useAiServers.ts", () => {
  const none = { servers: [], aiFor: () => undefined };
  return { useAiServers: () => none };
});

const ADA = fixedId(UserId, "ada");
const MAIN = ServerUrl.type.assert("https://main.example.com");
const OTHER = ServerUrl.type.assert("https://other.example.com");
const PAGE = "https://recipes.example.com/banana-bread";
const RECIPE = {
  title: "Banana Bread",
  source_url: PAGE,
  ingredient_lines: [{ raw: "2 cups flour", quantity: 2, unit: "cup", name: "flour" }],
  steps: ["Bake for 60 minutes."],
  labels: [],
} satisfies RecipeCandidate;

let doc: Y.Doc;
let main: ReturnType<typeof fakeUserServer>;
let other: ReturnType<typeof fakeUserServer>;

beforeEach(() => {
  localStorage.clear();
  doc = new Y.Doc();
  ensureBookMeta(doc, { id: fixedId(RecipeBookId, "book"), name: "Family" });
  main = fakeUserServer(MAIN);
  other = fakeUserServer(OTHER);
  for (const server of [main, other]) server.state.session = ADA;
  main.pages.set(PAGE, RECIPE);
});

const linked = (server: ServerUrl, state: "idle" | "logged_out" = "idle"): LinkedServer => ({
  server,
  status: { state },
  device_requests: [],
});

/** A signed-in user with these servers; nothing else about them is read here. */
function userWith(
  servers: LinkedServer[],
  apiFor: (server: ServerUrl) => UserServerApi,
): UserContextValue {
  const never = () => Promise.reject(new Error("not used here"));
  const store: LinkedServersStore = {
    servers,
    licensed: undefined,
    apiFor,
    syncNow: never,
    refreshServerUser: never,
    linkServer: never,
    logIn: never,
    logOut: never,
    unlinkServer: never,
    approveDevice: never,
    declineDevice: never,
  };
  return {
    user: {
      id: ADA,
      name: "Ada",
      device_id: fixedId(DeviceId, "tablet"),
      has_short_password: false,
      created_at: 1,
      last_used_at: 1,
    },
    doc: new Y.Doc(),
    account: undefined,
    deviceOnAccount: true,
    syncFailures: [],
    dismissSyncFailure: () => {},
    rename: never,
    setShortPassword: never,
    switchUser: () => {},
    servers: store,
  };
}

async function setup(
  options: {
    servers?: LinkedServer[];
    apiFor?: (server: ServerUrl) => UserServerApi;
    props?: Partial<RecipeCreatorPageProps>;
  } = {},
) {
  const servers = options.servers ?? [linked(MAIN)];
  const apiFor =
    options.apiFor ?? ((server: ServerUrl) => (server === MAIN ? main.api : other.api));
  const handlers = { onBlank: vi.fn(), onOpenRecipe: vi.fn(), onBack: vi.fn() };
  const view = render(
    <MemoryRouter>
      <UserContext.Provider value={userWith(servers, apiFor)}>
        <BookDocContext.Provider value={{ doc, whenSynced: Promise.resolve() }}>
          <RecipeCreatorPage {...handlers} {...options.props} />
        </BookDocContext.Provider>
      </UserContext.Provider>
    </MemoryRouter>,
  );
  await flushAsyncEffects();
  return { user: userEvent.setup(), ...handlers, ...view };
}

type User = ReturnType<typeof userEvent.setup>;

async function get(user: User, address: string) {
  await user.type(screen.getByLabelText("Address"), address);
  await user.click(screen.getByRole("button", { name: "Get the recipe" }));
}

describe("RecipeCreatorPage", () => {
  it("starts a blank recipe, and goes back", async () => {
    const { user, onBlank, onBack } = await setup();
    await user.click(screen.getByRole("button", { name: "Blank recipe" }));
    await user.click(screen.getByRole("button", { name: "Back" }));

    expect(onBlank).toHaveBeenCalledTimes(1);
    expect(onBack).toHaveBeenCalledTimes(1);
  });

  it("asks for a server to be linked when there is none to read a page", async () => {
    await setup({ servers: [] });

    expect(screen.getByRole("link", { name: "Link a server" })).toHaveAttribute("href", "/profile");
    expect(screen.queryByLabelText("Address")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Blank recipe" })).toBeEnabled();
  });

  it("imports the recipe on a page into the chosen folder, and opens it", async () => {
    const folder = createRecipeFolder(doc, "Baking");
    const { user, onOpenRecipe } = await setup({ props: { initialFolderId: folder.id } });
    await get(user, PAGE);

    expect(
      await screen.findByRole("dialog", { name: "Import from recipes.example.com" }),
    ).toBeInTheDocument();
    expect(getRecipes(doc)).toHaveLength(0);
    await user.click(screen.getByRole("button", { name: "Next" }));
    await user.click(screen.getByRole("button", { name: "Import" }));
    await user.click(await screen.findByRole("button", { name: "Open the recipe" }));

    const [recipe] = getRecipes(doc);
    assertDefined(recipe);
    expect(recipe).toMatchObject({
      title: "Banana Bread",
      source_url: PAGE,
      parent_folder_id: folder.id,
    });
    expect(onOpenRecipe).toHaveBeenCalledWith(recipe.id);
  });

  it("reads the page when Enter is pressed, adding https:// when it is left out", async () => {
    const { user } = await setup();
    await user.type(screen.getByLabelText("Address"), "recipes.example.com/banana-bread{Enter}");

    expect(await screen.findByRole("dialog")).toBeInTheDocument();
  });

  it("keeps the address when the import is cancelled", async () => {
    const { user } = await setup();
    await get(user, PAGE);
    await user.click(await screen.findByRole("button", { name: "Cancel" }));

    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(screen.getByLabelText("Address")).toHaveValue(PAGE);
  });

  it("refuses something that is not a web address without asking the server", async () => {
    const apiFor = vi.fn(() => main.api);
    const { user } = await setup({ apiFor });
    await get(user, "banana bread");

    expect(screen.getByRole("alert")).toHaveTextContent(/Enter the address/);
    expect(screen.getByLabelText("Address")).toHaveAccessibleDescription(/Enter the address/);
    expect(apiFor).not.toHaveBeenCalled();
    await user.type(screen.getByLabelText("Address"), "!");
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("says when the page has no recipe", async () => {
    const { user } = await setup();
    await get(user, "https://example.com/about");

    expect(await screen.findByRole("alert")).toHaveTextContent("No recipe was found on that page.");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("says to log in again when the session has ended", async () => {
    main.state.session = null;
    const { user } = await setup();
    await get(user, PAGE);

    expect(await screen.findByRole("alert")).toHaveTextContent(`Log in to ${MAIN} again`);
  });

  it("says when the server is too old to read pages", async () => {
    const extractRecipe: UserServerApi["extractRecipe"] = async () => ({
      ok: false,
      status: 404,
      error: "Not Found",
    });
    const { user } = await setup({ apiFor: () => ({ ...main.api, extractRecipe }) });
    await get(user, PAGE);

    expect(await screen.findByRole("alert")).toHaveTextContent("It needs an update.");
  });

  it("offers a choice of servers only when there are several, and skips a logged-out one", async () => {
    other.pages.set(PAGE, { ...RECIPE, title: "Other Bread" });
    const { user } = await setup({ servers: [linked(MAIN, "logged_out"), linked(OTHER)] });

    const choice = screen.getByLabelText("Read it with");
    expect(choice).toHaveValue(OTHER);
    await user.selectOptions(choice, MAIN);
    await user.selectOptions(choice, OTHER);
    await get(user, PAGE);
    await user.click(await screen.findByRole("button", { name: "Next" }));

    expect(screen.getByRole("dialog")).toHaveTextContent("Other Bread");
  });

  it("has no server choice with one server", async () => {
    await setup();

    expect(screen.queryByLabelText("Read it with")).not.toBeInTheDocument();
  });

  describe("while the page is being read", () => {
    /** A server that answers only when told to, keeping the signal it was given. */
    function slowServer() {
      const asked: AbortSignal[] = [];
      let answer: () => void = () => {};
      const extractRecipe: UserServerApi["extractRecipe"] = (_request, signal) => {
        assertDefined(signal);
        asked.push(signal);
        return new Promise((resolve) => {
          answer = () => resolve({ ok: true, value: { recipe: RECIPE } });
        });
      };
      return { asked, answer: () => answer(), apiFor: () => ({ ...main.api, extractRecipe }) };
    }

    it("says so, and Cancel drops the answer", async () => {
      const slow = slowServer();
      const { user } = await setup({ apiFor: slow.apiFor });
      await get(user, PAGE);

      expect(screen.getByRole("status")).toHaveTextContent("Reading the page…");
      expect(screen.getByRole("button", { name: "Get the recipe" })).toBeDisabled();
      await user.click(screen.getByRole("button", { name: "Cancel" }));
      expect(slow.asked[0]?.aborted).toBe(true);
      await act(async () => slow.answer());

      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
      expect(screen.getByRole("button", { name: "Get the recipe" })).toBeEnabled();
    });

    it("ends the request when the page is left", async () => {
      const slow = slowServer();
      const { user, unmount } = await setup({ apiFor: slow.apiFor });
      await get(user, PAGE);
      unmount();

      expect(slow.asked[0]?.aborted).toBe(true);
    });
  });
});
