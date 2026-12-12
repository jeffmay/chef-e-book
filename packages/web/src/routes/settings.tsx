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
        />
      }
    />
  );
}
