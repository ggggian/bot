import { afterEach, beforeEach, describe, expect, mock, spyOn, test } from "bun:test";
import { asRead } from "./helpers/as-read";
import { fake } from "./helpers/fakes";
import { Keypair } from "#solana";
import {
  answers,
  bot,
  botModule,
  buttons,
  callsTo,
  failApiMethod,
  clearApiOverride,
  lastCall,
  lastText,
  messageIdOf,
  overrideApiMethod,
  press,
  resetCalls,
  restoreStubs,
  sendText,
  stub,
  texts,
  useBotHarness,
  wallet,
} from "./helpers/bot-harness";
import * as priceService from "../src/utils/price-service";
import { WSOL_MINT } from "../src/utils/constants";
import { formatCompactDate } from "../src/utils/format-time";
import type { TipRecord } from "../src/utils/game-database";

useBotHarness();

const CHAT = -4_200;
const SENDER = 71_001;
const TARGET = 71_002;
const LAMPORTS = 1_000_000_000;
const USAGE =
  "Usage: Reply to a user's message or use /tip @username &lt;amount&gt; [TOKEN|USD] (or use $ for USD, e.g. /tip @username $10 WBTC)";
let updateId = 93_000_000;

let parseResult: any;
let parseCalls: any[][];
let lookups: Record<string, string | undefined>;
let primed: Array<[string, string]>;
let loosePrimed: Array<[string, string]>;
let names: Record<string, string>;
let savedTokenManager: any;
let savedGameManager: any;
let priceSpy: ReturnType<typeof spyOn>;
let logSpy: ReturnType<typeof spyOn>;
let warnSpy: ReturnType<typeof spyOn>;
let errorSpy: ReturnType<typeof spyOn>;
let transferSol: ReturnType<typeof mock>;
let transferToken: ReturnType<typeof mock>;
let recipientKey: string;

const solAmount = {
  amount: 2 * LAMPORTS,
  isSol: true,
  formattedAmount: "2 SOL",
  tokenMint: WSOL_MINT,
  tokenTicker: "SOL",
  decimals: 9,
  tokenWasSpecified: true,
};

beforeEach(async () => {
  resetCalls();
  logSpy = spyOn(console, "log").mockImplementation(() => {});
  warnSpy = spyOn(console, "warn").mockImplementation(() => {});
  errorSpy = spyOn(console, "error").mockImplementation(() => {});
  parseResult = { success: true, data: solAmount };
  parseCalls = [];
  lookups = {};
  primed = [];
  loosePrimed = [];
  names = {};
  savedTokenManager = botModule.__test_getTokenManager();
  savedGameManager = botModule.__test_getGameManager();
  botModule.__test_setTokenManager({
    parseAmount: async (...args: any[]) => {
      parseCalls.push(args);
      return parseResult;
    },
  } as any);
  botModule.__test_setGameManager({
    findTelegramIdByUsername: (username: string) => lookups[username],
    primeUsernameCache: (_ctx: unknown, id: string, name: string, isHandle?: boolean) => {
      // Only handles Telegram reported may claim a name; the rest must not be saved.
      if (isHandle === true) primed.push([id, name]);
      else loosePrimed.push([id, name]);
    },
    getLeaderboardDisplayName: async (_ctx: unknown, id: string) => names[id],
  } as any);
  priceSpy = spyOn(priceService, "getUsdPrice").mockResolvedValue(
    fake<priceService.CachedPriceLookup>({ price: 150 }),
  );
  recipientKey = (await Keypair.generate()).publicKey.toBase58();
  const keypair = await Keypair.generate();
  stub(wallet, "getKeyPair", async () => keypair);
  stub(wallet, "getPublicKey", async () => recipientKey);
  stub(wallet, "getBalance", async () => 10 * LAMPORTS);
  stub(wallet, "getTokenBalance", async () => 1_000_000);
  transferSol = mock(async () => "sol-sig");
  transferToken = mock(async () => "token-sig");
  stub(wallet, "transferSol", transferSol);
  stub(wallet, "transferToken", transferToken);
  overrideApiMethod("getChatMember", (payload) => ({
    status: "member",
    user: {
      id: payload.user_id,
      is_bot: false,
      first_name: "Member",
      username: Object.entries(lookups)
        .find(([, id]) => id === String(payload.user_id))?.[0]
        .replace(/^@/, ""),
    },
  }));
});

afterEach(() => {
  botModule.__test_setTokenManager(savedTokenManager);
  botModule.__test_setGameManager(savedGameManager);
  clearApiOverride("getChatMember");
  restoreStubs();
  priceSpy.mockRestore();
  logSpy.mockRestore();
  warnSpy.mockRestore();
  errorSpy.mockRestore();
});

type TipOptions = {
  entities?: any[];
  replyFrom?: Record<string, unknown>;
  from?: Record<string, unknown> | null;
  /** Send the command as a photo caption instead of a text message. */
  caption?: boolean;
};

const tip = (text: string, options: TipOptions = {}) => {
  const chat = { id: CHAT, type: "supergroup", title: "Group" };
  const command = text.split(/\s+/)[0]!;
  return bot.handleUpdate({
    update_id: ++updateId,
    message: {
      message_id: updateId,
      date: Math.floor(Date.now() / 1000),
      chat,
      ...(options.from === null
        ? { sender_chat: { id: CHAT, type: "supergroup", title: "Group" } }
        : { from: options.from ?? { id: SENDER, is_bot: false, first_name: "Sender" } }),
      ...(options.caption
        ? {
            photo: [{ file_id: "photo", file_unique_id: "photo", width: 1, height: 1 }],
            caption: text,
            caption_entities: [
              { type: "bot_command", offset: 0, length: command.length },
              ...(options.entities ?? []),
            ],
          }
        : {
            text,
            entities: [
              { type: "bot_command", offset: 0, length: command.length },
              ...(options.entities ?? []),
            ],
          }),
      ...(options.replyFrom
        ? {
            reply_to_message: {
              message_id: 5,
              date: 1,
              chat,
              from: options.replyFrom,
              text: "hi",
            },
          }
        : {}),
    },
  } as any);
};

