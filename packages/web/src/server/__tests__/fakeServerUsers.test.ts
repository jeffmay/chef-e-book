import { fixedId, UserId, type ApiResult } from "@recipe-book/shared";
import { describe, expect, it } from "vitest";
import { FAKE_CONTACT_CODE, FAKE_LICENSE_KIND, fakeServerUsers } from "./fakeServerUsers.ts";

const ADA = fixedId(UserId, "ada");
const BOB = fixedId(UserId, "bob");

function fake() {
  const session: { user: UserId } = { user: ADA };
  const authed = async <T>(run: (userId: UserId) => ApiResult<T>) => run(session.user);
  const usernames = new Map<UserId, string>([
    [ADA, "ada"],
    [BOB, "bob"],
  ]);
  return {
    session,
    ...fakeServerUsers({ authed, usernameOf: (id) => usernames.get(id), now: () => 1_000 }),
  };
}

describe("the fake server's server users", () => {
  it("makes a server user for a first contact, and licenses it once approved", async () => {
    const { methods, approve } = fake();
    expect(await methods.serverUser()).toEqual({ ok: true, value: { server_user: null } });

    const added = await methods.addContact({ kind: "email", value: "Ada@Example.com" });
    if (!added.ok) throw new Error(added.error);
    expect(
      await methods.requestLicense({
        license_kind_id: FAKE_LICENSE_KIND.id,
        contact_id: added.value.contact.id,
      }),
    ).toMatchObject({ ok: false, status: 400 });
    expect(await methods.verifyContact(added.value.contact.id, "000000")).toMatchObject({
      ok: false,
    });
    await methods.verifyContact(added.value.contact.id, FAKE_CONTACT_CODE);
    await methods.requestLicense({
      license_kind_id: FAKE_LICENSE_KIND.id,
      contact_id: added.value.contact.id,
    });
    approve(ADA);

    expect(await methods.serverUser()).toMatchObject({
      ok: true,
      value: { server_user: { username: "ada", licensed: true } },
    });
    expect(await methods.licenseRequests()).toMatchObject({
      ok: true,
      value: { requests: [{ status: "approved" }] },
    });
  });

  it("links another book user with a code, once", async () => {
    const { methods, session } = fake();
    await methods.addContact({ kind: "email", value: "ada@example.com" });
    const code = await methods.makeLinkCode();
    if (!code.ok) throw new Error(code.error);

    session.user = BOB;
    expect(await methods.link(code.value.code)).toMatchObject({
      ok: true,
      value: { server_user: { username: "ada" } },
    });
    await methods.unlink();
    expect(await methods.link(code.value.code)).toMatchObject({ ok: false, status: 400 });
  });

  it("withdraws a pending request, and an earlier one when asking again", async () => {
    const { methods } = fake();
    const added = await methods.addContact({ kind: "phone", value: "+15550100199" });
    if (!added.ok) throw new Error(added.error);
    await methods.verifyContact(added.value.contact.id, FAKE_CONTACT_CODE);
    const ask = () =>
      methods.requestLicense({
        license_kind_id: FAKE_LICENSE_KIND.id,
        contact_id: added.value.contact.id,
      });
    const first = await ask();
    const second = await ask();
    if (!first.ok || !second.ok) throw new Error("Not asked");

    expect(await methods.withdrawLicenseRequest(first.value.request.id)).toMatchObject({
      ok: false,
      status: 409,
    });
    expect(await methods.withdrawLicenseRequest(second.value.request.id)).toEqual({
      ok: true,
      value: null,
    });
  });
});
