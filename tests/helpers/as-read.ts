import { guardOutboundText } from "../../src/utils/outbound-error-guard";

/**
 * A text of the bot as people read it: after the outbound error guard, which tests that record
 * Telegram calls do not go through, and without word joiners, which nobody sees.
 */
export const asRead = (text: string): string => guardOutboundText(text).replaceAll("\u2060", "");
