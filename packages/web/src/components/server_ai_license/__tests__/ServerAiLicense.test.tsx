import {
  fixedId,
  ServerUrl,
  UserId,
  type ApiResult,
  type ServerUserSummary,
} from "@recipe-book/shared";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useCallback, useEffect, useState } from "react";
import { describe, expect, it, vi } from "vitest";
import {
  FAKE_CONTACT_CODE,
  FAKE_LICENSE_KIND,
  fakeServerUsers,
} from "../../../server/__tests__/fakeServerUsers.ts";
import { describeLicense, describeLicenseKind, ServerAiLicense } from "../ServerAiLicense.tsx";

const SERVER = ServerUrl.type.assert("https://sync.example.com");
const ADA = fixedId(UserId, "ada");
const BOB = fixedId(UserId, "bob");

/** A fake server's server users, acting for whoever `session.user` is. */
function fakeServer() {
  const session: { user: UserId } = { user: ADA };
  const authed = async <T,>(run: (userId: UserId) => ApiResult<T>) => run(session.user);
  const usernames = new Map<UserId, string>([
    [ADA, "ada"],
    [BOB, "bob"],
  ]);
  const fake = fakeServerUsers({ authed, usernameOf: (id) => usernames.get(id), now: () => 1_000 });
  return { session, ...fake };
}
type FakeServer = ReturnType<typeof fakeServer>;

/** The section as the profile shows it: it reads the server user again whenever told to. */
function Harness({ fake }: { fake: FakeServer }) {
  const [serverUser, setServerUser] = useState<ServerUserSummary | null | undefined>(undefined);
  const refresh = useCallback(async () => {
    const reply = await fake.methods.serverUser();
    if (reply.ok) setServerUser(reply.value.server_user);
  }, [fake]);
  useEffect(() => {
    void refresh();
  }, [refresh]);
  return (
    <ServerAiLicense
      server={SERVER}
      serverUser={serverUser}
      api={fake.methods}
      onChanged={refresh}
    />
  );
}

async function renderSection(fake: FakeServer) {
  const user = userEvent.setup();
  render(<Harness fake={fake} />);
  await screen.findByRole("button", { name: /Ask for a license|Make a link code/ });
  return user;
}

