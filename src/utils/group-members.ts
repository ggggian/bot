import type { Api } from "grammy";
import { mapWithConcurrency } from "./concurrency";
import type { GameDatabase } from "./game-database";

const MEMBERSHIP_CACHE_TTL_MS = 30 * 60 * 1000; // 30 minutes
export const MEMBERSHIP_CHECK_CONCURRENCY = 8;

type Person = { telegramId: string };

/**
 * Tells who of `candidates` is still in a group. It reads the saved answers for all of them
 * once; `keepMembers` asks Telegram only about the people it gets, and never twice about one.
 */
export const createGroupMemberFilter = (
  api: Pick<Api, "getChatMember">,
  gameDb: Pick<GameDatabase, "getCachedMemberships" | "saveMembershipCacheBatch">,
  chatId: number,
  candidates: readonly Person[],
) => {
  // Check cache first for all candidates
  const memberships = new Map(
    gameDb.getCachedMemberships(
      chatId,
      candidates.map(({ telegramId }) => telegramId),
      MEMBERSHIP_CACHE_TTL_MS,
    ),
  );
  const cachedCount = memberships.size;
  let apiChecks = 0;
  let failedChecks = 0;

  const keepMembers = async <T extends Person>(people: T[]): Promise<T[]> => {
    const needingCheck = people.filter(({ telegramId }) => !memberships.has(telegramId));
    apiChecks += needingCheck.length;

    // Check membership via API for uncached people. Bounded concurrency keeps a
    // large leaderboard from bursting into Telegram rate limits (which auto-retry
    // would turn into a reply delayed by up to a minute).
    const checks = await mapWithConcurrency(
      needingCheck,
      MEMBERSHIP_CHECK_CONCURRENCY,
      async ({ telegramId }) => {
        try {
          const member = await api.getChatMember(chatId, Number(telegramId));
          // member, administrator, creator are valid members; left, kicked, restricted (without is_member) are not
          const isMember =
            ["member", "administrator", "creator"].includes(member.status) ||
            (member.status === "restricted" && member.is_member);

          return { telegramId, isMember, cacheable: true };
        } catch (error) {
          // If we can't check membership (e.g., user never interacted with bot), exclude them
          console.warn(`Could not check membership for ${telegramId}:`, error);
          // Only cache definitive answers; rate limits and server errors are transient.
          const errorCode = (error as { error_code?: unknown } | null)?.error_code;
          return { telegramId, isMember: false, cacheable: errorCode === 400 };
        }
      },
    );

    for (const { telegramId, isMember } of checks) {
      memberships.set(telegramId, isMember);
    }
    const cacheable = checks.filter((check) => check.cacheable);
    failedChecks += checks.length - cacheable.length;
    if (cacheable.length > 0) {
      gameDb.saveMembershipCacheBatch(
        chatId,
        cacheable.map(({ telegramId, isMember }) => ({ telegramId, isMember })),
      );
    }

    return people.filter(({ telegramId }) => memberships.get(telegramId));
  };

  return {
    keepMembers,
    cachedCount,
    apiChecks: () => apiChecks,
    /** How many people were left out because Telegram gave no answer about them. */
    failedChecks: () => failedChecks,
  };
};
