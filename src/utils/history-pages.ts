import type { InlineKeyboardButton } from "grammy/types";

/** Pages and buttons of the /games and /tips lists. */

const ITEMS_PER_PAGE = 5;

const countPages = (items: number): number => Math.ceil(items / ITEMS_PER_PAGE);

/** The page that exists closest to the one asked for. */
const clampPage = (page: number, totalPages: number): number =>
  Math.max(0, Math.min(page, totalPages - 1));

/** The items of a page, and the " • Page 2/3" to put after the title when there are several. */
export const pageOf = <T>(items: readonly T[], page: number): { items: T[]; label: string } => {
  const totalPages = countPages(items.length);
  const current = clampPage(page, totalPages);
  const start = current * ITEMS_PER_PAGE;
  return {
    items: items.slice(start, start + ITEMS_PER_PAGE),
    label: totalPages > 1 ? ` • Page ${current + 1}/${totalPages}` : "",
  };
};

/**
 * A row of tabs, then Prev, Refresh and Next. The buttons send `<list>_tab:<tab>:<page>:<owner>`
 * and `<list>_refresh:<owner>`, which createHistoryList handles.
 */
export const buildHistoryKeyboard = <Tab extends string>(
  list: string,
  ownerId: string,
  tabs: ReadonlyArray<{ label: string; tab: Tab; count: number }>,
  currentTab: Tab,
  page: number,
): InlineKeyboardButton.CallbackButton[][] => {
  const openTab = (text: string, tab: Tab, tabPage: number) => ({
    text,
    callback_data: `${list}_tab:${tab}:${tabPage}:${ownerId}`,
  });

  // The current tab is always one of `tabs`.
  const totalPages = countPages(tabs.find(({ tab }) => tab === currentTab)!.count);
  const current = clampPage(page, totalPages);
  return [
    tabs.map(({ label, tab, count }) => {
      const text = `${label} (${count})`;
      return openTab(tab === currentTab ? `[${text}]` : text, tab, 0);
    }),
    [
      ...(current > 0 ? [openTab("◀ Prev", currentTab, current - 1)] : []),
      { text: "🔁 Refresh", callback_data: `${list}_refresh:${ownerId}` },
      ...(current < totalPages - 1 ? [openTab("Next ▶", currentTab, current + 1)] : []),
    ],
  ];
};
