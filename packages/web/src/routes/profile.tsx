import { useNavigate } from "react-router";
import { LinkedServers } from "../components/linked_servers/LinkedServers.tsx";
import { SERVER_URL } from "../config.ts";
import { useCurrentUser } from "../contexts/userContext.ts";
import { ProfileSettingsPage } from "../pages/ProfileSettingsPage.tsx";

export default function Profile() {
  const {
    user,
    account,
    rename,
    setShortPassword,
    servers,
    syncFailures,
    deviceOnAccount,
    dismissSyncFailure,
  } = useCurrentUser();
  const navigate = useNavigate();

  return (
    <ProfileSettingsPage
      // Remount once the account loads, so the name field starts from the account's name.
      key={account === undefined ? "loading" : "loaded"}
      loading={account === undefined}
      currentName={account?.name ?? user.name}
      hasShortPassword={account?.short_password_hash !== undefined}
      onRename={rename}
      onSetShortPassword={(current, next, signal) => setShortPassword(current, next, { signal })}
      onDone={() => void navigate(-1)}
      servers={
        <LinkedServers
          servers={servers.servers}
          syncFailures={syncFailures}
          username={account?.username}
          deviceOnAccount={account === undefined ? undefined : deviceOnAccount}
          defaultAddress={SERVER_URL ?? ""}
          onSyncNow={servers.syncNow}
          onLink={(address, username) => servers.linkServer(address, username)}
          onLogIn={servers.logIn}
          onLogOut={servers.logOut}
          onUnlink={servers.unlinkServer}
          onApprove={servers.approveDevice}
          onDecline={servers.declineDevice}
          onDismissFailure={dismissSyncFailure}
          apiFor={servers.apiFor}
          onRefreshServerUser={servers.refreshServerUser}
        />
      }
    />
  );
}
