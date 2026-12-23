/** "3:30 PM" from "15:30" or from minutes since midnight. */
export function clockAt(t: string | number): string {
  const [h, m] = typeof t === "number" ? [Math.floor(t / 60), Math.floor(t % 60)] : t.split(":").map(Number);
  return `${h % 12 || 12}:${String(m || 0).padStart(2, "0")} ${h < 12 ? "AM" : "PM"}`;
}
