/** One day ahead of the current time, so a session in tests never reads as expired. */
export const SESSION_EXPIRES_AT = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
