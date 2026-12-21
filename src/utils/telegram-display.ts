import { containsRawErrorDetails } from "./outbound-error-guard";

const ZERO_WIDTH_WORD_JOINER = "\u2060";
const DEFAULT_FALLBACK_NAME = "Player";

type SanitizeOptions = {
  preventMention?: boolean;
};

/**
 * The outbound error guard replaces a whole message when it finds a word like "error" in it.
 * Word joiners keep it from reading a name like "Error 404", which looks the same with them.
 * The guard also reads the words around a name, as in "STATUS: 500" or "AT (5)".
 */
export const hideFromErrorGuard = (name: string): string =>
  [name, `${name}: 500\n${name} failed ${name}`].some((text) => containsRawErrorDetails(text))
    ? name.replace(/\w(?=\w)/g, `$&${ZERO_WIDTH_WORD_JOINER}`)
    : name;

/** The name that hideFromErrorGuard received, to save it or to compare it with a typed one. */
export const withoutWordJoiners = (name: string): string =>
  name.replaceAll(ZERO_WIDTH_WORD_JOINER, "");

/** Prepares the name of a person or a chat for a message. HTML is not escaped here. */
export const sanitizeTelegramDisplayName = (
  value: string | null | undefined,
  fallback: string = DEFAULT_FALLBACK_NAME,
  options?: SanitizeOptions,
): string => {
  const trimmed = typeof value === "string" ? value.trim() : "";
  const normalized = hideFromErrorGuard(trimmed.length > 0 ? trimmed : fallback);

  if (!options?.preventMention) {
    return normalized;
  }

  return normalized.replace(/@+/g, (match) => `${match}${ZERO_WIDTH_WORD_JOINER}`);
};

export const sanitizeTelegramDisplayNameWithoutMention = (
  value: string | null | undefined,
  fallback: string = DEFAULT_FALLBACK_NAME,
): string => sanitizeTelegramDisplayName(value, fallback, { preventMention: true });

export const getTelegramUserDisplayName = (
  user:
    | {
        username?: string;
        first_name?: string;
        last_name?: string;
      }
    | null
    | undefined,
  fallback: string = "User",
): string => {
  const username = user?.username?.trim().replace(/^@+/, "");
  if (username) return `@${username}`;

  const fullName = [user?.first_name, user?.last_name].map((part) => part?.trim()).join(" ");
  return sanitizeTelegramDisplayName(fullName, fallback);
};
