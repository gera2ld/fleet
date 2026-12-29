// Who may call `fleet serve`. Tokens are declared in fleet.yaml, and their
// values live in the vault:
//
//   tokens:
//     ci: { secret: FLEET_CI_TOKEN, allow: [update, up] }
//
// `allow` lists registry paths ("up", "secret/check"), or "*" for everything.
// On a loopback address no token is asked for: whoever reaches it already has a
// shell on the center. Any other address needs one on every /api call.
import { timingSafeEqual } from "node:crypto";
import { InventoryError, inventory } from "./inv";
import { readSecret } from "./prepare";

// Answers whether a command is allowed; a null command asks for full access.
export type Grant = (command: string | null) => boolean;
export type Authenticate = (req: Request) => Grant | null;

const digest = (s: string) => new Bun.CryptoHasher("sha256").update(s).digest();

const isLoopback = (host: string) =>
  host === "localhost" || host === "::1" || /^127(\.\d+){3}$/.test(host);

export async function authenticator(
  hostname: string,
  commandPaths: Iterable<string>,
): Promise<Authenticate> {
  if (isLoopback(hostname)) return () => () => true;

  const known = new Set(["*", ...commandPaths]);
  const tokens: { hash: Uint8Array; allow: Set<string> }[] = [];
  for (const [name, { secret, allow }] of Object.entries(inventory().tokens)) {
    for (const path of allow) {
      if (!known.has(path))
        throw new InventoryError(`fleet.yaml: tokens.${name}: no command '${path}'`);
    }
    const value = (await readSecret(secret)).trim();
    if (!value) throw new InventoryError(`secret '${secret}' is empty`);
    tokens.push({ hash: digest(value), allow: new Set(allow) });
  }
  if (tokens.length === 0)
    throw new InventoryError(
      `serve: ${hostname} is reachable by others — declare \`tokens:\` in fleet.yaml, or listen on 127.0.0.1`,
    );

  return (req) => {
    const given = /^Bearer (\S+)$/i.exec(req.headers.get("authorization") ?? "")?.[1];
    if (!given) return null;
    const hash = digest(given);
    const token = tokens.find((t) => timingSafeEqual(t.hash, hash));
    if (!token) return null;
    return (command) => token.allow.has("*") || (command !== null && token.allow.has(command));
  };
}
