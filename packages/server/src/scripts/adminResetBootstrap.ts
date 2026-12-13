// `npm run admin:reset-bootstrap`: gives the bootstrap admin a new password and authenticator, the
// only way to change them (the console never can). It also ends the bootstrap admin's sessions.
import { runBootstrapResetWizard } from "@recipe-book/admin";
import { runAdminCommand } from "./adminCommand.ts";

await runAdminCommand(runBootstrapResetWizard);