// In a group, a refused /tip reaches only its sender, as a reply to the command.
const expectSenderOnly = (text: unknown) => {
  expect(lastCall("sendMessage")?.payload).toEqual({
    chat_id: CHAT,
    text,
    parse_mode: "HTML",
    reply_to_message_id: updateId,
    ephemeral_message_parameters: { receiver_user_id: SENDER },
  });
};

const mentionEntity = (text: string, mention: string) => ({
  type: "mention",
  offset: text.indexOf(mention),
  length: mention.length,
});

describe("/tip argument validation", () => {
  test("anonymous senders get no tip processed", async () => {
    await tip("/tip @bob 1", { from: null });

    expect(parseCalls).toHaveLength(0);
    expect(transferSol).not.toHaveBeenCalled();
  });

  test("a bare /tip without a reply explains usage", async () => {
    await tip("/tip");
    expectSenderOnly(USAGE);
  });

  test("replying to a bot is refused", async () => {
    await tip("/tip 1", { replyFrom: { id: 1, is_bot: true, first_name: "Bot" } });
    expectSenderOnly("You cannot tip bots!");
  });

  test("replying to your own message is refused", async () => {
    await tip("/tip 1", { replyFrom: { id: SENDER, is_bot: false, first_name: "Me" } });
    expectSenderOnly("You can't tip yourself!");
  });

  test("a mention with no amount explains usage", async () => {
    lookups["@bob"] = String(TARGET);
    const text = "/tip @bob";

    await tip(text, { entities: [mentionEntity(text, "@bob")] });

    expectSenderOnly(USAGE);
    expect(parseCalls).toHaveLength(0);
  });

  test("args without any mention explain usage", async () => {
    await tip("/tip 5 SOL");
    expectSenderOnly(USAGE);
  });

  test("unknown usernames ask the recipient to start the bot", async () => {
    const text = "/tip @ghost<x> 1";

    await tip(text, { entities: [mentionEntity(text, "@ghost<x>")] });

    expectSenderOnly(
      "Unable to resolve <code>@ghost&lt;x&gt;</code>. Ask them to start a chat with the bot first.",
    );
  });

  test("a saved @display name cannot receive a tip, while a verified username can", async () => {
    const db = botModule.__test_getGameDatabase();
    const manager = botModule.__test_getGameManager();
    manager.findTelegramIdByUsername = db.findTelegramIdByUsername.bind(db);
    db.savePlayerMapping("fictional-tip-impersonator", "71003", "@tip_impersonated");
    const recipientIds: bigint[] = [];
    stub(wallet, "getPublicKey", async (id: bigint) => {
      recipientIds.push(id);
      return recipientKey;
    });

    await tip("/tip @tip_impersonated 2 SOL");

    expectSenderOnly(
      "Unable to resolve <code>@tip_impersonated</code>. Ask them to start a chat with the bot first.",
    );
    expect(transferSol).not.toHaveBeenCalled();
    expect(transferToken).not.toHaveBeenCalled();
    expect(recipientIds).toEqual([]);
    expect(callsTo("getChatMember")).toHaveLength(0);

    db.saveUsernameMapping("tip_impersonated", String(TARGET), "@tip_impersonated");
    overrideApiMethod("getChatMember", (payload) => ({
      user: { id: payload.user_id, is_bot: false, username: "tip_impersonated" },
    }));
    await tip("/tip @tip_impersonated 2 SOL");

    expect(recipientIds).toEqual([BigInt(TARGET)]);
    expect(transferSol).toHaveBeenCalledWith(BigInt(SENDER), recipientKey, 2 * LAMPORTS);
  });

  test("an unusable stored id is reported instead of crashing", async () => {
    lookups["@weird"] = "not-a-number";
    const text = "/tip @weird 1";

    await tip(text, { entities: [mentionEntity(text, "@weird")] });

    expectSenderOnly(
      "Unable to resolve the specified user. Please try replying to their message instead.",
    );
  });

  test("mentioning yourself is refused", async () => {
    lookups["@me"] = String(SENDER);
    const text = "/tip @me 1";

    await tip(text, { entities: [mentionEntity(text, "@me")] });

    expectSenderOnly("You can't tip yourself!");
  });

  test("a mention that Telegram reports as a bot is refused", async () => {
    lookups["@helper_bot"] = String(TARGET);
    overrideApiMethod("getChatMember", (payload) => ({
      status: "member",
      user: { id: payload.user_id, is_bot: true, first_name: "Helper" },
    }));
    const text = "/tip @helper_bot 1";

    await tip(text, { entities: [mentionEntity(text, "@helper_bot")] });

    expectSenderOnly("You cannot tip bots!");
  });

  test("a text mention of a bot is refused without asking Telegram", async () => {
    const text = "/tip Robo 1";

    await tip(text, {
      entities: [
        {
          type: "text_mention",
          offset: 5,
          length: 4,
          user: { id: TARGET, is_bot: true, first_name: "Robo" },
        },
      ],
    });

    expectSenderOnly("You cannot tip bots!");
    expect(callsTo("getChatMember")).toHaveLength(0);
  });

  test("amount parse errors are shown, with a friendly message for overflow", async () => {
    parseResult = { success: false, error: "amount_too_large" };
    await tip("/tip 99999999999", { replyFrom: { id: TARGET, is_bot: false, first_name: "T" } });
    expectSenderOnly("Amount is too large; please use a smaller value.");

    parseResult = { success: false, error: "invalid_amount" };
    await tip("/tip lots", { replyFrom: { id: TARGET, is_bot: false, first_name: "T" } });
    expectSenderOnly("Please provide a valid amount greater than 0.");
  });
});

