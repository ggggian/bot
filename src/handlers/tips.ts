import type { Context } from "grammy";
import { isGroupChat } from "../utils/context-helpers";
import {
  escapeHtml,
  formatAmount,
  formatCompactTokenDisplay,
  formatCompactUsd,
} from "../utils/format-amount";
import { formatCompactDate } from "../utils/format-time";
import type { GameDatabase, PlayerTip, TipTotal } from "../utils/game-database";
import { createGroupMemberFilter } from "../utils/group-members";
import { buildHistoryKeyboard, pageOf } from "../utils/history-pages";
import { firstIncluded, formatRankedName, LEADERBOARD_PLAYER_LIMIT } from "../utils/leaderboard-ui";
import { NetworkDetector } from "../utils/network-detector";
import {
  sanitizeTelegramDisplayName,
  sanitizeTelegramDisplayNameWithoutMention,
} from "../utils/telegram-display";
import { createHistoryList, type HistoryListOptions } from "./history-list";

const TIPS_DAYS = 30;

const UNPRICED_TIPS_NOTE =
  "⚠️ I couldn't get a USD price for some tips when they were sent; they count as $0.";
const UNCHECKED_PEOPLE_NOTE =
  "⚠️ I couldn't check if some people are still in this group, so they may be missing. Try again in a moment.";

export type TipsTab = "received" | "sent" | "all";

export interface TipsModuleDeps {
  gameDb: Pick<
    GameDatabase,
    | "getPlayerTips"
    | "getTipTotals"
    | "eraseTipDetails"
    | "getCachedMemberships"
    | "saveMembershipCacheBatch"
  >;
  /** A person's current name, as /leaderboard shows it. */
  getDisplayName: (ctx: Context, telegramId: string) => Promise<string>;
  handleCommandError: HistoryListOptions<TipsTab>["handleCommandError"];
}

const tipsStart = (): number => Date.now() - TIPS_DAYS * 24 * 60 * 60 * 1000;

const sumUsd = (tips: PlayerTip[]): number => tips.reduce((sum, tip) => sum + (tip.usd ?? 0), 0);

/** 📥 1.5M TIMBA ($3.20) 🔎 • from @ana • 12 Nov 14:30 */
const formatTip = (tip: PlayerTip, withLink: boolean): string => {
  const received = tip.direction === "received";
  const exact = formatAmount(tip.amount, tip.tokenDecimals);
  // The compact form keeps six decimals, which would show a tiny tip as zero.
  const amount = Number(exact) < 1000 ? exact : formatCompactTokenDisplay(exact);
  const usd = tip.usd === null ? "" : ` (${formatCompactUsd(tip.usd)})`;
  const url = withLink ? NetworkDetector.buildSolscanTxUrl(tip.signature) : null;
  const link = url ? ` <a href="${escapeHtml(url)}">🔎</a>` : "";
  const name = escapeHtml(sanitizeTelegramDisplayNameWithoutMention(tip.otherName));
  return [
    `${received ? "📥" : "📤"} ${escapeHtml(`${amount} ${tip.tokenTicker}`)}${usd}${link}`,
    `${received ? "from" : "to"} ${name}`,
    formatCompactDate(tip.sentAt),
  ].join(" • ");
};

const formatTipboardList = (title: string, people: Array<TipTotal & { name: string }>): string =>
  [
    `<b>${title}</b>`,
    ...people.map(
      ({ name, totalUsd, tips }, position) =>
        `${formatRankedName(name, position)} ${formatCompactUsd(totalUsd)} • ` +
        `${tips} ${tips === 1 ? "tip" : "tips"}`,
    ),
  ].join("\n");

