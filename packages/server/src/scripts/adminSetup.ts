// `npm run admin:setup`: creates the bootstrap admin when the server could not ask at startup
// (no terminal). With DATABASE_URL=pglite://…, stop the server first: one process opens the folder.
import { runBootstrapWizard } from "@recipe-book/admin";
import { runAdminCommand } from "./adminCommand.ts";

await runAdminCommand(runBootstrapWizard);
