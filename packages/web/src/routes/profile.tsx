import { useNavigate } from "react-router";
import { useCurrentUser } from "../contexts/userContext.ts";
import { ProfileSettingsPage } from "../pages/ProfileSettingsPage.tsx";

export default function Profile() {
  const { user, account, rename, setShortPassword } = useCurrentUser();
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
    />
  );
}
