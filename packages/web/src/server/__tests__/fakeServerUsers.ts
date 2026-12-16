import type {
  ApiResult,
  ContactSummary,
  LicenseKindSummary,
  LicenseRequestSummary,
  LicenseSummary,
  ServerUserResponse,
  UserId,
  UserServerApi,
} from "@recipe-book/shared";

/** The code every fake verification "sends". */
export const FAKE_CONTACT_CODE = "123456";

/** The one license kind the fake offers, as a new server's seeded kind. */
export const FAKE_LICENSE_KIND = {
  id: "---unlimited",
  name: "unlimited",
  description: "No limits on usage.",
  max_jobs_per_month: null,
  max_tokens_per_month: null,
  max_concurrent_jobs: null,
} as const satisfies LicenseKindSummary;

type FakeServerUser = { id: string; username: string; licenses: LicenseSummary[] };

const ok = <T>(value: T): ApiResult<T> => ({ ok: true, value });
const no = (status: number, error: string): ApiResult<never> => ({ ok: false, status, error });

type ServerUserMethods = Pick<
  UserServerApi,
  | "serverUser"
  | "makeLinkCode"
  | "link"
  | "unlink"
  | "licenseKinds"
  | "contacts"
  | "addContact"
  | "verifyContact"
  | "deleteContact"
  | "requestLicense"
  | "licenseRequests"
  | "withdrawLicenseRequest"
>;

/**
 * The `/server-user` endpoints of the fake server, by the real one's rules: a first contact makes
 * a server user named after the username, a license request needs a verified contact and
 * withdraws an earlier pending one, and only the fake's `approve` (an admin) starts a license.
 */
