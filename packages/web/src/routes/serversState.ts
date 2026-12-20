import { Companion } from "@recipe-book/shared";
import { type } from "arktype";

/** What the Servers page is told through the router's `location.state`. */
export const ServersState = Companion("ServersState", type({ "linkServer?": "boolean" }));
export type ServersState = typeof ServersState.type.infer;

/** Whether the page was opened to link a server, so its address field should have the focus. */
export function isLinkServerRequest(state: unknown): boolean {
  const checked = ServersState.type(state);
  return !(checked instanceof type.errors) && checked.linkServer === true;
}
