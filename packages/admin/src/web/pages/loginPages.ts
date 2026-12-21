import { Companion } from "@recipe-book/shared";
import { type } from "arktype";
import { type AdminRequest, type AdminResponse, adminRouter, type AdminRouter } from "../http.ts";
import QRCode from "qrcode";
import { recordAudit } from "../../audit/auditLog.ts";
import { hashPassword, passwordProblem, verifyPassword } from "../../crypto/password.ts";
import { generateTotpSecret, matchTotp, otpauthUri } from "../../crypto/totp.ts";
import { hasConsoleCredentials } from "../../serverUsers/admins.ts";
import {
  endAdminSessions,
  findServerUserByUsername,
  getServerUser,
  listGrants,
  type ServerUser,
  setPasswordHash,
  setTotp,
  useTotpStep,
} from "../../serverUsers/serverUserRepository.ts";
import { deleteSetupTokens, findSetupToken } from "../../serverUsers/setupTokens.ts";
import {
  adminOf,
  type AdminAppDependencies,
  allowChange,
  allowChangeBeforeLogin,
  createRequireAdmin,
  readForm,
} from "../adminRequest.ts";
import { MemoryAttemptLimiter, type AttemptLimiterFactory } from "../attemptLimiter.ts";
import { html, raw } from "../html.ts";
import { errorPage, page } from "../layout.ts";
import { clearSessionCookie, endSession, setSessionCookie, startSession } from "../sessions.ts";

/** Failed logins allowed per username and per address before a 15-minute lockout. */
const MAX_FAILURES_PER_USERNAME = 5;
const MAX_FAILURES_PER_ADDRESS = 20;
const LOCKOUT_MS = 15 * 60 * 1000;
const WRONG_DETAILS = "Those details are not right.";

const LoginForm = Companion(
  "LoginForm",
  type({ username: "string", password: "string", code: "string" }),
);

const SetupForm = Companion(
  "SetupForm",
  type({ password: "string", password_again: "string", code: "string", sealed_secret: "string" }),
);

function loginPage(error?: string, notice?: string): string {
  return page(
    { title: "Log in" },
    html`${notice === undefined ? "" : html`<p class="admin-notice" role="status">${notice}</p>`}
      <form class="admin-form admin-form--stacked" method="post" action="/login">
        <div>
          <label for="login-username">Username</label>
          <input id="login-username" name="username" autocomplete="username" required autofocus />
        </div>
        <div>
          <label for="login-password">Password</label>
          <input
            id="login-password"
            name="password"
            type="password"
            autocomplete="current-password"
            required
          />
        </div>
        <div>
          <label for="login-code">Code from your authenticator app</label>
          <input
            id="login-code"
            name="code"
            inputmode="numeric"
            autocomplete="one-time-code"
            pattern="[0-9 ]{6,7}"
            required
          />
        </div>
        ${error === undefined ? "" : html`<p class="field-error" role="alert">${error}</p>`}
        <div><button type="submit">Log in</button></div>
      </form>`,
  );
}

async function setupPage(
  deps: AdminAppDependencies,
  user: ServerUser,
  token: string,
  secret: string,
  error?: string,
): Promise<string> {
  const uri = otpauthUri(
    secret,
    user.username,
    `Recipe Book admin (${new URL(deps.publicUrl).host})`,
  );
  const qr = await QRCode.toString(uri, { type: "svg", margin: 1 });
  return page(
    { title: `Set up ${user.username}` },
    html`<p>Choose a password, then scan the code with an authenticator app.</p>
      <form class="admin-form admin-form--stacked" method="post" action="/setup/${token}">
        <input type="hidden" name="sealed_secret" value="${deps.box.seal(secret)}" />
        <input
          type="text"
          name="username"
          value="${user.username}"
          autocomplete="username"
          hidden
        />
        <div>
          <label for="setup-password" class="field-required">New password</label>
          <input
            id="setup-password"
            name="password"
            type="password"
            autocomplete="new-password"
            minlength="12"
            required
          />
        </div>
        <div>
          <label for="setup-password-again" class="field-required">New password again</label>
          <input
            id="setup-password-again"
            name="password_again"
            type="password"
            autocomplete="new-password"
            required
          />
        </div>
        <div class="admin-qr">${raw(qr)}</div>
        <p>Or enter this key by hand: <span class="admin-code">${secret}</span></p>
        <div>
          <label for="setup-code" class="field-required">Code from the app</label>
          <input
            id="setup-code"
            name="code"
            inputmode="numeric"
            autocomplete="one-time-code"
            required
          />
        </div>
        ${error === undefined ? "" : html`<p class="field-error" role="alert">${error}</p>`}
        <div><button type="submit">Save</button></div>
      </form>`,
  );
}

