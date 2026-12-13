export function formatBudget(micros: string) {
  const value = micros.padStart(7, "0");
  return value.slice(0, -6) + "." + value.slice(-6);
}
