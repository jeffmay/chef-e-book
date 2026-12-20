import { useLocation, useNavigate } from "react-router";
import { LinkedServers } from "../components/linked_servers/LinkedServers.tsx";
import { SERVER_URL } from "../config.ts";
import { useCurrentUser } from "../contexts/userContext.ts";
import { ServersPage } from "../pages/ServersPage.tsx";
import { isLinkServerRequest } from "./serversState.ts";

export default function Servers() {
  const { account, servers, syncFailures, deviceOnAccount, dismissSyncFailure } = useCurrentUser();
  const navigate = useNavigate();
  const location = useLocation();

  return (
    <ServersPage onDone={() => void navigate(-1)}>
      <LinkedServers
        // Remount once the account loads, so the username field starts from the account's
        key={account === undefined ? "loading" : "loaded"}
        // Each arrival that asks to link a server focuses the address again
        focusLinkRequest={isLinkServerRequest(location.state) ? location.key : undefined}
        servers={servers.servers}
        syncFailures={syncFailures}
        username={account?.username}
        deviceOnAccount={account === undefined ? undefined : deviceOnAccount}
        defaultAddress={SERVER_URL ?? ""}
        onSyncNow={servers.syncNow}
        onLink={(address, username, forAi) => servers.linkServer(address, username, { forAi })}
        onLogIn={servers.logIn}
        onLogOut={servers.logOut}
        onUnlink={servers.unlinkServer}
        onApprove={servers.approveDevice}
        onDecline={servers.declineDevice}
        onDismissFailure={dismissSyncFailure}
        apiFor={servers.apiFor}
        onRefreshServerUser={servers.refreshServerUser}
      />
    </ServersPage>
  );
}
