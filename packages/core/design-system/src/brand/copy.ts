/**
 * Brand copy. The wordmark, six-word slogan, value line, and modes line.
 *
 * Every surface that renders the brand reveal (the terminal WelcomeRoute and
 * the public site hero) must import these constants rather than repeating the
 * strings, so the app and the site can never drift apart. The colour names
 * pair one-to-one with the slogan words (Tailwind 400-shade classes in the
 * terminal, nth-child CSS rules on the site). Order is load-bearing.
 */

export const BRAND_WORDMARK = "FlintTrade";

export const BRAND_SLOGAN_WORDS = [
  "Learn",
  "Invest",
  "Trade",
  "Automate",
  "Analyse",
  "Evolve",
] as const;

export const BRAND_SLOGAN_SENTENCE = BRAND_SLOGAN_WORDS.join(". ") + ".";

export const BRAND_VALUE_LINE = "Open-source self-hosted trading software for manual, automated, algorithmic, and AI-assisted workflows.";

export const BRAND_MODES_LINE = "Example runs on sample data without a broker. Practice fills market orders on stocks and futures at the live price from a connected broker.";

export const BRAND_PRACTICE_FILL_LINE = "Practice fills market orders on stocks and futures only.";

export const BRAND_SLOGAN_COLOURS = [
  "blue",
  "emerald",
  "amber",
  "rose",
  "purple",
  "cyan",
] as const;
