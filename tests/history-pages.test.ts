import { describe, expect, test } from "bun:test";
import { buildHistoryKeyboard, pageOf } from "../src/utils/history-pages";

const ELEVEN = Array.from({ length: 11 }, (_, index) => index + 1);

describe("pageOf", () => {
  test("gives five items per page, with a label when there are several pages", () => {
    expect(pageOf(ELEVEN, 0)).toEqual({ items: [1, 2, 3, 4, 5], label: " • Page 1/3" });
    expect(pageOf(ELEVEN, 1)).toEqual({ items: [6, 7, 8, 9, 10], label: " • Page 2/3" });
    expect(pageOf(ELEVEN, 2)).toEqual({ items: [11], label: " • Page 3/3" });
  });

  test("a single page has no label", () => {
    expect(pageOf(ELEVEN.slice(0, 5), 0)).toEqual({ items: [1, 2, 3, 4, 5], label: "" });
    expect(pageOf([], 0)).toEqual({ items: [], label: "" });
  });

  test("a page that does not exist gives the closest one", () => {
    expect(pageOf(ELEVEN, 99)).toEqual(pageOf(ELEVEN, 2));
    expect(pageOf(ELEVEN, -1)).toEqual(pageOf(ELEVEN, 0));
  });
});

describe("buildHistoryKeyboard", () => {
  const keyboard = (page: number, count = 11) =>
    buildHistoryKeyboard(
      "synthetic",
      "42",
      [
        { label: "Out", tab: "out", count: 60 },
        { label: "In", tab: "in", count },
      ],
      "in",
      page,
    );
  const prev = (page: number) => ({ text: "◀ Prev", callback_data: `synthetic_tab:in:${page}:42` });
  const refresh = { text: "🔁 Refresh", callback_data: "synthetic_refresh:42" };
  const next = (page: number) => ({ text: "Next ▶", callback_data: `synthetic_tab:in:${page}:42` });

  test("a single page shows the tabs, the current one in brackets, and a refresh button", () => {
    expect(keyboard(0, 5)).toEqual([
      [
        { text: "Out (60)", callback_data: "synthetic_tab:out:0:42" },
        { text: "[In (5)]", callback_data: "synthetic_tab:in:0:42" },
      ],
      [refresh],
    ]);
  });

  test("the first, middle and last pages offer the moves that exist", () => {
    expect(keyboard(0)[1]).toEqual([refresh, next(1)]);
    expect(keyboard(1)[1]).toEqual([prev(0), refresh, next(2)]);
    expect(keyboard(2)[1]).toEqual([prev(1), refresh]);
  });

  test("a page past the end gets the last page's moves", () => {
    expect(keyboard(99)).toEqual(keyboard(2));
  });
});