describe("/tip recipients and amounts", () => {
  test("replying to a user with a username tips them with a USD value and notifies them", async () => {
    await tip("/tip 2", {
      replyFrom: { id: TARGET, is_bot: false, first_name: "Target", username: "target" },
    });

    expect(primed).toContainEqual([String(TARGET), "@target"]);
    expect(texts()).toContain("⏳ Tip of 2 SOL ($300) to @target…");
    expect(lastText()).toContain("sent you <b>2 SOL ($300)</b>");
    expect(String((transferSol.mock.calls[0] as any[])[1])).toBe(recipientKey);
    expect((transferSol.mock.calls[0] as any[])[2]).toBe(2 * LAMPORTS);
    const dm = callsTo("sendMessage").at(-1)!;
    expect(dm.payload.chat_id).toBe(TARGET);
    expect(priceSpy.mock.calls[0]?.[0]).toMatchObject({ tokenMint: WSOL_MINT });
  });

  test("replying to a user without a username uses their first name", async () => {
    await tip("/tip 2", { replyFrom: { id: TARGET, is_bot: false, first_name: "Tina" } });

    expect(texts()).toContain("⏳ Tip of 2 SOL ($300) to Tina…");
    expect(primed).toHaveLength(0);
  });

  test("replying to a user with no names falls back to 'User'", async () => {
    await tip("/tip 2", { replyFrom: { id: TARGET, is_bot: false } });
    expect(texts()).toContain("⏳ Tip of 2 SOL ($300) to User…");
  });

  test("token tips transfer the SPL token and value whole-unit tokens without decimals", async () => {
    parseResult = {
      success: true,
      data: {
        amount: 3,
        isSol: false,
        formattedAmount: "3 NFT",
        tokenMint: "NftMint",
        tokenTicker: "NFT",
        decimals: 0,
        tokenWasSpecified: true,
      },
    };
    priceSpy.mockResolvedValue({ price: 2 } as any);

    await tip("/tip 3 NFT", { replyFrom: { id: TARGET, is_bot: false, first_name: "T" } });

    expect(transferToken.mock.calls[0]?.slice(2)).toEqual([
      3,
      "NftMint",
      undefined,
      { expectedDecimals: 0 },
    ]);
    expect(texts()).toContain("⏳ Tip of 3 NFT ($6) to T…");
    expect(priceSpy.mock.calls[0]?.[0]).toMatchObject({ tokenMint: "NftMint" });
  });

  test("the USD suffix is omitted when the price is missing, non-positive or unavailable", async () => {
    const replyFrom = { id: TARGET, is_bot: false, first_name: "T" };

    priceSpy.mockResolvedValue(null);
    await tip("/tip 2", { replyFrom });
    priceSpy.mockResolvedValue({ price: -1 });
    await tip("/tip 2", { replyFrom });
    priceSpy.mockResolvedValue({ price: 0 });
    await tip("/tip 2", { replyFrom });
    priceSpy.mockResolvedValue({ price: Infinity });
    await tip("/tip 2", { replyFrom });
    priceSpy.mockRejectedValue(new Error("price api down"));
    await tip("/tip 2", { replyFrom });

    expect(texts().filter((text) => text === "⏳ Tip of 2 SOL to T…")).toHaveLength(5);
    // Only the failed lookup is logged.
    expect(warnSpy.mock.calls).toEqual([
      ["Failed to fetch token price for tip:", new Error("price api down")],
    ]);
  });

  test("a failed transfer is reported through the command error handler", async () => {
    transferSol.mockImplementation(async () => {
      throw new Error("blockhash not found");
    });

    await tip("/tip 2", { replyFrom: { id: TARGET, is_bot: false, first_name: "T" } });

    expect(errorSpy).toHaveBeenCalledWith("Error in tip command:", expect.any(Error));
  });

  test("an @username typed without an entity is still resolved and removed from the amount", async () => {
    lookups["@bob"] = String(TARGET);

    await tip("/tip 2 @bob SOL");

    expect(parseCalls[0]?.[0]).toEqual(["/tip", "2", "SOL"]);
    expect(parseCalls[0]?.slice(2)).toEqual([CHAT, "tip"]);
    // The typed name found this account; it proves nothing to save.
    expect(primed).toEqual([]);
    expect(loosePrimed).toEqual([]);
    expect(texts()).toContain("⏳ Tip of 2 SOL ($300) to @bob…");
  });

  test("a mention entity pointing past the text is ignored in favour of the typed username", async () => {
    lookups["@bob"] = String(TARGET);

    await tip("/tip @bob 2", { entities: [{ type: "mention", offset: 400, length: 4 }] });

    expect(parseCalls[0]?.[0]).toEqual(["/tip", "2"]);
  });

  test("entities without a type are skipped", async () => {
    lookups["@bob"] = String(TARGET);
    const text = "/tip @bob 2";

    await tip(text, { entities: [{ offset: 5, length: 4 }, mentionEntity(text, "@bob")] });

    expect(parseCalls[0]?.[0]).toEqual(["/tip", "2"]);
  });

  test("a multi-word text mention is removed from the amount and uses the user's username", async () => {
    const text = "/tip Ana Maria 2 SOL";

    await tip(text, {
      entities: [
        {
          type: "text_mention",
          offset: 5,
          length: 9,
          user: { id: TARGET, is_bot: false, first_name: "Ana", username: "ana" },
        },
      ],
    });

    expect(parseCalls[0]?.[0]).toEqual(["/tip", "2", "SOL"]);
    expect(primed).toContainEqual([String(TARGET), "@ana"]);
    expect(texts()).toContain("⏳ Tip of 2 SOL ($300) to @ana…");
  });

  test("an @word typed next to a picked user without a username is not saved as theirs", async () => {
    const text = "/tip Ana 2 @bob";

    await tip(text, {
      entities: [
        {
          type: "text_mention",
          offset: 5,
          length: 3,
          user: { id: TARGET, is_bot: false, first_name: "Ana" },
        },
      ],
    });

    expect(parseCalls[0]?.[0]).toEqual(["/tip", "2", "@bob"]);
    expect(primed).toEqual([]);
    expect(loosePrimed).toEqual([]);
  });

  test("a picked user whose name starts with @ is not saved under that name", async () => {
    const text = "/tip @bob 2";

    await tip(text, {
      entities: [
        { type: "text_mention", offset: 5, length: 4, user: { id: TARGET, is_bot: false } },
      ],
    });

    expect(primed).toEqual([]);
    expect(loosePrimed).toEqual([]);
  });

  test("a text mention covering an @handle uses that handle", async () => {
    const text = "/tip @ana 2";

    await tip(text, {
      entities: [
        { type: "text_mention", offset: 5, length: 4, user: { id: TARGET, is_bot: false } },
      ],
    });

    expect(texts()).toContain("⏳ Tip of 2 SOL ($300) to @ana…");
  });

  test("a text mention without usable offsets falls back to chat member details", async () => {
    overrideApiMethod("getChatMember", (payload) => ({
      status: "member",
      user: { id: payload.user_id, is_bot: false, first_name: "Marta", username: "marta" },
    }));

    await tip("/tip 2 SOL", {
      entities: [{ type: "text_mention", user: { id: TARGET, is_bot: false } }],
    });

    expect(primed).toContainEqual([String(TARGET), "@marta"]);
    // Without a known position nothing is stripped from the amount arguments.
    expect(parseCalls[0]?.[0]).toEqual(["/tip", "2", "SOL"]);
  });

  test("chat member first names are used when there is no username", async () => {
    await tip("/tip 2", {
      entities: [
        { type: "text_mention", offset: -1, length: 3, user: { id: TARGET, is_bot: false } },
      ],
    });

    expect(texts()).toContain("⏳ Tip of 2 SOL ($300) to Member…");
  });

  test("a text mention with a zero length keeps the amount arguments intact", async () => {
    const text = "/tip Zed 2";

    await tip(text, {
      entities: [
        {
          type: "text_mention",
          offset: 5,
          length: 0,
          user: { id: TARGET, is_bot: false, first_name: "Zed" },
        },
      ],
    });

    // Index 1 with a default single-token span removes "Zed".
    expect(parseCalls[0]?.[0]).toEqual(["/tip", "2"]);
    expect(texts()).toContain("⏳ Tip of 2 SOL ($300) to Zed…");
  });

  test("a whitespace-only text mention is treated as a single token", async () => {
    const text = "/tip   Zed 2";

    await tip(text, {
      entities: [
        {
          type: "text_mention",
          offset: 4,
          length: 2,
          user: { id: TARGET, is_bot: false, first_name: "Zed" },
        },
      ],
    });

    expect(parseCalls[0]?.[0]).toEqual(["/tip", "2"]);
  });

  test("chat member lookup failures block a typed username tip", async () => {
    failApiMethod("getChatMember", "Bad Request: user not found");
    lookups["@bob"] = String(TARGET);
    const text = "/tip @bob 2";

    await tip(text, { entities: [mentionEntity(text, "@bob")] });

    expectSenderOnly(
      "I couldn't verify <code>@bob</code>. Reply to their message or pick them from Telegram's mention list.",
    );
    expect(transferSol).not.toHaveBeenCalled();
  });

  test("usernames resolving to ids beyond the safe integer range skip the member lookup", async () => {
    lookups["@huge"] = "123456789012345678901234567890";
    const text = "/tip @huge 2";

    await tip(text, { entities: [mentionEntity(text, "@huge")] });

    expect(callsTo("getChatMember")).toHaveLength(0);
    expect(transferSol).not.toHaveBeenCalled();
  });
});