/** /tips, a person's own tips, and /tipboard, a group's top tippers. */
export const createTipsModule = (deps: TipsModuleDeps) => {
  const list = createHistoryList<TipsTab>({
    name: "tips",
    tabs: ["received", "sent", "all"],
    handleCommandError: deps.handleCommandError,
    loadPage: async (ctx, owner, tab, page) => {
      // In a group, only the tips made there: nobody there sees the ones made elsewhere.
      const inGroup = isGroupChat(ctx);
      const all = deps.gameDb.getPlayerTips(owner.id, tipsStart(), inGroup ? ctx.chat!.id : null);
      const where = inGroup ? " in this group" : "";
      const received = all.filter((tip) => tip.direction === "received");
      const sent = all.filter((tip) => tip.direction === "sent");

      const tips = { received, sent, all }[tab];
      const { items, label } = pageOf(tips, page);
      // A transaction shows the wallets of both people, so a group gets no links to them.
      const lines = items.map((tip) => `• ${formatTip(tip, !inGroup)}`);
      const title = { received: "📥 Received", sent: "📤 Sent", all: "All" }[tab];
      const body =
        tips.length === 0
          ? "\n<i>No tips in this category.</i>"
          : `${title} (${tips.length})${label}\n${lines.join("\n")}`;

      return {
        text: [
          `💸 <b>Tips</b>${where}: ${escapeHtml(owner.name)} [${TIPS_DAYS}D]`,
          `📥 Received ${formatCompactUsd(sumUsd(received))} • 📤 Sent ${formatCompactUsd(sumUsd(sent))}`,
          "────────",
          body,
          ...(all.some(({ usd }) => usd === null) ? ["", UNPRICED_TIPS_NOTE] : []),
        ].join("\n"),
        keyboard: buildHistoryKeyboard(
          "tips",
          owner.id,
          [
            { label: "Received", tab: "received", count: received.length },
            { label: "Sent", tab: "sent", count: sent.length },
            { label: "All", tab: "all", count: all.length },
          ],
          tab,
          page,
        ),
        emptyReply: all.length === 0 ? `You don't have any recent tips${where}.` : null,
      };
    },
  });

  const handleTipboard = async (ctx: Context): Promise<void> => {
    if (!isGroupChat(ctx)) {
      await ctx.reply("❌ Tipboard is only available in group chats.");
      return;
    }

    try {
      const { id: chatId, title } = ctx.chat!;
      const since = tipsStart();
      const senders = deps.gameDb.getTipTotals(chatId, since, "sender");
      const recipients = deps.gameDb.getTipTotals(chatId, since, "recipient");
      const { keepMembers, failedChecks } = createGroupMemberFilter(ctx.api, deps.gameDb, chatId, [
        ...senders,
        ...recipients,
      ]);

      const sections: string[] = [];
      // One list after the other, so the membership answers for the first serve the second.
      for (const [heading, ranked] of [
        ["📤 Top senders", senders],
        ["📥 Top receivers", recipients],
      ] as const) {
        const top = await firstIncluded(
          ranked,
          LEADERBOARD_PLAYER_LIMIT,
          LEADERBOARD_PLAYER_LIMIT,
          keepMembers,
        );
        if (top.length === 0) continue;
        const people = await Promise.all(
          top.map(async (person) => ({
            ...person,
            name: await deps.getDisplayName(ctx, person.telegramId),
          })),
        );
        sections.push(formatTipboardList(heading, people));
      }
      // Every tip has a sender, so the senders cover them all.
      if (sections.length > 0 && senders.some(({ unpriced }) => unpriced > 0)) {
        sections.push(UNPRICED_TIPS_NOTE);
      }
      if (failedChecks() > 0) sections.push(UNCHECKED_PEOPLE_NOTE);

      const text =
        sections.length === 0
          ? [`💸 <b>Tips</b> [${TIPS_DAYS}D]`, "No tips yet - send one with /tip to appear here."]
          : [
              `💸 <b>${escapeHtml(sanitizeTelegramDisplayName(title))}</b> Tips [${TIPS_DAYS}D]`,
              ...sections,
            ];
      await ctx.reply(text.join("\n\n"), { parse_mode: "HTML" });
    } catch (error) {
      await deps.handleCommandError(ctx, error, "tipboard");
    }
  };

  /** Erases the details of the tips that neither command shows anymore. */
  const eraseOldDetails = (): void => deps.gameDb.eraseTipDetails(tipsStart());

  return { list, handleTipboard, eraseOldDetails };
};
