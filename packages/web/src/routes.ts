import { type RouteConfig, index, route } from "@react-router/dev/routes";

/**
 * Browser dev tools routes that are requested in a dev environment that
 * should be ignored to avoid spam in the logs.
 */
export const ignoreDevToolsRoutes = [
  route(".well-known/appspecific/com.chrome.devtools.json", "routes/emptyJson.tsx"),
];

export default [
  index("routes/index.tsx"),
  route("dashboard", "routes/dashboard.tsx"),
  route("ingredients", "routes/ingredients.tsx"),
  route("recipes", "routes/recipes.tsx"),
  route("recipes/new", "routes/recipes.new.tsx"),
  route("recipes/new/blank", "routes/recipes.new.blank.tsx"),
  route("recipes/:recipe_id", "routes/recipes.$recipe_id.tsx"),
  route("recipes/:recipe_id/v/:version_id", "routes/recipes.$recipe_id.v.$version_id.tsx"),
  route("settings", "routes/settings.tsx"),
  route("sessions/:session_id", "routes/sessions.$session_id.tsx"),
  route("profile", "routes/profile.tsx"),
  route("servers", "routes/servers.tsx"),
  ...ignoreDevToolsRoutes,
] satisfies RouteConfig;
