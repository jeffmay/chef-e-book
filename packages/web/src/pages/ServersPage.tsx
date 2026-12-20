import type { ReactNode } from "react";
import type { ReadonlyDeep } from "type-fest";
import "./ServersPage.css";

type ServersPageProps = ReadonlyDeep<{
  /** Leaves the page. */
  onDone: () => void;
}> & {
  /** The linked servers section. */
  children: ReactNode;
};

/** The servers the active user's account is on. */
export function ServersPage({ onDone, children }: ServersPageProps) {
  return (
    <main className="servers-page">
      <h1 className="page-title">Servers</h1>
      {children}
      <div className="servers-page__actions">
        <button type="button" onClick={onDone}>
          Done
        </button>
      </div>
    </main>
  );
}
