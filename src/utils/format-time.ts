/**
 * Format a duration in seconds to a compact string.
 * Examples: 10s, 45m, 1h 20m, 3d
 */
export function formatDuration(seconds: number): string {
  // Round to the nearest second and clamp negative durations to zero.
  const totalSeconds = Math.max(0, Math.round(seconds));

  if (totalSeconds < 60) {
    return `${totalSeconds}s`;
  }

  const totalMinutes = Math.floor(totalSeconds / 60);

  if (totalMinutes < 60) {
    return `${totalMinutes}m`;
  }

  const totalHours = Math.floor(totalMinutes / 60);
  const remainingMinutes = totalMinutes % 60;

  if (totalHours < 24) {
    if (remainingMinutes > 0) {
      return `${totalHours}h ${remainingMinutes}m`;
    }
    return `${totalHours}h`;
  }

  const totalDays = Math.floor(totalHours / 24);
  return `${totalDays}d`;
}

/**
 * Format a timestamp as a compact date: "19 Dec 00:02"
 */
export function formatCompactDate(timestamp: number): string {
  return new Date(timestamp)
    .toLocaleString("en-GB", {
      day: "2-digit",
      month: "short",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    })
    .replace(",", "");
}
