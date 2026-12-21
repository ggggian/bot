import type { Bot, Context } from "grammy";
import type { InlineKeyboardButton, User } from "grammy/types";
import {
  answerCallbackWithGrace,
  getRequiredTelegramIdForContext,
  handleCallbackErrorSafe,
  safeAnswerCallbackQuery,
} from "../utils/context-helpers";
import { sanitizeTelegramDisplayName } from "../utils/telegram-display";
import { isMessageNotModified } from "../utils/telegram-errors";

export interface HistoryPage {
  text: string;
  keyboard: InlineKeyboardButton[][];
  /** What the command answers instead when there is nothing to list; null when there is. */
  emptyReply: string | null;
}

export interface HistoryListOptions<Tab extends string> {
  /** The command, and the start of the data of its buttons (see buildHistoryKeyboard). */
  name: string;
  tabs: readonly Tab[];
  /** The command and Refresh open the first page of "all". */
  loadPage: (
    ctx: Context,
    owner: { id: string; name: string },
    tab: Tab | "all",
    page: number,
  ) => Promise<HistoryPage>;
  handleCommandError: (ctx: Context, error: unknown, command: string) => Promise<void>;
}

/** The name above a list: the @username, or else the first name. */
const listOwnerName = (from: User | undefined): string => {
  // Stryker disable next-line OptionalChaining: only a known user gets here
  if (from?.username) {
    return `@${from.username}`;
  }
  // Stryker disable next-line OptionalChaining: only a known user gets here
  return sanitizeTelegramDisplayName(from?.first_name);
};

/** A command that lists a person's own history, with tabs and pages that only they can turn. */
export const createHistoryList = <Tab extends string>({
  name,
  tabs,
  loadPage,
  handleCommandError,
}: HistoryListOptions<Tab>) => {
  const tabPattern = new RegExp(`^${name}_tab:(${tabs.join("|")}):(\\d+):(\\d+)$`);
  const refreshPattern = new RegExp(`^${name}_refresh:(\\d+)$`);

  const messageOptions = (keyboard: InlineKeyboardButton[][]) => ({
    parse_mode: "HTML" as const,
    reply_markup: { inline_keyboard: keyboard },
    link_preview_options: { is_disabled: true },
  });

  const handleCommand = async (ctx: Context): Promise<void> => {
    const telegramId = await getRequiredTelegramIdForContext(ctx);
    if (telegramId == null) {
      return;
    }

    try {
      const owner = { id: telegramId.toString(), name: listOwnerName(ctx.from) };
      const { text, keyboard, emptyReply } = await loadPage(ctx, owner, "all", 0);
      if (emptyReply) {
        await ctx.reply(emptyReply);
        return;
      }
      await ctx.reply(text, messageOptions(keyboard));
    } catch (error) {
      await handleCommandError(ctx, error, name);
    }
  };

  /**
   * Shows one tab and page of a list to its owner. Anyone else gets a refusal.
   * Returns whether the list was shown.
   */
  const editList = async (
    ctx: Context,
    ownerId: string,
    tab: Tab | "all",
    page: number,
  ): Promise<boolean> => {
    // Stryker disable next-line OptionalChaining: a callback query always has a sender
    if (ctx.from?.id.toString() !== ownerId) {
      await safeAnswerCallbackQuery(ctx, `This isn't your ${name} list.`);
      return false;
    }

    const owner = { id: ownerId, name: listOwnerName(ctx.from) };
    const { text, keyboard } = await loadPage(ctx, owner, tab, page);
    try {
      await ctx.editMessageText(text, messageOptions(keyboard));
    } catch (editError) {
      // The tab that is already shown leaves the message unchanged.
      if (!isMessageNotModified(editError)) {
        throw editError;
      }
    }
    return true;
  };

  const handleTab = async (ctx: Context): Promise<void> => {
    // Stryker disable next-line OptionalChaining: a callback query that is routed here always has data
    const match = ctx.callbackQuery?.data?.match(tabPattern);
    if (!match || !match[1] || !match[2] || !match[3]) {
      await safeAnswerCallbackQuery(ctx, "Invalid request.");
      return;
    }

    if (await editList(ctx, match[3], match[1] as Tab, parseInt(match[2], 10))) {
      await safeAnswerCallbackQuery(ctx);
    }
  };

  const handleRefresh = async (ctx: Context): Promise<void> => {
    // Only routed for data matching refreshPattern.
    const ownerId = ctx.callbackQuery!.data!.slice(`${name}_refresh:`.length);
    if (await editList(ctx, ownerId, "all", 0)) {
      await safeAnswerCallbackQuery(ctx, "Refreshed!");
    }
  };

  const registerCallbacks = (bot: Bot): void => {
    bot.callbackQuery(tabPattern, async (ctx) => {
      try {
        await answerCallbackWithGrace(ctx, () => handleTab(ctx));
      } catch (error) {
        await handleCallbackErrorSafe(ctx, error, `${name} tab`);
      }
    });
    bot.callbackQuery(refreshPattern, async (ctx) => {
      try {
        await answerCallbackWithGrace(ctx, () => handleRefresh(ctx));
      } catch (error) {
        await handleCallbackErrorSafe(ctx, error, `${name} refresh`);
      }
    });
  };

  return { handleCommand, handleTab, registerCallbacks };
};
