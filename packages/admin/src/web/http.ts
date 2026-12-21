import { type Context, Hono, type MiddlewareHandler } from "hono";
import type { ClientAddress } from "./clientAddress.ts";
import { errorPage } from "./layout.ts";

/**
 * A small, Express-shaped view of one request and its response for the console's handlers: the
 * parts they use (`params`, `query`, `headers`, `body`, `ip`, and `status`/`send`/`redirect`/
 * `cookie` ...), over web-standard `Request` and `Response`, so the console runs anywhere Hono does
 * (a Node server, a Netlify function) with no Express and no `http` objects.
 */
export type AdminRequest = {
  readonly method: string;
  /** The route's `:name` parts, from the path. */
  readonly params: Readonly<Record<string, string | undefined>>;
  readonly query: Readonly<Record<string, string | string[] | undefined>>;
  /** Lower-case names. */
  readonly headers: Readonly<Record<string, string | undefined>>;
  /** The decoded form when the request carried one (`application/x-www-form-urlencoded`), else `undefined`. */
  readonly body: unknown;
  /** The visitor's address (see `ClientAddress`), or `undefined` when it cannot be told. */
  readonly ip: string | undefined;
};

export type CookieOptions = {
  httpOnly?: boolean;
  secure?: boolean;
  sameSite?: "strict" | "lax" | "none";
  path?: string;
  /** Milliseconds, as Express takes it. */
  maxAge?: number;
};

const TEXT_TYPE = /^(text\/|application\/json)/;

/** What a handler builds up; `finish()` makes the `Response`. */
export class AdminResponse {
  #status = 200;
  #headers = new Map<string, string>();
  #cookies: string[] = [];
  #body: string | undefined;
  #done = false;

  get sent(): boolean {
    return this.#done;
  }

  status(code: number): this {
    this.#status = code;
    return this;
  }

  set(name: string, value: string): this;
  set(headers: Readonly<Record<string, string>>): this;
  set(nameOrHeaders: string | Readonly<Record<string, string>>, value?: string): this {
    if (typeof nameOrHeaders === "string") {
      this.#headers.set(nameOrHeaders.toLowerCase(), value ?? "");
    } else {
      for (const [name, v] of Object.entries(nameOrHeaders))
        this.#headers.set(name.toLowerCase(), v);
    }
    return this;
  }

