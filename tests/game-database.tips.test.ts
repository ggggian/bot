import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import type { Database } from "bun:sqlite";
import { GameDatabase, type TipRecord } from "../src/utils/game-database";

const CHAT = -100_700;
const OTHER_CHAT = -100_800;
const ANA = "111";
const JUAN = "222";
const EVA = "333";

let db: GameDatabase;

beforeEach(() => {
  GameDatabase.resetForTesting();
  db = GameDatabase.getInstance();
});

afterEach(() => {
  GameDatabase.resetForTesting();
});

const tip = (overrides: Partial<TipRecord> = {}): TipRecord => ({
  signature: "synthetic-tip",
  chatId: CHAT,
  sender: ANA,
  senderName: "@ana",
  recipient: JUAN,
  recipientName: "Juan",
  amount: 1_500,
  tokenTicker: "TKA",
  tokenDecimals: 3,
  usd: 3.2,
  ...overrides,
});

const recordAt = (sentAt: number, overrides: Partial<TipRecord> = {}) => {
  const clock = spyOn(Date, "now").mockReturnValue(sentAt);
  try {
    db.recordTip(tip(overrides));
  } finally {
    clock.mockRestore();
  }
};

const signatures = (telegramId: string, since: number, chatId: number | null = null) =>
  db.getPlayerTips(telegramId, since, chatId).map(({ signature }) => signature);

describe("getPlayerTips", () => {
  test("lists what a player sent and received, newest first, naming the other person", () => {
    recordAt(5_000, { signature: "sent" });
    recordAt(7_000, { signature: "not-hers", sender: JUAN, recipient: EVA });
    recordAt(6_000, {
      signature: "received",
      sender: EVA,
      senderName: "@eva",
      recipient: ANA,
      recipientName: "@ana",
      amount: 42,
      tokenTicker: "TKB",
      tokenDecimals: 6,
      usd: null,
    });

    expect(db.getPlayerTips(ANA, 0, null)).toEqual([
      {
        direction: "received",
        otherName: "@eva",
        signature: "received",
        amount: 42,
        tokenTicker: "TKB",
        tokenDecimals: 6,
        usd: null,
        sentAt: 6_000,
      },
      {
        direction: "sent",
        otherName: "Juan",
        signature: "sent",
        amount: 1_500,
        tokenTicker: "TKA",
        tokenDecimals: 3,
        usd: 3.2,
        sentAt: 5_000,
      },
    ]);
  });

  test("starts at the time it is given", () => {
    recordAt(4_999, { signature: "old" });
    recordAt(5_000, { signature: "first" });

    expect(signatures(ANA, 5_000)).toEqual(["first"]);
    expect(signatures(JUAN, 5_000)).toEqual(["first"]);
  });

  test("with a chat, lists only the tips made there", () => {
    recordAt(5_000, { signature: "here" });
    recordAt(6_000, { signature: "elsewhere", chatId: OTHER_CHAT });

    expect(signatures(ANA, 0, CHAT)).toEqual(["here"]);
    expect(signatures(JUAN, 0, CHAT)).toEqual(["here"]);
    expect(signatures(ANA, 0)).toEqual(["elsewhere", "here"]);
  });

  test("leaves out a tip stored without details, which Wrapped still counts", () => {
    const raw: Database = Reflect.get(db, "db");
    raw.run(
      "INSERT INTO wrapped_tips (signature, sender, recipient, recorded_at) VALUES ('bare', ?, ?, 5000)",
      [ANA, JUAN],
    );
    db.savePlayerMapping("synthetic-wallet", ANA);

    expect(db.getPlayerTips(ANA, 0, null)).toEqual([]);
    expect(db.getPlayerTips(JUAN, 0, CHAT)).toEqual([]);
    expect(db.getTipTotals(CHAT, 0, "sender")).toEqual([]);
    expect(db.getWrappedPlayerContext(ANA, 0, 6_000)?.tips).toEqual({ sent: 1, received: 0 });
  });
});

