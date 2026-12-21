import { expect, test } from "bun:test";
import fc from "fast-check";
import { GENERIC_USER_ERROR_MESSAGE, guardOutboundText } from "../src/utils/outbound-error-guard";
import {
  getTelegramUserDisplayName,
  hideFromErrorGuard,
  sanitizeTelegramDisplayName,
  sanitizeTelegramDisplayNameWithoutMention,
  withoutWordJoiners,
} from "../src/utils/telegram-display";

test.each([
  [null, "Player"],
  [undefined, "Player"],
  [" \t ", "Player"],
  ["  Ada  ", "Ada"],
  ["@ada", "@ada"],
] as const)("normalizes a display name from %p", (name, expected) => {
  expect(sanitizeTelegramDisplayName(name)).toBe(expected);
});

test("puts one invisible separator after each run of at signs, including in the fallback", () => {
  expect(sanitizeTelegramDisplayNameWithoutMention("  @@Ada @Bob@@  ")).toBe(
    "@@\u2060Ada @\u2060Bob@@\u2060",
  );
  expect(sanitizeTelegramDisplayNameWithoutMention(null, "@Former")).toBe("@\u2060Former");
  expect(sanitizeTelegramDisplayNameWithoutMention("Ada")).toBe("Ada");
  expect(sanitizeTelegramDisplayName("@Ada", "Player", { preventMention: false })).toBe("@Ada");
});

test.each([
  ["Error 404", "E\u2060r\u2060r\u2060o\u2060r 4\u20600\u20604"],
  ["Ana Exception", "A\u2060n\u2060a E\u2060x\u2060c\u2060e\u2060p\u2060t\u2060i\u2060o\u2060n"],
  ["Terror", "Terror"],
  ["@error", "@error"],
] as const)("puts word joiners in %p only when the error guard needs them", (name, expected) => {
  expect(sanitizeTelegramDisplayName(name)).toBe(expected);
  expect(sanitizeTelegramDisplayName(" ", name)).toBe(expected);
});

test("no name gets the message that shows it replaced, and every name looks the same", () => {
  const diagnostics = [
    "Error",
    "exception",
    "@error",
    "at ",
    "Caused by: ",
    "/app/pay.js:1",
    '"code": ',
    '{"status":1}',
    "ECONNRESET",
    "status 500",
    "Unauthorized",
    "request failed",
    "RPC error",
    "Jupiter status",
  ];
  const names = fc
    .array(fc.oneof(fc.string(), fc.constantFrom(...diagnostics)), { minLength: 1 })
    .map((parts) => parts.join(""));

  fc.assert(
    fc.property(names, (name) => {
      const shown = sanitizeTelegramDisplayName(name);
      const message = `✅ Tip of 2 SOL to ${shown} sent`;
      expect(guardOutboundText(message)).toBe(message);
      expect(shown.replaceAll("\u2060", "")).toBe(name.trim() || "Player");
    }),
  );
});

test.each([
  ["null user", null, "User"],
  ["missing user", undefined, "User"],
  ["empty user", {}, "User"],
  ["handle with leading at signs", { username: "  @@Ada  ", first_name: "Grace" }, "@Ada"],
  ["handle with an internal at sign", { username: "Ad@home" }, "@Ad@home"],
  [
    "only at signs",
    { username: "@@", first_name: " Ada ", last_name: " Lovelace \t" },
    "Ada Lovelace",
  ],
  ["last name only", { first_name: "  ", last_name: " Lovelace " }, "Lovelace"],
  ["first name only", { first_name: " Ada ", last_name: " \t" }, "Ada"],
] as const)("uses the normalized handle or name parts for %s", (_label, user, expected) => {
  expect(getTelegramUserDisplayName(user)).toBe(expected);
});

test("uses the caller's fallback when no handle or name parts are available", () => {
  expect(getTelegramUserDisplayName({ username: " @@ ", first_name: "  " }, "Unknown")).toBe(
    "Unknown",
  );
});

test.each([
  ["ERROR", "🪙 Coinflip • 5 ", ""],
  ["STATUS", "Rate: 1 ", " = 250 TIMBA"],
  ["CAUSED BY", "", ": 1.5"],
  ["AT", "", " (100)"],
])("a message shows the token %s next to an amount", (symbol, before, after) => {
  const message = `${before}${hideFromErrorGuard(symbol)}${after}`;

  expect(guardOutboundText(`${before}${symbol}${after}`)).toBe(GENERIC_USER_ERROR_MESSAGE);
  expect(guardOutboundText(message)).toBe(message);
  expect(withoutWordJoiners(message)).toBe(`${before}${symbol}${after}`);
});

test.each(["TIMBA", "TERROR", "HTTP", "@error"])("leaves the harmless name %s as it is", (name) => {
  expect(hideFromErrorGuard(name)).toBe(name);
});