describe("/tip when the usernames cannot be read", () => {
  test("a failed username read is raised, never answered as an unknown user", async () => {
    botModule.__test_setGameManager({
      findTelegramIdByUsername: () => {
        throw new Error("synthetic-db-down");
      },
      primeUsernameCache: () => {},
    } as any);
    const text = "/tip @bob 1";

    await tip(text, { entities: [mentionEntity(text, "@bob")] });

    expect(errorSpy).toHaveBeenCalledWith(
      "Error in text input handler:",
      expect.objectContaining({ message: "synthetic-db-down" }),
    );
    expect(texts()).toEqual([]);
  });
});

describe("/tip to a mentioned username", () => {
  test("refuses a stale username instead of paying an account with a different handle", async () => {
    lookups["@bob"] = String(TARGET);
    overrideApiMethod("getChatMember", (payload) => ({
      status: "member",
      user: { id: payload.user_id, is_bot: false, first_name: "Member", username: "someone_else" },
    }));
    const text = "/tip @bob 2";

    await tip(text, { entities: [mentionEntity(text, "@bob")] });

    expect(primed).toEqual([]);
    expect(loosePrimed).toEqual([]);
    expectSenderOnly(
      "I couldn't verify <code>@bob</code>. Reply to their message or pick them from Telegram's mention list.",
    );
    expect(transferSol).not.toHaveBeenCalled();
    expect(transferToken).not.toHaveBeenCalled();
  });

  test("a Telegram outage prevents a typed username tip", async () => {
    lookups["@bob"] = String(TARGET);
    failApiMethod("getChatMember", "Bad Request: user not found");
    await tip("/tip @bob 2 SOL");
    expectSenderOnly(
      "I couldn't verify <code>@bob</code>. Reply to their message or pick them from Telegram's mention list.",
    );
    expect(transferSol).not.toHaveBeenCalled();
    expect(transferToken).not.toHaveBeenCalled();
  });
});