  /** Sets `Content-Type` (`charset=utf-8` is added to text types). */
  type(contentType: string): this {
    this.#headers.set(
      "content-type",
      TEXT_TYPE.test(contentType) && !contentType.includes("charset")
        ? `${contentType}; charset=utf-8`
        : contentType,
    );
    return this;
  }

  /** Ends the response with `body`, as HTML unless a type was set. */
  send(body: string): void {
    if (!this.#headers.has("content-type")) this.type("text/html");
    this.#body = body;
    this.#done = true;
  }

  json(value: unknown): void {
    this.type("application/json");
    this.send(JSON.stringify(value));
  }

  redirect(status: number, location: string): void;
  redirect(location: string): void;
  redirect(statusOrLocation: number | string, location?: string): void {
    this.#status = typeof statusOrLocation === "number" ? statusOrLocation : 302;
    this.#headers.set(
      "location",
      typeof statusOrLocation === "string" ? statusOrLocation : (location ?? "/"),
    );
    this.#body = "";
    this.#done = true;
  }

  cookie(name: string, value: string, options: CookieOptions = {}): this {
    this.#cookies.push(serializeCookie(name, encodeURIComponent(value), options));
    return this;
  }

  /** Expires the cookie now, with the same attributes it was set with. */
  clearCookie(name: string, options: CookieOptions = {}): this {
    const { maxAge: _ignored, ...rest } = options;
    this.#cookies.push(
      `${serializeCookie(name, "", rest)}; Expires=${new Date(0).toUTCString()}; Max-Age=0`,
    );
    return this;
  }

  finish(): Response {
    if (!this.#done) throw new Error("A console handler ended without answering");
    const headers = new Headers();
    for (const [name, value] of this.#headers) headers.set(name, value);
    for (const cookie of this.#cookies) headers.append("set-cookie", cookie);
    return new Response(this.#body === "" || this.#status === 204 ? null : this.#body, {
      status: this.#status,
      headers,
    });
  }
}

function serializeCookie(name: string, value: string, options: CookieOptions): string {
  const parts = [`${name}=${value}`];
  if (options.path !== undefined) parts.push(`Path=${options.path}`);
  if (options.maxAge !== undefined) parts.push(`Max-Age=${Math.floor(options.maxAge / 1000)}`);
  if (options.httpOnly === true) parts.push("HttpOnly");
  if (options.secure === true) parts.push("Secure");
  if (options.sameSite !== undefined) {
    parts.push(`SameSite=${options.sameSite[0]?.toUpperCase()}${options.sameSite.slice(1)}`);
  }
  return parts.join("; ");
}

export type AdminHandler = (req: AdminRequest, res: AdminResponse) => Promise<void> | void;

/** Like Express's: call `next()` to let the request through, or answer it and do not. */
export type AdminMiddleware = (
  req: AdminRequest,
  res: AdminResponse,
  next: () => void,
) => Promise<void> | void;

/** The same request object for the whole of one request: middleware keys what it learns on it. */
type Exchange = {
  req: { -readonly [K in keyof AdminRequest]: AdminRequest[K] };
  res: AdminResponse;
};
export type AdminEnv = { Variables: { exchange: Exchange } };
export type AdminRouter = {
  /** Mount it with `app.route("/", router.hono)`. */
  readonly hono: Hono<AdminEnv>;
  get(path: string, handler: AdminHandler): void;
  post(path: string, handler: AdminHandler): void;
  /** Runs `middleware` before every handler of `path`. Call it before registering them. */
  use(path: string, middleware: AdminMiddleware): void;
};

export function adminRouter(): AdminRouter {
  const hono = new Hono<AdminEnv>({ strict: false });
  const run =
    (handler: AdminHandler) =>
    async (c: Context<AdminEnv>): Promise<Response> => {
      const { req, res } = c.get("exchange");
      // The route's own parameters, which only the router that matched it knows
      req.params = c.req.param();
      await handler(req, res);
      return res.finish();
    };
  return {
    hono,
    get: (path, handler) => hono.get(path, run(handler)),
    post: (path, handler) => hono.post(path, run(handler)),
    use: (path, middleware) => hono.use(path, adminMiddleware(middleware)),
  };
}

/** Turns a console middleware into a Hono one. */
export function adminMiddleware(middleware: AdminMiddleware): MiddlewareHandler<AdminEnv> {
  return async (c, next) => {
    const { req, res } = c.get("exchange");
    let proceed = false;
    await middleware(req, res, () => {
      proceed = true;
    });
    if (!proceed) return res.finish();
    await next();
    return undefined;
  };
}

export const MAX_FORM_BYTES = 64 * 1024;

/** The body of a request, read to its end unless it is longer than `max` bytes (then `undefined`). */
async function readLimited(request: Request, max: number): Promise<string | undefined> {
  if (request.body === null) return "";
  const reader = request.body.getReader();
  const decoder = new TextDecoder();
  let text = "";
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) {
      await reader.cancel();
      return undefined;
    }
    text += decoder.decode(value, { stream: true });
  }
  return text + decoder.decode();
}

/** `a=1&b=2&b=3` as `{ a: "1", b: ["2", "3"] }`; a name like `__proto__` is just a name. */
function decodeForm(text: string): Record<string, string | string[]> {
  const grouped = new Map<string, string[]>();
  for (const [name, value] of new URLSearchParams(text)) {
    grouped.set(name, [...(grouped.get(name) ?? []), value]);
  }
  return Object.fromEntries(
    [...grouped].map(([name, values]) => [name, values.length === 1 ? (values[0] ?? "") : values]),
  );
}

/**
 * The first middleware: makes the request and response every handler of this request shares
 * (middleware tells handlers who the admin is through the request object), reads a posted form
 * (at most 64 KB), and sets the headers every answer carries.
 */
export function adminExchange(
  clientAddress: ClientAddress,
  headers: Readonly<Record<string, string>>,
): MiddlewareHandler<AdminEnv> {
  return async (c, next) => {
    const raw = c.req.raw;
    const res = new AdminResponse().set(headers);
    let body: unknown;
    if (/^application\/x-www-form-urlencoded/i.test(raw.headers.get("content-type") ?? "")) {
      const text = await readLimited(raw, MAX_FORM_BYTES);
      if (text === undefined) {
        res.status(413).send(errorPage("Too large", "That form is too long."));
        return res.finish();
      }
      body = decodeForm(text);
    }
    const query = decodeForm(new URL(raw.url).searchParams.toString());
    const req: Exchange["req"] = {
      method: raw.method,
      params: {},
      query,
      headers: Object.fromEntries(
        [...raw.headers].map(([name, value]) => [name.toLowerCase(), value]),
      ),
      body,
      ip: clientAddress(raw, c.env),
    };
    c.set("exchange", { req, res });
    await next();
    return undefined;
  };
}
