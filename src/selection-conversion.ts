import { byCode, catalog, type Kind } from "./catalog";
import Decimal from "decimal.js";
import { convert, format, parseInput, rateStatus, type Rates } from "./engine";
import type { State } from "./state";

export type SelectionQuote = {
  source: string;
  target: string;
  theme: State["theme"];
};

const escapeRegex = (text: string) =>
  text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const currencyTokens = [
  ...new Set(
    catalog
      .flatMap((currency) => [
        currency.code,
        ...currency.aliases,
        ...currency.symbols,
        currency.name.en,
        currency.name.ru,
      ])
      .map((token) => token.normalize("NFKC")),
  ),
].sort((a, b) => b.length - a.length);
const tokenPattern = currencyTokens
  .map(
    (token) =>
      (/^\p{L}/u.test(token) ? "(?<![\\p{L}_])" : "") +
      escapeRegex(token).replace(/\s+/g, "\\s+") +
      (/\p{L}$/u.test(token) ? "(?![\\p{L}_])" : ""),
  )
  .join("|");
const numberPattern = "[+-]?(?:\\d[\\d.,\\s]*\\d|\\d)(?:[eE][+-]?\\d+)?";
const beforeCurrency = new RegExp(`(${numberPattern})\\s*$`, "u");
const afterCurrency = new RegExp(`^\\s*(${numberPattern})`, "u");

/** Find one explicit price inside a selection; unrelated numbers (e.g. discounts)
 * do not count, and multiple prices remain ambiguous rather than guessing. */
export function parseSelection(text: string) {
  if (text.length > 128 || !/\d/.test(text)) return null;
  const normalized = text.normalize("NFKC").replace(/−/g, "-").trim();
  // A whole amount with a country is safe only when it resolves unambiguously.
  // A crypto current currency prevents a multi-fiat country from being guessed.
  const whole = parseInput(normalized, byCode("BTC"), true);
  if (whole.status === "valid" && whole.currency)
    return { amount: whole.amount, code: whole.currency.code };
  const candidates = new Map<string, { amount: string; code: string }>();
  for (const match of normalized.matchAll(new RegExp(tokenPattern, "giu"))) {
    const token = match[0];
    const start = match.index!;
    const end = start + token.length;
    const prefix = normalized.slice(0, start).match(beforeCurrency);
    const suffix = normalized.slice(end).match(afterCurrency);
    const add = (
      amount: string,
      numberStart: number,
      numberEnd: number,
      side: "before" | "after",
    ) => {
      // Check only the edge away from this currency token. Sentence punctuation
      // is allowed, but partial numbers, word fragments and percentages are not.
      if (
        side === "before" &&
        /[\p{L}\d_.,]/u.test(normalized[numberStart - 1] ?? "")
      )
        return;
      if (
        side === "after" &&
        /^(?:[\p{L}\d_%]|[.,]\d)/u.test(normalized.slice(numberEnd))
      )
        return;
      const parsed = parseInput(
        `${amount} ${token}`,
        byCode(token === "¥" ? "JPY" : "USD"),
        true,
      );
      if (parsed.status === "valid" && parsed.currency)
        candidates.set(`${numberStart}:${numberEnd}:${parsed.currency.code}`, {
          amount: parsed.amount,
          code: parsed.currency.code,
        });
    };
    if (prefix)
      add(prefix[1], prefix.index!, prefix.index! + prefix[1].length, "before");
    if (suffix) {
      const numberStart = end + suffix[0].length - suffix[1].length;
      add(suffix[1], numberStart, numberStart + suffix[1].length, "after");
    }
  }
  return candidates.size === 1 ? [...candidates.values()][0] : null;
}

type SelectionTerm = { amount: string; code: string; subtract: boolean };

function parseExplicitPrice(text: string) {
  const parsed = parseInput(text, byCode("BTC"), true);
  if (parsed.status === "valid" && parsed.currency)
    return { amount: parsed.amount, code: parsed.currency.code };
  if (parsed.status === "ambiguous") {
    const token = text
      .trim()
      .replace(new RegExp(numberPattern, "u"), "")
      .trim();
    const code = token === "$" ? "USD" : token === "¥" ? "JPY" : undefined;
    if (code && parsed.choices.some((choice) => choice.code === code))
      return { amount: parsed.amount, code };
  }
  return null;
}

function selectionTerms(text: string): SelectionTerm[] {
  if (text.length > 128 || !/\d/.test(text)) return [];
  const normalized = text.normalize("NFKC").replace(/−/g, "-").trim();
  // The initial sign belongs to the first price, as do signs in exponents.
  const start = /^[+-]/.test(normalized) ? 1 : 0;
  const parts = normalized.slice(start).split(/(?<!\d[eE])([+-])/u);
  if (parts.length > 1) {
    const first = parseExplicitPrice(normalized.slice(0, start) + parts[0]);
    if (first) {
      const terms = [{ ...first, subtract: false }];
      for (let i = 1; i < parts.length; i += 2) {
        const next = parseExplicitPrice(parts[i + 1]);
        if (!next) return [];
        terms.push({ ...next, subtract: parts[i] === "-" });
      }
      return terms;
    }
  }
  const price = parseSelection(text);
  return price ? [{ ...price, subtract: false }] : [];
}

export function createSelectionConverter(deps: {
  state: () => Promise<State>;
  load: () => Promise<Rates>;
  refresh: (kind: Kind) => Promise<Rates>;
}) {
  return async (text: string): Promise<SelectionQuote | null> => {
    const terms = selectionTerms(text).map((term) => ({
      ...term,
      from: byCode(term.code),
    }));
    if (!terms.length) return null;
    const state = await deps.state();
    const to = byCode(state.converter.rows[0].code);
    let rates = await deps.load();
    const missing = terms.filter(
      ({ from }) => rateStatus(from, to, rates) !== "ready",
    );
    if (missing.length)
      rates = await deps.refresh(
        to.kind === "crypto" ||
          missing.some(({ from }) => from.kind === "crypto")
          ? "crypto"
          : "fiat",
      );
    let result = new Decimal(0);
    for (const { amount, from, subtract } of terms) {
      const converted = convert(amount, from, to, rates);
      if (!converted) return null;
      result = subtract ? result.minus(converted) : result.plus(converted);
    }
    // Match the compact Figma format: dot decimals and up to two fractional digits
    // for ordinary prices, retaining meaningful digits for tiny crypto amounts.
    const compact = format(result, "en");
    if (compact === "range") return null;
    const display =
      to.kind === "fiat" && (result.abs().gte("0.01") || result.isZero())
        ? result.toDecimalPlaces(2).toFixed()
        : compact.replaceAll(" ", "");
    return {
      source: terms
        .map(
          ({ amount, code, subtract }, i) =>
            `${i ? (subtract ? " - " : " + ") : ""}${amount} ${code}`,
        )
        .join(""),
      target: `${display} ${to.code}`,
      theme: state.theme,
    };
  };
}

export function isSelectionRequest(
  value: unknown,
): value is { type: "selection-convert"; text: string } {
  if (!value || typeof value !== "object") return false;
  const m = value as Record<string, unknown>;
  return (
    m.type === "selection-convert" &&
    typeof m.text === "string" &&
    m.text.length <= 128
  );
}
