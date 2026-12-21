import { html, type SafeHtml } from "./html.ts";

/** The console's sections, in the order the header lists them. */
export const NAV_ITEMS = [
  { key: "overview", href: "/", label: "Overview" },
  { key: "book_users", href: "/book-users", label: "Book users" },
  { key: "server_users", href: "/server-users", label: "Server users" },
  { key: "groups", href: "/groups", label: "Groups" },
  { key: "jobs", href: "/jobs", label: "AI jobs" },
  { key: "workers", href: "/workers", label: "AI workers" },
  { key: "license_requests", href: "/license-requests", label: "License requests" },
  { key: "license_kinds", href: "/license-kinds", label: "License kinds" },
  { key: "admins", href: "/admins", label: "Admins" },
  { key: "audit", href: "/audit", label: "Audit log" },
] as const;
export type NavKey = (typeof NAV_ITEMS)[number]["key"];

export type PageOptions = {
  title: string;
  /** The logged-in admin's username and CSRF token; absent on the login and setup pages. */
  session?: { username: string; csrf: string };
  current?: NavKey;
};

/** A whole console page around `body`. */
export function page(options: PageOptions, body: SafeHtml): string {
  const { session } = options;
  const nav =
    session === undefined
      ? html``
      : html`<nav class="admin-nav" aria-label="Console">
            ${NAV_ITEMS.map(
              (item) =>
                html`<a
                  class="admin-button"
                  href="${item.href}"
                  ${options.current === item.key ? html`aria-current="page"` : ""}
                  >${item.label}</a
                >`,
            )}
          </nav>
          <form class="admin-inline-form" method="post" action="/logout">
            <input type="hidden" name="_csrf" value="${session.csrf}" />
            <button type="submit">Log out ${session.username}</button>
          </form>`;
  return html`<!doctype html>
    <html lang="en">
      <head>
        <meta charset="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <meta name="robots" content="noindex" />
        <title>${options.title} · Recipe Book admin</title>
        <link rel="stylesheet" href="/assets/admin.css" />
      </head>
      <body>
        <header class="admin-header">
          <span class="admin-header__title">Recipe Book admin</span>
          ${nav}
        </header>
        <main class="admin-main">
          <h1>${options.title}</h1>
          ${body}
        </main>
      </body>
    </html>`.text;
}

/** A page that only says what went wrong. */
export function errorPage(title: string, message: string): string {
  return page({ title }, html`<p class="field-error" role="alert">${message}</p>`);
}