describe("/tip inputs that reach the handler", () => {
  test("an anonymous sender is only told to open a direct chat", async () => {
    lookups["@bob"] = String(TARGET);
    const text = "/tip @bob 1";

    await tip(text, { from: null, entities: [mentionEntity(text, "@bob")] });

    expect(texts()).toEqual([
      "❌ Unable to resolve your Telegram identity. Please open a direct chat with the bot and try again.",
    ]);
    expect(callsTo("getChatMember")).toHaveLength(0);
  });

  test("a reply tip reads each word of the command, however it is spaced", async () => {
    await tip("/tip  2 \t SOL ", { replyFrom: { id: TARGET, is_bot: false, first_name: "T" } });

    expect(parseCalls).toEqual([[["/tip", "2", "SOL"], 1, CHAT, "tip"]]);
  });

  test("a /tip in a photo caption only explains usage, even as a reply", async () => {
    await tip("/tip 2", {
      caption: true,
      replyFrom: { id: TARGET, is_bot: false, first_name: "T" },
    });

    expectSenderOnly(USAGE);
    expect(parseCalls).toHaveLength(0);
  });

  test("a bare /tip that replies to a bot refuses the bot", async () => {
    await tip("/tip", { replyFrom: { id: TARGET, is_bot: true, first_name: "Bot" } });

    expectSenderOnly("You cannot tip bots!");
  });

  test("a bare /tip explains usage before it looks at any mention", async () => {
    await tip("/tip", {
      entities: [
        { type: "text_mention", offset: 1, length: 3, user: { id: TARGET, is_bot: true } },
      ],
    });

    expectSenderOnly(USAGE);
  });

  test("a picked user is tipped by first name when Telegram cannot find the member", async () => {
    failApiMethod("getChatMember", "Bad Request: user not found");

    await tip("/tip 2", {
      entities: [
        {
          type: "text_mention",
          offset: -1,
          length: 3,
          user: { id: TARGET, is_bot: false, first_name: "Pat" },
        },
      ],
    });

    expect(texts()).toContain("⏳ Tip of 2 SOL ($300) to Pat…");
    expect(transferSol).toHaveBeenCalledTimes(1);
  });

  test("a picked user without a name or member details is tipped as 'User'", async () => {
    failApiMethod("getChatMember", "Bad Request: user not found");

    await tip("/tip 2", {
      entities: [
        { type: "text_mention", offset: -1, length: 3, user: { id: TARGET, is_bot: false } },
      ],
    });

    expect(texts()).toContain("⏳ Tip of 2 SOL ($300) to User…");
    expect(transferSol).toHaveBeenCalledTimes(1);
  });

  test("a sender with a blank name is named by id in the recipient's notice", async () => {
    await tip("/tip 2", {
      from: { id: SENDER, is_bot: false, first_name: " " },
      replyFrom: { id: TARGET, is_bot: false, first_name: "T" },
    });

    expect(lastCall("sendMessage")?.payload).toEqual({
      chat_id: TARGET,
      text: `💸 <a href="tg://user?id=${SENDER}">User ${SENDER}</a> sent you <b>2 SOL ($300)</b>.`,
      parse_mode: "HTML",
    });
  });
});

describe("the tip confirmation", () => {
  const MAINNET = "https://api.mainnet-beta.solana.com";
  const onMainnet = async (run: () => Promise<unknown>) => {
    const original = process.env["RPC_URL"];
    process.env["RPC_URL"] = MAINNET;
    try {
      await run();
    } finally {
      if (original === undefined) Reflect.deleteProperty(process.env, "RPC_URL");
      else process.env["RPC_URL"] = original;
    }
  };
  const replyFrom = { id: TARGET, is_bot: false, first_name: "Target", username: "target" };

  test("the progress reply becomes the confirmation, with no transaction link on mainnet", async () => {
    await onMainnet(() => tip("/tip 2", { replyFrom }));

    const progress = callsTo("sendMessage").find(
      (call) => call.payload.text === "⏳ Tip of 2 SOL ($300) to @target…",
    );
    expect(progress?.payload).toMatchObject({ chat_id: CHAT, reply_to_message_id: updateId });
    expect(lastCall("editMessageText")?.payload).toEqual({
      chat_id: CHAT,
      message_id: messageIdOf(progress),
      text: "✅ Tip of 2 SOL ($300) to @target sent",
      parse_mode: "HTML",
      link_preview_options: { is_disabled: false },
    });
  });

  test.each([
    ["@username", { first_name: "Target", username: "error" }, "@error"],
    ["first name", { first_name: "Error 404" }, "Error 404"],
  ])("a recipient's %s that reads like an error changes no message", async (_field, who, name) => {
    await onMainnet(() =>
      tip("/tip 2", {
        from: { id: SENDER, is_bot: false, first_name: "Exception" },
        replyFrom: { id: TARGET, is_bot: false, ...who },
      }),
    );

    expect(texts().map(asRead)).toEqual([
      `⏳ Tip of 2 SOL ($300) to ${name}…`,
      `✅ Tip of 2 SOL ($300) to ${name} sent`,
      `💸 <a href="tg://user?id=${SENDER}">Exception</a> sent you <b>2 SOL ($300)</b>.`,
    ]);
  });

  test("a recipient who cannot get the message is logged, and the tip still counts", async () => {
    overrideApiMethod("sendMessage", (payload) =>
      payload.chat_id === TARGET
        ? { ok: false, error_code: 403, description: "Forbidden: bot was blocked by the user" }
        : { message_id: 77, date: 0, chat: { id: payload.chat_id, type: "supergroup" } },
    );

    await tip("/tip 2", { replyFrom });

    expect(lastCall("editMessageText")?.payload.text).toBe(
      "✅ Tip of 2 SOL ($300) to @target sent",
    );
    expect(warnSpy.mock.calls.map((call: unknown[]) => call[0])).toEqual([
      "Post-transaction action failed:",
    ]);
    expect(errorSpy).not.toHaveBeenCalled();
  });
});

