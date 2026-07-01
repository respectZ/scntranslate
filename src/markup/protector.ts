// Markup protector: regex-only tag stripping with PUA placeholder tokens.
// Scope-locked (Metis): over-protection via regex patterns. NOT a full KirikiriZ parser.

const TOKEN_RE = /\uE000\d+\uE001/g;

function makeToken(index: number): string {
  return `\uE000${index}\uE001`;
}

/**
 * Strip markup tags from text and replace with PUA placeholder tokens.
 *
 * Pattern order: brackets ([...]), then braces ({...}), then angle brackets (<...>).
 * Each match gets a unique sequential token stored in the returned Map.
 */
export function protect(text: string): {
  protected: string;
  tokens: Map<string, string>;
} {
  const tokens = new Map<string, string>();
  let idx = 0;

  const patterns: RegExp[] = [
    /\[[^\]]+\]/g,    // KiriKiri bracket tags: [r], [p], [name], \C[4], [wait time=200]
    /\{[^}]+\}/g,     // brace tags: {color=red}, {/color}, {font}
    /<[A-Za-z\/][^>]*>/g, // HTML-style: <b>, </b>, <i>
  ];

  let result = text;
  for (const pattern of patterns) {
    result = result.replace(pattern, (match) => {
      const token = makeToken(idx++);
      tokens.set(token, match);
      return token;
    });
  }

  return { protected: result, tokens };
}

/**
 * Restore PUA placeholder tokens back to their original markup text.
 */
export function restore(text: string, tokens: Map<string, string>): string {
  return text.replace(TOKEN_RE, (match) => {
    const original = tokens.get(match);
    if (original === undefined) {
      // Unknown token — return as-is (defensive)
      return match;
    }
    return original;
  });
}
