import type { ServerUrl } from "@recipe-book/shared";
import { useCallback } from "react";
import { useOutletContext } from "react-router";
import { BookServers, type BookMemberRow } from "../components/book_servers/BookServers.tsx";
import { useBookServers } from "../contexts/bookServersContext.ts";
import { BookSettingsPage } from "../pages/BookSettingsPage.tsx";
import type { RootContext } from "../root.tsx";

export default function Settings() {
  const { bookName, onRename, onDelete } = useOutletContext<RootContext>();
  const sharing = useBookServers();
  const { access } = sharing;
  // Stable, so the member lists ask again only when their server or member count changes
  const loadMembers = useCallback(
    async (server: ServerUrl): Promise<BookMemberRow[] | string> => {
      const reply = await access(server);
      if (typeof reply === "string") return reply;
      return reply.members.map((member) => ({
        user_id: member.user_id,
        name: member.name ?? member.username ?? "A book user this server does not know",
        role: member.role,
        ...(member.licensed !== undefined && { licensed: member.licensed }),
      }));
    },
    [access],
  );
  return (
    <BookSettingsPage
      bookName={bookName}
      onRename={onRename}
      onDelete={onDelete}
      sharing={
        <BookServers
          servers={sharing.servers}
          onSyncNow={sharing.syncNow}
          onShare={sharing.shareTo}
          onRequestRole={sharing.requestRole}
          onWithdraw={sharing.withdrawRequest}
          onApprove={sharing.approve}
          onDecline={sharing.decline}
          loadOwners={sharing.owners}
          loadMembers={loadMembers}
        />
      }
    />
  );
}