describe("ServerAiLicense", () => {
  it("asks for a license with a checked email address, and shows it once approved", async () => {
    const fake = fakeServer();
    const user = await renderSection(fake);

    expect(
      screen.getByRole("heading", { name: "Share another book user's license" }),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Ask for a license" })).toBeDisabled();
    expect(screen.getByLabelText("License")).toHaveDisplayValue(
      describeLicenseKind(FAKE_LICENSE_KIND),
    );

    await user.type(screen.getByLabelText("Email address"), "Ada@Example.com");
    await user.click(screen.getByRole("button", { name: "Send a code" }));
    // The first contact made a server user, so linking by code is no longer offered
    expect(await screen.findByText(/Your server user here is ada\./)).toBeInTheDocument();
    expect(screen.queryByLabelText("Link code")).not.toBeInTheDocument();

    await user.type(screen.getByLabelText("Code sent to ada@example.com"), "000000");
    await user.click(screen.getByRole("button", { name: "Check the code" }));
    expect(await screen.findByRole("alert")).toBeInTheDocument();
    await user.clear(screen.getByLabelText("Code sent to ada@example.com"));
    await user.type(screen.getByLabelText("Code sent to ada@example.com"), FAKE_CONTACT_CODE);
    await user.click(screen.getByRole("button", { name: "Check the code" }));

    expect(await screen.findByLabelText("Where an admin can reach you")).toHaveDisplayValue(
      "ada@example.com",
    );
    await user.click(screen.getByRole("button", { name: "Ask for a license" }));
    expect(
      await screen.findByText(/You asked for unlimited on .*An admin of this server will see it\./),
    ).toBeInTheDocument();

    fake.approve(ADA);
    await user.click(screen.getByRole("button", { name: "Check again" }));

    expect(await screen.findByText("You can use Server AI here.")).toBeInTheDocument();
    expect(screen.getByTitle("Server powered! (can use AI features)")).toHaveTextContent("⚡️");
    expect(
      within(screen.getByRole("list", { name: "Your licenses" })).getByText(
        "unlimited, for the group ada",
      ),
    ).toBeInTheDocument();
  });

  it("withdraws a request", async () => {
    const fake = fakeServer();
    const user = await renderSection(fake);
    await user.type(screen.getByLabelText("Email address"), "ada@example.com");
    await user.click(screen.getByRole("button", { name: "Send a code" }));
    await user.type(await screen.findByLabelText(/Code sent to/), FAKE_CONTACT_CODE);
    await user.click(screen.getByRole("button", { name: "Check the code" }));
    await user.click(await screen.findByRole("button", { name: "Ask for a license" }));

    await user.click(await screen.findByRole("button", { name: "Withdraw" }));

    expect(await screen.findByRole("button", { name: "Ask for a license" })).toBeEnabled();
    expect(await fake.methods.licenseRequests()).toMatchObject({
      ok: true,
      value: { requests: [{ status: "withdrawn" }] },
    });
  });

  it("asks for a phone number when that kind is picked", async () => {
    const fake = fakeServer();
    const user = await renderSection(fake);

    await user.selectOptions(screen.getByLabelText("Kind"), "phone");

    expect(screen.getByLabelText("Phone number")).toHaveAttribute("type", "tel");
  });

  it("makes a link code that another book user enters to share the license", async () => {
    const fake = fakeServer();
    fake.grantLicense(ADA, "ada");
    const user = await renderSection(fake);

    await user.click(screen.getByRole("button", { name: "Make a link code" }));
    const code = (await screen.findByRole("status")).querySelector("code")?.textContent;
    if (code === undefined || code === null) throw new Error("No code shown");

    fake.session.user = BOB;
    const { unmount } = render(<Harness fake={fake} />);
    const bobs = await screen.findAllByLabelText("Link code");
    const field = bobs.at(-1);
    if (field === undefined) throw new Error("No link code field");
    await user.type(field, code);
    await user.click(screen.getByRole("button", { name: "Link" }));

    expect(await screen.findAllByText("You can use Server AI here.")).toHaveLength(2);
    unmount();
  });

  it("says why a link code is refused", async () => {
    const fake = fakeServer();
    const user = await renderSection(fake);

    await user.type(screen.getByLabelText("Link code"), "NOPE");
    await user.click(screen.getByRole("button", { name: "Link" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "That code is wrong, used or expired.",
    );
  });

  it("waits for the server to say before offering anything", () => {
    const fake = fakeServer();

    render(
      <ServerAiLicense
        server={SERVER}
        serverUser={undefined}
        api={fake.methods}
        onChanged={async () => {}}
      />,
    );

    expect(screen.getByText("Checking your license…")).toBeInTheDocument();
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });

  it("says why the license could not be checked, and checks again when asked", async () => {
    const user = userEvent.setup();
    const fake = fakeServer();
    const onChanged = vi.fn(async () => {});

    render(
      <ServerAiLicense
        server={SERVER}
        serverUser={undefined}
        serverUserError={`${SERVER} answered 500.`}
        api={fake.methods}
        onChanged={onChanged}
      />,
    );

    expect(screen.getByRole("alert")).toHaveTextContent(
      `Your license could not be checked: ${SERVER} answered 500.`,
    );
    expect(screen.queryByText("Checking your license…")).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Check again" }));
    expect(onChanged).toHaveBeenCalledTimes(1);
  });
});

describe("describing licenses", () => {
  it("names a license's group and end", () => {
    expect(
      describeLicense({
        id: "l",
        kind_name: "family",
        group_name: "Mays",
        starts_at: 0,
        ends_at: Date.UTC(2027, 0, 15, 12),
      }),
    ).toBe(
      `family, for the group Mays, until ${new Date(Date.UTC(2027, 0, 15, 12)).toLocaleDateString()}`,
    );
  });

  it("lists a kind's limits", () => {
    expect(
      describeLicenseKind({
        id: "k",
        name: "starter",
        description: "",
        max_jobs_per_month: 10,
        max_tokens_per_month: null,
        max_concurrent_jobs: 1,
      }),
    ).toBe("starter (10 jobs a month, 1 at once)");
  });
});
