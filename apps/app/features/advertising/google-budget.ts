export function formatBudget(micros: string) {
  const value = micros.padStart(7, "0");
  return value.slice(0, -6) + "." + value.slice(-6);
}
const decimal = /^[0-9]{1,13}(?:\.[0-9]{1,6})?$/;
const leadingZeros = /^0+/;
export function parseBudget(amount: string) {
  if (!decimal.test(amount)) {
    return;
  }
  const [whole, fraction = ""] = amount.split(".");
  const micros = (whole + fraction.padEnd(6, "0")).replace(leadingZeros, "");
  return micros && BigInt(micros) <= 9223372036854775807n ? micros : undefined;
}