describe("getTipTotals", () => {
  test("adds up each person's side, the most dollars first", () => {
    recordAt(5_000, { signature: "a", usd: 2 });
    recordAt(5_000, { signature: "b", usd: 5, sender: JUAN, recipient: EVA });
    recordAt(5_000, { signature: "c", usd: 4, recipient: EVA });

    expect(db.getTipTotals(CHAT, 0, "sender")).toEqual([
      { telegramId: ANA, tips: 2, unpriced: 0, totalUsd: 6 },
      { telegramId: JUAN, tips: 1, unpriced: 0, totalUsd: 5 },
    ]);
    expect(db.getTipTotals(CHAT, 0, "recipient")).toEqual([
      { telegramId: EVA, tips: 2, unpriced: 0, totalUsd: 9 },
      { telegramId: JUAN, tips: 1, unpriced: 0, totalUsd: 2 },
    ]);
  });

  test("with the same dollars, more tips come first, and a tip without a price adds none", () => {
    recordAt(5_000, { signature: "a", usd: null });
    recordAt(5_000, { signature: "b", usd: null, sender: JUAN, recipient: EVA });
    recordAt(5_000, { signature: "c", usd: null, sender: JUAN, recipient: EVA });
    recordAt(5_000, { signature: "d", usd: 0.5, sender: EVA });

    expect(db.getTipTotals(CHAT, 0, "sender")).toEqual([
      { telegramId: EVA, tips: 1, unpriced: 0, totalUsd: 0.5 },
      { telegramId: JUAN, tips: 2, unpriced: 2, totalUsd: 0 },
      { telegramId: ANA, tips: 1, unpriced: 1, totalUsd: 0 },
    ]);
  });

  test("compares people to the cent, and in a full tie puts the earliest tip first", () => {
    const ranking = () => db.getTipTotals(CHAT, 0, "sender").map(({ telegramId }) => telegramId);
    recordAt(5_000, { signature: "a", usd: 9.99999983, sender: JUAN, recipient: EVA });
    recordAt(6_000, { signature: "b", usd: 9.99999981, sender: EVA });
    recordAt(7_000, { signature: "c", usd: 4.9999999 });
    recordAt(8_000, { signature: "d", usd: 4.9999999 });

    expect(ranking()).toEqual([ANA, JUAN, EVA]);

    recordAt(4_000, { signature: "e", usd: 0.01, sender: EVA });
    recordAt(9_000, { signature: "f", usd: 0.01, sender: JUAN, recipient: EVA });

    expect(ranking()).toEqual([EVA, JUAN, ANA]);
  });

  test("counts only the chat's tips from the start time on", () => {
    recordAt(4_999, { signature: "old", usd: 100 });
    recordAt(5_000, { signature: "first", usd: 2 });
    recordAt(5_001, { signature: "elsewhere", usd: 100, chatId: OTHER_CHAT });

    expect(db.getTipTotals(CHAT, 5_000, "sender")).toEqual([
      { telegramId: ANA, tips: 1, unpriced: 0, totalUsd: 2 },
    ]);
  });
});

test("eraseTipDetails leaves only what Wrapped counts of the tips before a time", () => {
  recordAt(4_999, { signature: "old" });
  recordAt(5_000, { signature: "first" });
  db.savePlayerMapping("synthetic-wallet", ANA);

  db.eraseTipDetails(5_000);

  const raw: Database = Reflect.get(db, "db");
  expect(raw.query("SELECT * FROM wrapped_tips WHERE signature = 'old'").get()).toEqual({
    signature: "old",
    sender: ANA,
    recipient: JUAN,
    recorded_at: 4_999,
    chat_id: null,
    sender_name: null,
    recipient_name: null,
    amount: null,
    token_ticker: null,
    token_decimals: null,
    usd: null,
  });
  expect(signatures(ANA, 0)).toEqual(["first"]);
  expect(db.getWrappedPlayerContext(ANA, 0, 6_000)?.tips).toEqual({ sent: 2, received: 0 });
});

test("a group's tips follow it when it becomes a supergroup", () => {
  recordAt(5_000, { signature: "moved" });
  recordAt(6_000, { signature: "elsewhere", chatId: OTHER_CHAT });

  db.migrateChatId(CHAT, -200_700);

  expect(signatures(ANA, 0, CHAT)).toEqual([]);
  expect(signatures(ANA, 0, -200_700)).toEqual(["moved"]);
  expect(signatures(ANA, 0, OTHER_CHAT)).toEqual(["elsewhere"]);
});
