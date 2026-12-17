const STOPWORDS = new Set([
  "a", "an", "and", "are", "as", "at", "be", "but", "by", "can", "could", "did", "do", "does",
  "for", "from", "had", "has", "have", "he", "her", "his", "i", "if", "in", "into", "is", "it",
  "its", "may", "me", "might", "must", "my", "no", "not", "of", "on", "or", "our", "she",
  "should", "that", "the", "their", "then", "there", "these", "they", "this", "to", "was",
  "we", "were", "will", "with", "would", "you", "your",
]);

const CJK = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;

/**
 * Lowercase word tokens. CJK runs become character bigrams so a partial query
 * such as 检索 matches 记忆检索, and Latin words get a conservative stem.
 */
export function tokenize(text: string): string[] {
  const words = text.normalize("NFKC").toLowerCase().match(/[\p{L}\p{N}_-]+/gu) ?? [];
  const tokens: string[] = [];
  for (const word of words) {
    if (CJK.test(word)) {
      const chars = [...word];
      if (chars.length === 1) tokens.push(chars[0]!);
      for (let i = 0; i + 1 < chars.length; i += 1) tokens.push(`${chars[i]}${chars[i + 1]}`);
      if (chars.length > 2) tokens.push(word);
      continue;
    }
    if (/^\p{N}+$/u.test(word)) {
      tokens.push(word);
      continue;
    }
    if (STOPWORDS.has(word)) continue;
    if (word.length < 2) continue;
    tokens.push(stem(word));
  }
  return tokens;
}

/** Small, conservative suffix stemmer: plurals and common verb endings. */
export function stem(word: string): string {
  if (word.length <= 3 || /^\p{N}+$/u.test(word)) return word;
  if (word.endsWith("ies") && word.length > 4) return `${word.slice(0, -3)}y`;
  if (word.endsWith("sses")) return word.slice(0, -2);
  if (word.endsWith("s") && !/(ss|us|is)$/.test(word)) return word.slice(0, -1);
  for (const suffix of ["ing", "ed"]) {
    if (word.endsWith(suffix) && word.length - suffix.length >= 3) {
      return undouble(word.slice(0, -suffix.length));
    }
  }
  if (word.endsWith("ly") && word.length > 5) return word.slice(0, -2);
  return word;
}

function undouble(stemmed: string): string {
  const last = stemmed.at(-1);
  const before = stemmed.at(-2);
  if (last && last === before && !"aeiouls".includes(last)) return stemmed.slice(0, -1);
  return stemmed;
}
