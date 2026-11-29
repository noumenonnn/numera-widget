import Decimal from "decimal.js";
import type { Currency } from "./catalog";
import { format, parseInput, type Parsed } from "./engine";

type Operand = { value: Decimal; percent: boolean };
type CalculatorResult = Parsed & { expression?: true };
const operators = /^[+*/%()-]$/;
const tokensPattern =
  /(?:\d[\d.,\s]*\d|\d)(?:[eE][+-]?\d+)?|[+*/%()-]|[^\d+*/%()-]+/gu;

export function parseCalculatorInput(
  raw: string,
  current: Currency,
  confirmed = false,
): CalculatorResult {
  const plain = parseInput(raw, current, confirmed);
  if (
    plain.status === "valid" ||
    plain.status === "ambiguous" ||
    raw.length > 128
  )
    return plain;

  const normalized = raw
    .normalize("NFKC")
    .replace(/−/g, "-")
    .replace(/×/g, "*")
    .replace(/÷/g, "/");
  const tokens = [...normalized.matchAll(tokensPattern)]
    .map((match) => match[0].trim())
    .filter(Boolean);
  if (
    !tokens.some(
      (token, i) => operators.test(token) && (i > 0 || /^[(*%/]$/.test(token)),
    )
  )
    return plain;

  let index = 0;
  let currency: { token: string; complete: boolean } | undefined;
  const readCurrency = () => {
    const token = tokens[index];
    if (!token || /^\d/.test(token) || operators.test(token)) return;
    if (currency) throw new Error("currency");
    index++;
    currency = { token, complete: index < tokens.length || /\s$/.test(raw) };
  };
  const readOperand = (): Operand => {
    const sign = tokens[index];
    if (sign === "+" || sign === "-") {
      index++;
      const operand = readOperand();
      return sign === "-"
        ? { ...operand, value: operand.value.neg() }
        : operand;
    }

    readCurrency();
    const token = tokens[index++];
    if (!token) throw new Error("incomplete");
    let operand: Operand;
    if (token === "(") {
      operand = readSum();
      if (tokens[index++] !== ")") throw new Error("incomplete");
    } else {
      if (!/^\d/.test(token)) throw new Error("number");
      const parsed = parseInput(token, current, true);
      if (parsed.status !== "valid")
        throw new Error("reason" in parsed ? parsed.reason : "number");
      operand = { value: new Decimal(parsed.amount), percent: false };
    }
    readCurrency();
    if (tokens[index] === "%") {
      index++;
      return { value: operand.value.div(100), percent: true };
    }
    return operand;
  };
  const readProduct = (): Operand => {
    let left = readOperand();
    while (tokens[index] === "*" || tokens[index] === "/") {
      const operator = tokens[index++];
      const right = readOperand();
      left = {
        value:
          operator === "*"
            ? left.value.mul(right.value)
            : left.value.div(right.value),
        percent: false,
      };
    }
    return left;
  };
  const readSum = (): Operand => {
    let left = readProduct();
    while (tokens[index] === "+" || tokens[index] === "-") {
      const operator = tokens[index++];
      const right = readProduct();
      const amount = right.percent ? left.value.mul(right.value) : right.value;
      left = {
        value:
          operator === "+" ? left.value.plus(amount) : left.value.minus(amount),
        percent: false,
      };
    }
    return left;
  };

  try {
    const { value } = readSum();
    if (index !== tokens.length) return { status: "invalid", reason: "number" };
    if (format(value, "en") === "range")
      return { status: "invalid", reason: "range" };
    const amount = value.toString();
    // Resolve the optional currency using the same aliases, choices and
    // confirmation rules as a plain amount.
    const parsed = currency
      ? parseInput(
          `${amount} ${currency.token}`,
          current,
          confirmed || currency.complete,
        )
      : { status: "valid" as const, amount };
    return parsed.status === "valid" ? { ...parsed, expression: true } : parsed;
  } catch (error) {
    const reason = error instanceof Error ? error.message : "number";
    return { status: reason === "incomplete" ? "pending" : "invalid", reason };
  }
}
