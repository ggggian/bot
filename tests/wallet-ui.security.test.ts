import { describe, expect, test } from "bun:test";
import fc from "fast-check";
import { guardOutboundText } from "../src/utils/outbound-error-guard";
import {
  buildWalletActionMenu,
  buildWalletCaption,
  type TokenDisplayLine,
} from "../src/utils/wallet-ui";

describe("wallet UI security", () => {
  test("buildWalletCaption escapes token metadata", () => {
    const maliciousTicker = "<script>alert('xss')</script>";
    const maliciousAmount = "<b>999</b>";
    const maliciousUsd = "</img>";
    const maliciousUnit = "</span>";

    const caption = buildWalletCaption("FakeAddressWith<tags>", [
      {
        ticker: maliciousTicker,
        amount: maliciousAmount,
        usdValue: maliciousUsd,
        unit: maliciousUnit,
      } satisfies TokenDisplayLine,
    ]);

    expect(caption).not.toContain(maliciousTicker);
    expect(caption).not.toContain(maliciousAmount);
    expect(caption).toContain("&lt;script&gt;a…:");
    expect(caption).toContain("<code>&lt;b&gt;999&lt;/b&gt;</code>");
    expect(caption).toContain("&lt;/img&gt;");
    expect(caption).toContain("&lt;/span&gt;");
    expect(caption).toContain("FakeAddressWith&lt;tags&gt;");
  });

  test("no token symbol can hide the wallet or its token buttons", () => {
    const words = ["ERROR", "caused by", "at ", "HTTP 500", "status", " 404", "ECONNRESET"];
    const symbols = fc
      .array(fc.oneof(fc.string(), fc.constantFrom(...words)), { minLength: 1, maxLength: 3 })
      .map((parts) => parts.join(""));

    fc.assert(
      fc.property(symbols, (symbol) => {
        const caption = buildWalletCaption("Address", [
          { ticker: "SOL", amount: "2", unit: "SOL" },
          { ticker: symbol, mint: "SpamMint", amount: "1.5", usdValue: "$3" },
        ]);
        const { keyboard } = buildWalletActionMenu({
          title: "Send",
          walletAddress: "Address",
          bodyLines: [],
          balances: {
            solBalanceLamports: 0,
            tokenBalances: [{ mint: "SpamMint", ticker: symbol, balance: 1, decimals: 0 }],
          },
          formatters: { formatSolBalance: String, formatTokenBalance: String },
          quickActions: {
            type: "token-select",
            actionPrefix: "pick_",
            tokenCallback: ({ mint }) => `pick_${mint}`,
          },
          backButton: { label: "Back", callback: "back" },
        });

        const labels = keyboard.inline_keyboard.flat().map((button) => button.text);
        for (const text of [caption, ...labels]) expect(guardOutboundText(text)).toBe(text);
      }),
    );
  });
});
