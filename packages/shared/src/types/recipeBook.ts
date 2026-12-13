import { type } from "arktype";
import { snakeCase } from "string-ts";
import { Companion } from "./companion.ts";
import { IdCompanion } from "./ids.ts";

export const UserId = IdCompanion("UserId", 12);
export type UserId = typeof UserId.type.infer;

/**
 * A book user: the account a person creates on a device (its signed account log, devices, passkeys
 * and book roles). The same id as {@link UserId}, which predates the name; new code says
 * `BookUserId`, as distinct from a server user (`ServerUserId`, in the admin database).
 */
export const BookUserId = UserId;
export type BookUserId = UserId;

export const RecipeBookId = IdCompanion("RecipeBookId", 12);
export type RecipeBookId = typeof RecipeBookId.type.infer;

export const RecipeBookName = Companion(
  "RecipeBookName",
  type("(string.trim |> string.normalize)#RecipeBookName"),
);
export type RecipeBookName = typeof RecipeBookName.type.infer;

export const RecipeBookSlug = Companion(
  "RecipeBookSlug",
  RecipeBookName.type.pipe((s) => snakeCase(s)).brand("RecipeBookSlug"),
);
export type RecipeBookSlug = typeof RecipeBookSlug.type.infer;

export const CreateBookBody = Companion(
  "CreateBookBody",
  type({
    id: "string",
    name: RecipeBookName.type,
    slug: RecipeBookSlug.type,
  }),
);
export type CreateBookBody = typeof CreateBookBody.type.infer;