export function fakeServerUsers(options: {
  authed: <T>(run: (userId: UserId) => ApiResult<T>) => Promise<ApiResult<T>>;
  usernameOf: (userId: UserId) => string | undefined;
  now: () => number;
}) {
  const { authed, usernameOf, now } = options;
  const serverUsers = new Map<string, FakeServerUser>();
  const links = new Map<UserId, string>();
  const linkCodes = new Map<string, string>();
  const contacts = new Map<string, (ContactSummary & { owner: string })[]>();
  const requests = new Map<string, LicenseRequestSummary[]>();
  let count = 0;
  const nextId = (prefix: string) => `${prefix}-${++count}`.padStart(12, "-");

  const serverUserOf = (userId: UserId) => {
    const id = links.get(userId);
    return id === undefined ? undefined : serverUsers.get(id);
  };
  const summary = (userId: UserId): ServerUserResponse => {
    const user = serverUserOf(userId);
    return {
      server_user:
        user === undefined
          ? null
          : {
              id: user.id,
              username: user.username,
              licensed: user.licenses.length > 0,
              licenses: user.licenses,
            },
    };
  };
  const contactsOf = (serverUserId: string) => contacts.get(serverUserId) ?? [];
  const publicContact = ({ id, kind, value, verified }: ContactSummary): ContactSummary => ({
    id,
    kind,
    value,
    verified,
  });

  const methods: ServerUserMethods = {
    serverUser: () => authed((userId) => ok(summary(userId))),
    makeLinkCode: () =>
      authed((userId) => {
        const user = serverUserOf(userId);
        if (user === undefined) return no(409, "You are not linked to a server user here yet.");
        const code = `LINK${++count}`;
        linkCodes.set(code, user.id);
        return ok({ code, expires_at: now() + 15 * 60 * 1000 });
      }),
    link: (code) =>
      authed((userId) => {
        if (links.has(userId)) return no(409, "You are already linked to a server user here.");
        const id = linkCodes.get(code);
        if (id === undefined) return no(400, "That code is wrong, used or expired.");
        linkCodes.delete(code);
        links.set(userId, id);
        return ok(summary(userId));
      }),
    unlink: () =>
      authed((userId) => {
        links.delete(userId);
        return ok(null);
      }),
    licenseKinds: () => authed(() => ok({ kinds: [FAKE_LICENSE_KIND] })),
    contacts: () =>
      authed((userId) => {
        const user = serverUserOf(userId);
        return ok({ contacts: user === undefined ? [] : contactsOf(user.id).map(publicContact) });
      }),
    addContact: (contact) =>
      authed((userId) => {
        const username = usernameOf(userId);
        if (username === undefined) return no(409, "Your account has no username on this server.");
        let user = serverUserOf(userId);
        if (user === undefined) {
          user = { id: nextId("su"), username, licenses: [] };
          serverUsers.set(user.id, user);
          links.set(userId, user.id);
        }
        const value = contact.value.trim().toLowerCase();
        const list = contactsOf(user.id);
        const found = list.find((c) => c.kind === contact.kind && c.value === value);
        if (found !== undefined) return ok({ contact: publicContact(found) });
        const made = {
          id: nextId("contact"),
          kind: contact.kind,
          value,
          verified: false,
          owner: user.id,
        };
        contacts.set(user.id, [...list, made]);
        return ok({ contact: publicContact(made) });
      }),
    verifyContact: (contactId, code) =>
      authed((userId) => {
        const user = serverUserOf(userId);
        const found =
          user === undefined ? undefined : contactsOf(user.id).find((c) => c.id === contactId);
        if (found === undefined) return no(404, "You have no such contact here.");
        if (code !== FAKE_CONTACT_CODE) return no(400, "That code is not right.");
        found.verified = true;
        return ok({ contact: publicContact(found) });
      }),
    deleteContact: (contactId) =>
      authed((userId) => {
        const user = serverUserOf(userId);
        if (user === undefined) return no(404, "You have no such contact here.");
        contacts.set(
          user.id,
          contactsOf(user.id).filter((c) => c.id !== contactId),
        );
        return ok(null);
      }),
    requestLicense: (request) =>
      authed((userId) => {
        const user = serverUserOf(userId);
        if (user === undefined) return no(409, "Add an email address or phone number first.");
        if (request.license_kind_id !== FAKE_LICENSE_KIND.id) {
          return no(400, "There is no such license here.");
        }
        const contact = contactsOf(user.id).find((c) => c.id === request.contact_id);
        if (contact?.verified !== true) {
          return no(400, "Verify an email address or phone number first.");
        }
        const at = now();
        const earlier = (requests.get(user.id) ?? []).map((r) =>
          r.status === "pending" ? { ...r, status: "withdrawn" as const, decided_at: at } : r,
        );
        const made = {
          id: nextId("request"),
          license_kind_id: FAKE_LICENSE_KIND.id,
          kind_name: FAKE_LICENSE_KIND.name,
          contact_id: contact.id,
          status: "pending",
          created_at: at,
          decided_at: null,
        } as const satisfies LicenseRequestSummary;
        requests.set(user.id, [made, ...earlier]);
        return ok({ request: made });
      }),
    licenseRequests: () =>
      authed((userId) => {
        const user = serverUserOf(userId);
        return ok({ requests: user === undefined ? [] : (requests.get(user.id) ?? []) });
      }),
    withdrawLicenseRequest: (requestId) =>
      authed((userId) => {
        const user = serverUserOf(userId);
        const list = user === undefined ? [] : (requests.get(user.id) ?? []);
        const found = list.find((r) => r.id === requestId);
        if (user === undefined || found === undefined) {
          return no(404, "You have no such license request here.");
        }
        if (found.status !== "pending") return no(409, "That request has already been decided.");
        requests.set(
          user.id,
          list.map((r) => (r === found ? { ...r, status: "withdrawn", decided_at: now() } : r)),
        );
        return ok(null);
      }),
  };

  return {
    methods,
    /** The licenses running for a book user's server user here. */
    licensesOf: (userId: UserId): readonly LicenseSummary[] => serverUserOf(userId)?.licenses ?? [],
    /**
     * As an admin, skipping the request: links the book user to a server user named `username`
     * (made if need be) and starts a license for it in a group of that name.
     */
    grantLicense(userId: UserId, username: string): void {
      let user = serverUserOf(userId);
      if (user === undefined) {
        user = { id: nextId("su"), username, licenses: [] };
        serverUsers.set(user.id, user);
        links.set(userId, user.id);
      }
      user.licenses.push({
        id: nextId("license"),
        kind_name: FAKE_LICENSE_KIND.name,
        group_name: username,
        starts_at: now(),
        ends_at: null,
      });
    },
    /** As an admin: approves the book user's pending request into a personal group. */
    approve(userId: UserId): void {
      const user = serverUserOf(userId);
      if (user === undefined) throw new Error("That book user has no server user here");
      const list = requests.get(user.id) ?? [];
      const pending = list.find((r) => r.status === "pending");
      if (pending === undefined) throw new Error("No pending license request");
      const at = now();
      requests.set(
        user.id,
        list.map((r) => (r === pending ? { ...r, status: "approved", decided_at: at } : r)),
      );
      user.licenses.push({
        id: nextId("license"),
        kind_name: pending.kind_name,
        group_name: user.username,
        starts_at: at,
        ends_at: null,
      });
    },
  };
}