/** Logging in and out, and the one-time setup links that let a new admin choose credentials. */
export function createLoginRouter(deps: AdminAppDependencies): AdminRouter {
  const router = adminRouter();
  const now = deps.now ?? Date.now;
  const limiter: AttemptLimiterFactory =
    deps.limiter ?? ((_namespace, options) => new MemoryAttemptLimiter(options));
  const byUsername = limiter("console-login-username", {
    max: MAX_FAILURES_PER_USERNAME,
    windowMs: LOCKOUT_MS,
    now,
  });
  const byAddress = limiter("console-login-address", {
    max: MAX_FAILURES_PER_ADDRESS,
    windowMs: LOCKOUT_MS,
    now,
  });
  // Checked when there is no such user, so a wrong username takes as long as a wrong password
  const decoy = hashPassword("not anyone's password at all", deps.passwordParams);

  router.get("/login", (req: AdminRequest, res: AdminResponse) => {
    res.send(
      loginPage(undefined, req.query["setup"] === "done" ? "Saved. Log in now." : undefined),
    );
  });

  router.post("/login", async (req: AdminRequest, res: AdminResponse) => {
    if (!allowChangeBeforeLogin(req, res, deps)) return;
    const form = readForm(req, res, LoginForm);
    if (form === undefined) return;
    const username = form.username.trim().toLowerCase();
    const address = req.ip ?? "unknown";
    if ((await byUsername.blocked(username)) || (await byAddress.blocked(address))) {
      res.status(429).send(loginPage("Too many tries. Wait 15 minutes, then try again."));
      return;
    }
    const user = await findServerUserByUsername(deps.db, username);
    const passwordRight = await verifyPassword(form.password, user?.password_hash ?? (await decoy));
    const step =
      user === undefined || user.totp_secret_enc === null
        ? undefined
        : matchTotp(deps.box.open(user.totp_secret_enc) ?? "", form.code, now());
    const grants = user === undefined ? [] : await listGrants(deps.db, user.id);
    if (
      user === undefined ||
      !passwordRight ||
      step === undefined ||
      user.disabled_at !== null ||
      !hasConsoleCredentials(user) ||
      grants.length === 0 ||
      !(await useTotpStep(deps.db, user.id, step))
    ) {
      await byUsername.fail(username);
      await byAddress.fail(address);
      res.status(401).send(loginPage(WRONG_DETAILS));
      return;
    }
    await byUsername.reset(username);
    const session = await deps.db.transaction(async (tx) => {
      const started = await startSession(tx, user.id, req.ip, now());
      await recordAudit(
        tx,
        { actor: user.id, action: "console_login", target_kind: "server_user", target_id: user.id },
        now(),
      );
      return started;
    });
    setSessionCookie(res, session.token);
    res.redirect(303, "/");
  });

  router.use("/logout", createRequireAdmin(deps));
  router.post("/logout", async (req: AdminRequest, res: AdminResponse) => {
    const context = adminOf(req);
    if (!allowChange(req, res, deps, context)) return;
    await endSession(deps.db, context.token);
    clearSessionCookie(res);
    res.redirect(303, "/login");
  });

  async function setupUser(token: string): Promise<ServerUser | undefined> {
    const id = await findSetupToken(deps.db, token, now());
    return id === undefined ? undefined : getServerUser(deps.db, id);
  }

  const expired = () => errorPage("Setup link", "This link has expired or was already used.");

  router.get("/setup/:token", async (req: AdminRequest, res: AdminResponse) => {
    const token = req.params["token"] ?? "";
    const user = await setupUser(token);
    if (user === undefined || user.is_bootstrap) {
      res.status(404).send(expired());
      return;
    }
    res.send(await setupPage(deps, user, token, generateTotpSecret()));
  });

  router.post("/setup/:token", async (req: AdminRequest, res: AdminResponse) => {
    if (!allowChangeBeforeLogin(req, res, deps)) return;
    const form = readForm(req, res, SetupForm);
    if (form === undefined) return;
    const token = req.params["token"] ?? "";
    const user = await setupUser(token);
    const secret = deps.box.open(form.sealed_secret);
    if (user === undefined || user.is_bootstrap || secret === undefined) {
      res.status(404).send(expired());
      return;
    }
    const retry = (error: string) => setupPage(deps, user, token, secret, error);
    const problem =
      passwordProblem(form.password) ??
      (form.password === form.password_again ? undefined : "The passwords do not match.");
    if (problem !== undefined) {
      res.status(400).send(await retry(problem));
      return;
    }
    const step = matchTotp(secret, form.code, now());
    if (step === undefined) {
      res.status(400).send(await retry("That code is not right. Check the app's clock."));
      return;
    }
    const hash = await hashPassword(form.password, deps.passwordParams);
    const saved = await deps.db.transaction(async (tx) => {
      // The link may have been used in another tab meanwhile
      if ((await findSetupToken(tx, token, now())) !== user.id) return false;
      await setPasswordHash(tx, user.id, hash);
      await setTotp(tx, user.id, deps.box.seal(secret), now(), step);
      await deleteSetupTokens(tx, user.id);
      await endAdminSessions(tx, user.id);
      await recordAudit(
        tx,
        {
          actor: user.id,
          action: "setup_completed",
          target_kind: "server_user",
          target_id: user.id,
        },
        now(),
      );
      return true;
    });
    if (!saved) {
      res.status(404).send(expired());
      return;
    }
    res.redirect(303, "/login?setup=done");
  });

  return router;
}
