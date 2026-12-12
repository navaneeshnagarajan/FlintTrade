import table from "@flinttrade/terminal-copy";

export type TerminalCopyKey = keyof typeof table.messages;

/** A terminal sentence from the core table, with its {placeholders} filled. */
export function terminalCopy(key: TerminalCopyKey, values: Record<string, string | number> = {}): string {
  return Object.entries(values).reduce(
    (text, [name, value]) => text.replaceAll(`{${name}}`, String(value)),
    table.messages[key] as string,
  );
}
