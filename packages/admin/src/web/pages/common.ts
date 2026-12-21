import type { AdminRequest, AdminResponse } from "../http.ts";
import type { Grant } from "../../permissions/grant.ts";
import type { Grantee, PermissionTarget } from "../../permissions/permissions.ts";
import { listGrants, type ServerUser } from "../../serverUsers/serverUserRepository.ts";
import type { Queryable } from "../../db/db.ts";
import type { ServerUserId } from "../../types/ids.ts";
import type { AdminContext } from "../adminRequest.ts";
import { html, type SafeHtml } from "../html.ts";
import { errorPage } from "../layout.ts";

/** What `page` needs to draw the header for the logged-in admin. */
export function sessionOf(context: AdminContext) {
  return { username: context.user.username, csrf: context.csrf };
}

/** A server user as the permission rules see them, with the grants given. */
export function granteeOf(context: AdminContext, user: ServerUser, grants: Grant[]): Grantee {
  return {
    id: user.id,
    group_ids: [...context.groupsOf(user.id)],
    grants,
    is_bootstrap: user.is_bootstrap,
  };
}

/** A server user as the permission rules see them, with their grants read from the database. */
export async function loadGrantee(
  q: Queryable,
  context: AdminContext,
  user: ServerUser,
): Promise<Grantee> {
  return granteeOf(context, user, await listGrants(q, user.id));
}

/** The permission target for a server user. */
export function serverUserTarget(context: AdminContext, id: ServerUserId): PermissionTarget {
  return { kind: "server_user", id, group_ids: [...context.groupsOf(id)] };
}

/** The permission target for a book user, through the server user they are linked to. */
export function bookUserTarget(
  context: AdminContext,
  serverUserId: ServerUserId | null,
): PermissionTarget {
  return serverUserId === null
    ? { kind: "book_user" }
    : {
        kind: "book_user",
        server_user: { id: serverUserId, group_ids: [...context.groupsOf(serverUserId)] },
      };
}

/** A time as `yyyy-mm-dd hh:mm` in UTC. */
export function formatTime(at: number): string {
  return new Date(at).toISOString().replace("T", " ").slice(0, 16);
}

/** A query parameter as one trimmed string, or `undefined` when absent or blank. */
export function queryText(req: AdminRequest, name: string): string | undefined {
  const value = req.query[name];
  return typeof value === "string" && value.trim() !== "" ? value.trim() : undefined;
}

/** Answers 404 with a short page. */
export function notFound(res: AdminResponse, title: string, message: string): void {
  res.status(404).send(errorPage(title, message));
}

/** Answers 403 with a short page. */
export function refused(res: AdminResponse, title: string, message: string): void {
  res.status(403).send(errorPage(title, message));
}

/** The "Are you sure" box a removal form needs ticked. */
export function confirmBox(id: string, text: string): SafeHtml {
  return html`<div>
    <input type="checkbox" id="${id}" name="confirm" value="yes" required />
    <label for="${id}" class="admin-inline-label">${text}</label>
  </div>`;
}