describe("saved tips", () => {
  const DAY_MS = 24 * 60 * 60 * 1000;
  const target = { id: TARGET, is_bot: false, first_name: "Target", username: "target" };
  const tipsDb = () => botModule.__test_getGameDatabase();
  let savedNetwork: string | undefined;

  beforeEach(() => {
    tipsDb().clearForTesting();
    savedNetwork = process.env.SOLANA_NETWORK;
    // Solscan shows no local network, so tip lines have no 🔎 link here.
    process.env.SOLANA_NETWORK = "http://localhost:8899";
  });

  afterEach(() => {
    if (savedNetwork === undefined) Reflect.deleteProperty(process.env, "SOLANA_NETWORK");
    else process.env.SOLANA_NETWORK = savedNetwork;
    tipsDb().clearForTesting();
  });

  /** Saves a tip of 1 SOL ($10) from the sender to the target in the group, `ago` ms ago. */
  const saveTip = (overrides: Partial<TipRecord> = {}, ago = 0): number => {
    const sentAt = Date.now() - ago;
    const clock = spyOn(Date, "now").mockReturnValue(sentAt);
    try {
      tipsDb().recordTip({
        signature: `synthetic-tip-${++updateId}`,
        chatId: CHAT,
        sender: String(SENDER),
        senderName: "Sender",
        recipient: String(TARGET),
        recipientName: "@target",
        amount: LAMPORTS,
        tokenTicker: "SOL",
        tokenDecimals: 9,
        usd: 10,
        ...overrides,
      });
    } finally {
      clock.mockRestore();
    }
    return sentAt;
  };

  describe("/tip", () => {
    test("saves who tipped whom, where, how much and what it was worth", async () => {
      await tip("/tip 2", { replyFrom: target });

      const saved = {
        signature: "sol-sig",
        amount: 2 * LAMPORTS,
        tokenTicker: "SOL",
        tokenDecimals: 9,
        usd: 300,
        sentAt: expect.any(Number),
      };
      expect(tipsDb().getPlayerTips(String(TARGET), 0, CHAT)).toEqual([
        { ...saved, direction: "received", otherName: "Sender" },
      ]);
      expect(tipsDb().getPlayerTips(String(SENDER), 0, CHAT)).toEqual([
        { ...saved, direction: "sent", otherName: "@target" },
      ]);
    });

    test("saves no dollars when the token has no price", async () => {
      priceSpy.mockResolvedValue(null);

      await tip("/tip 2", { replyFrom: target });

      expect(tipsDb().getPlayerTips(String(TARGET), 0, CHAT)[0]?.usd).toBeNull();
    });

    test("saves nothing when the transfer fails", async () => {
      transferSol.mockImplementation(async () => {
        throw new Error("blockhash not found");
      });

      await tip("/tip 2", { replyFrom: target });

      expect(tipsDb().getPlayerTips(String(SENDER), 0, null)).toEqual([]);
    });
  });

  describe("/tips", () => {
    test("shows the recipient and the sender the same tip, each from their side", async () => {
      await tip("/tip 2", { replyFrom: target });
      const date = formatCompactDate(tipsDb().getPlayerTips(String(TARGET), 0, null)[0]!.sentAt);

      await sendText("/tips", { userId: TARGET, username: "target" });
      expect(lastCall("sendMessage")?.payload).toMatchObject({
        chat_id: TARGET,
        text: [
          "💸 <b>Tips</b>: @target [30D]",
          "📥 Received $300.00 • 📤 Sent $0.00",
          "────────",
          "All (1)",
          `• 📥 2 SOL ($300.00) • from Sender • ${date}`,
        ].join("\n"),
        parse_mode: "HTML",
        link_preview_options: { is_disabled: true },
      });
      expect(buttons(lastCall("sendMessage"))).toEqual([
        { text: "Received (1)", data: `tips_tab:received:0:${TARGET}` },
        { text: "Sent (0)", data: `tips_tab:sent:0:${TARGET}` },
        { text: "[All (1)]", data: `tips_tab:all:0:${TARGET}` },
        { text: "🔁 Refresh", data: `tips_refresh:${TARGET}` },
      ]);

      await sendText("/tips", { userId: SENDER });
      expect(lastText()).toBe(
        [
          "💸 <b>Tips</b>: Tester [30D]",
          "📥 Received $0.00 • 📤 Sent $300.00",
          "────────",
          "All (1)",
          `• 📤 2 SOL ($300.00) • to @\u2060target • ${date}`,
        ].join("\n"),
      );
    });

    test("keeps the dollars of the day of the tip", async () => {
      await tip("/tip 2", { replyFrom: target });
      priceSpy.mockClear();
      priceSpy.mockResolvedValue(fake<priceService.CachedPriceLookup>({ price: 1 }));

      await sendText("/tips", { userId: TARGET });

      expect(lastText()).toContain("📥 Received $300.00 • ");
      expect(priceSpy).not.toHaveBeenCalled();
    });

    test("links each tip to its transaction in a private chat, but not in a group", async () => {
      const sentAt = saveTip({ signature: "synthetic-link" });
      process.env.SOLANA_NETWORK = "https://api.mainnet-beta.solana.com";

      await sendText("/tips", { userId: TARGET });

      expect(lastText()?.split("\n").at(-1)).toBe(
        `• 📥 1 SOL ($10.00) <a href="https://solscan.io/tx/synthetic-link">🔎</a>` +
          ` • from Sender • ${formatCompactDate(sentAt)}`,
      );

      await sendText("/tips", { userId: TARGET, chatId: CHAT });

      expect(lastText()?.split("\n").at(-1)).toBe(
        `• 📥 1 SOL ($10.00) • from Sender • ${formatCompactDate(sentAt)}`,
      );
    });

    test("a tip without a price shows no dollars and adds none, and names are escaped", async () => {
      saveTip();
      const sentAt = saveTip({
        senderName: "<Ana & co>",
        amount: 1_560_000_000_000,
        tokenTicker: "A&B",
        tokenDecimals: 6,
        usd: null,
      });

      await sendText("/tips", { userId: TARGET });

      const lines = lastText()!.split("\n");
      expect(lines[1]).toBe("📥 Received $10.00 • 📤 Sent $0.00");
      expect(lines).toContain(
        `• 📥 1.5M A&amp;B • from &lt;Ana &amp; co&gt; • ${formatCompactDate(sentAt)}`,
      );
      expect(lines.slice(-2)).toEqual([
        "",
        "⚠️ I couldn't get a USD price for some tips when they were sent; they count as $0.",
      ]);
    });

    test("shows a list whose names and token read like errors", async () => {
      const sentAt = saveTip({
        senderName: "Error 404",
        tokenTicker: "E\u2060R\u2060R\u2060O\u2060R",
      });

      await sendText("/tips", { userId: TARGET, firstName: "Exception" });

      const lines = asRead(lastText() ?? "").split("\n");
      expect(lines[0]).toBe("💸 <b>Tips</b>: Exception [30D]");
      expect(lines.at(-1)).toBe(
        `• 📥 1 ERROR ($10.00) • from Error 404 • ${formatCompactDate(sentAt)}`,
      );
    });

    test("shows the whole amount of a small tip, and shortens it from 1,000 tokens on", async () => {
      const token = { tokenTicker: "TKA", tokenDecimals: 8, usd: null };
      for (const [amount, shown] of [
        [10, "0.0000001"],
        [99_999_999_999, "999.99999999"],
        [100_000_000_000, "1k"],
      ] as const) {
        const sentAt = saveTip({ ...token, amount });

        await sendText("/tips", { userId: TARGET });

        expect(lastText()!.split("\n")).toContain(
          `• 📥 ${shown} TKA • from Sender • ${formatCompactDate(sentAt)}`,
        );
      }
    });

    test("in a group, shows only the tips made there, also from the buttons", async () => {
      saveTip();
      saveTip({ chatId: SENDER, usd: 5 });
      const header = [
        "💸 <b>Tips</b> in this group: Tester [30D]",
        "📥 Received $10.00 • 📤 Sent $0.00",
        "────────",
      ];

      await sendText("/tips", { userId: TARGET, chatId: CHAT });
      expect(lastText()!.split("\n").slice(0, 4)).toEqual([...header, "All (1)"]);

      await press(`tips_tab:received:0:${TARGET}`, { userId: TARGET, chatId: CHAT });
      expect(lastText()!.split("\n").slice(0, 4)).toEqual([...header, "📥 Received (1)"]);

      await sendText("/tips", { userId: TARGET });
      expect(lastText()!.split("\n").slice(0, 4)).toEqual([
        "💸 <b>Tips</b>: Tester [30D]",
        "📥 Received $15.00 • 📤 Sent $0.00",
        "────────",
        "All (2)",
      ]);
    });

    test("says when there are no tips, in the group or anywhere", async () => {
      saveTip({ chatId: SENDER });

      await sendText("/tips", { userId: TARGET, chatId: CHAT });
      expect(lastText()).toBe("You don't have any recent tips in this group.");

      await sendText("/tips", { userId: TARGET + 1 });
      expect(lastText()).toBe("You don't have any recent tips.");
    });

    test("covers the last 30 days", async () => {
      saveTip({}, 30 * DAY_MS + 60_000);
      await sendText("/tips", { userId: TARGET });
      expect(lastText()).toBe("You don't have any recent tips.");

      saveTip({}, 30 * DAY_MS - 60_000);
      await sendText("/tips", { userId: TARGET });
      expect(lastText()).toContain("\nAll (1)\n");
    });

    test("turns pages of five and opens tabs for its owner", async () => {
      for (let hours = 0; hours < 6; hours++) saveTip({}, hours * 60 * 60 * 1000);
      const oldest = tipsDb().getPlayerTips(String(TARGET), 0, null).at(-1)!;

      await press(`tips_tab:received:1:${TARGET}`, { userId: TARGET });

      expect(lastText()!.split("\n").slice(3)).toEqual([
        "📥 Received (6) • Page 2/2",
        `• 📥 1 SOL ($10.00) • from Sender • ${formatCompactDate(oldest.sentAt)}`,
      ]);
      expect(buttons(lastCall("editMessageText")).slice(3)).toEqual([
        { text: "◀ Prev", data: `tips_tab:received:0:${TARGET}` },
        { text: "🔁 Refresh", data: `tips_refresh:${TARGET}` },
      ]);

      await press(`tips_tab:sent:0:${TARGET}`, { userId: TARGET });

      expect(lastText()!.split("\n").slice(3)).toEqual(["", "<i>No tips in this category.</i>"]);
      expect(answers()).toEqual([undefined, undefined]);

      await press(`tips_tab:sent:0:${SENDER}`, { userId: SENDER });

      expect(lastText()!.split("\n")[3]).toBe("📤 Sent (6) • Page 1/2");

      await press(`tips_tab:all:1:${SENDER}`, { userId: SENDER });

      expect(lastText()!.split("\n")[3]).toBe("All (6) • Page 2/2");
    });

    test("a message without a sender is only told to open a direct chat", async () => {
      await tip("/tips", { from: null });

      expect(texts()).toEqual([
        "❌ Unable to resolve your Telegram identity. Please open a direct chat with the bot and try again.",
      ]);
      expect(errorSpy).not.toHaveBeenCalled();
    });

    test("nobody else can turn or refresh someone's list", async () => {
      saveTip();

      await press(`tips_tab:sent:0:${TARGET}`, { userId: SENDER });
      await press(`tips_refresh:${TARGET}`, { userId: SENDER });

      expect(answers()).toEqual(["This isn't your tips list.", "This isn't your tips list."]);
      expect(callsTo("editMessageText")).toEqual([]);
    });

    test("refresh goes back to the first page of all the tips", async () => {
      saveTip();

      await press(`tips_refresh:${TARGET}`, { userId: TARGET });

      expect(lastText()!.split("\n")[3]).toBe("All (1)");
      expect(answers()).toEqual(["Refreshed!"]);
    });

    test("a failed read goes through the command error handler", async () => {
      stub(tipsDb(), "getPlayerTips", () => {
        throw new Error("db offline");
      });

      await sendText("/tips", { userId: TARGET });

      expect(errorSpy).toHaveBeenCalledWith("Error in tips command:", expect.any(Error));
    });
  });

  describe("/tipboard", () => {
    const EVA = 71_003;
    const GONE = 71_004;

    beforeEach(() => {
      Object.assign(names, {
        [SENDER]: "Sender",
        [TARGET]: "@target",
        [EVA]: "<Eva>",
        [GONE]: "@gone",
      });
      overrideApiMethod("getChatMember", (payload) => ({
        status: payload.user_id === GONE ? "left" : "member",
        user: { id: payload.user_id, is_bot: false, first_name: "Member" },
      }));
    });

    const askBoard = (command = "/tb") => sendText(command, { userId: SENDER, chatId: CHAT });
    const checkedIds = () => callsTo("getChatMember").map((call) => call.payload.user_id);

    test("is only available in groups", async () => {
      await sendText("/tipboard", { userId: SENDER });

      expect(lastText()).toBe("❌ Tipboard is only available in group chats.");
    });

    test("ranks who sent and who received the most in the group, members only", async () => {
      saveTip({ usd: 100 });
      saveTip({ usd: 20 });
      saveTip({ usd: 45.5, sender: String(EVA) });
      saveTip({ usd: 500, sender: String(GONE), recipient: String(EVA) });
      saveTip({ usd: 900, recipient: String(GONE) });

      await askBoard();

      expect(lastCall("sendMessage")?.payload).toMatchObject({
        chat_id: CHAT,
        text: [
          "💸 <b>Test Group</b> Tips [30D]",
          "",
          "<b>📤 Top senders</b>",
          "1. 🥇 <b>Sender</b> $1.0k • 3 tips",
          "2. 🥈 <b>&lt;Eva&gt;</b> $45.50 • 1 tip",
          "",
          "<b>📥 Top receivers</b>",
          "1. 🥇 <b>&lt;Eva&gt;</b> $500.00 • 1 tip",
          "2. 🥈 <b>@\u2060target</b> $165.50 • 3 tips",
        ].join("\n"),
        parse_mode: "HTML",
      });
      // Someone in both lists is checked once.
      expect(checkedIds().sort()).toEqual([SENDER, TARGET, EVA, GONE]);
    });

    test("shows a group and people whose names read like errors", async () => {
      names[SENDER] = "Error 404";
      saveTip();

      await sendText("/tb", { userId: SENDER, chatId: CHAT, chatTitle: "Trial & Error" });

      expect(asRead(lastText() ?? "")).toBe(
        [
          "💸 <b>Trial &amp; Error</b> Tips [30D]",
          "",
          "<b>📤 Top senders</b>",
          "1. 🥇 <b>Error 404</b> $10.00 • 1 tip",
          "",
          "<b>📥 Top receivers</b>",
          "1. 🥇 <b>@target</b> $10.00 • 1 tip",
        ].join("\n"),
      );
    });

    test("counts only the last 30 days of this group's tips", async () => {
      saveTip({ usd: 1 });
      saveTip({ usd: 100, chatId: SENDER });
      saveTip({ usd: 100 }, 30 * DAY_MS + 60_000);

      await askBoard("/tipboard");

      expect(lastText()).toBe(
        [
          "💸 <b>Test Group</b> Tips [30D]",
          "",
          "<b>📤 Top senders</b>",
          "1. 🥇 <b>Sender</b> $1.00 • 1 tip",
          "",
          "<b>📥 Top receivers</b>",
          "1. 🥇 <b>@\u2060target</b> $1.00 • 1 tip",
        ].join("\n"),
      );
    });

    test("shows five people per list and asks about no more than it needs", async () => {
      const people = [1, 2, GONE, 3, 4, 5, 6, 7, 8, 9, 10, 11];
      people.forEach((id, index) => {
        names[id] = `P${id}`;
        saveTip({ sender: String(id), usd: 100 - index });
      });

      await askBoard();

      const senders = lastText()!.split("\n\n")[1]!.split("\n").slice(1);
      expect(senders).toEqual([
        "1. 🥇 <b>P1</b> $100.00 • 1 tip",
        "2. 🥈 <b>P2</b> $99.00 • 1 tip",
        "3. 🥉 <b>P3</b> $97.00 • 1 tip",
        "4. <b>P4</b> $96.00 • 1 tip",
        "5. <b>P5</b> $95.00 • 1 tip",
      ]);
      expect(checkedIds()).not.toContain(11);
    });

    test("a second look does not ask Telegram about the same people again", async () => {
      saveTip();

      await askBoard();
      await askBoard();

      expect(checkedIds()).toEqual([SENDER, TARGET]);
    });

    test("keeps someone whose tips had no price, and says that they count as $0", async () => {
      saveTip({ usd: null });
      saveTip({ usd: 3, sender: String(EVA) });

      await askBoard();

      expect(lastText()).toBe(
        [
          "💸 <b>Test Group</b> Tips [30D]",
          "",
          "<b>📤 Top senders</b>",
          "1. 🥇 <b>&lt;Eva&gt;</b> $3.00 • 1 tip",
          "2. 🥈 <b>Sender</b> $0.00 • 1 tip",
          "",
          "<b>📥 Top receivers</b>",
          "1. 🥇 <b>@\u2060target</b> $3.00 • 2 tips",
          "",
          "⚠️ I couldn't get a USD price for some tips when they were sent; they count as $0.",
        ].join("\n"),
      );
    });

    test("says only that there are no tips when everyone with one left", async () => {
      saveTip({ usd: null, sender: String(GONE), recipient: String(GONE + 1) });
      overrideApiMethod("getChatMember", (payload) => ({
        status: "left",
        user: { id: payload.user_id, is_bot: false, first_name: "Member" },
      }));

      await askBoard();

      expect(lastText()).toBe(
        "💸 <b>Tips</b> [30D]\n\nNo tips yet - send one with /tip to appear here.",
      );
    });

    test("says when Telegram gives no answer about someone, who may be missing", async () => {
      saveTip();
      saveTip({ sender: String(EVA) });
      overrideApiMethod("getChatMember", (payload) =>
        payload.user_id === EVA
          ? { ok: false, error_code: 500, description: "Internal Server Error" }
          : {
              status: "member",
              user: { id: payload.user_id, is_bot: false, first_name: "Member" },
            },
      );

      await askBoard();

      expect(lastText()).toBe(
        [
          "💸 <b>Test Group</b> Tips [30D]",
          "",
          "<b>📤 Top senders</b>",
          "1. 🥇 <b>Sender</b> $10.00 • 1 tip",
          "",
          "<b>📥 Top receivers</b>",
          "1. 🥇 <b>@\u2060target</b> $20.00 • 2 tips",
          "",
          "⚠️ I couldn't check if some people are still in this group, so they may be missing. Try again in a moment.",
        ].join("\n"),
      );
    });

    test("does not say that there are no tips when Telegram gives no answer", async () => {
      saveTip();
      failApiMethod("getChatMember", "Too Many Requests: retry after 90", 429);

      await askBoard();

      expect(lastText()).toBe(
        "💸 <b>Test Group</b> Tips [30D]\n\n" +
          "⚠️ I couldn't check if some people are still in this group, so they may be missing. Try again in a moment.",
      );
    });

    test("leaves out a list whose people all left", async () => {
      saveTip({ recipient: String(GONE) });

      await askBoard();

      expect(lastText()).toBe(
        [
          "💸 <b>Test Group</b> Tips [30D]",
          "",
          "<b>📤 Top senders</b>",
          "1. 🥇 <b>Sender</b> $10.00 • 1 tip",
        ].join("\n"),
      );
    });

    test("says when nobody here has tips", async () => {
      await askBoard();

      expect(lastText()).toBe(
        "💸 <b>Tips</b> [30D]\n\nNo tips yet - send one with /tip to appear here.",
      );
      expect(checkedIds()).toEqual([]);
    });

    test("a failed read goes through the command error handler", async () => {
      stub(tipsDb(), "getTipTotals", () => {
        throw new Error("db offline");
      });

      await askBoard();

      expect(errorSpy).toHaveBeenCalledWith("Error in tipboard command:", expect.any(Error));
    });
  });
});
