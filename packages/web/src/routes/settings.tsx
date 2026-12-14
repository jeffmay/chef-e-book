import { useOutletContext } from "react-router";
import { BookServers } from "../components/book_servers/BookServers.tsx";
import { useBookServers } from "../contexts/bookServersContext.ts";
import { BookSettingsPage } from "../pages/BookSettingsPage.tsx";
import type { RootContext } from "../root.tsx";

export default function Settings() {
  const { bookName, onRename, onDelete } = useOutletContext<RootContext>();
  const sharing = useBookServers();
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
          loadMembers={async (server) => {
            const access = await sharing.access(server);
            if (typeof access === "string") return access;
            return access.members.map((member) => ({
              user_id: member.user_id,
              name: member.name ?? member.username ?? "A book user this server does not know",
              role: member.role,
              ...(member.licensed !== undefined && { licensed: member.licensed }),
            }));
          }}
        />
      }
    />
  );
}
