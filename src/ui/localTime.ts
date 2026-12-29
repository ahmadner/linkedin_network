const two = (n: number): string => String(n).padStart(2, "0");

function parts(iso: string): { day: string; time: string } {
  const d = new Date(iso);
  if (iso.length <= 10 || Number.isNaN(d.getTime())) return { day: iso.slice(0, 10), time: iso.slice(11, 16) };
  return { day: `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`, time: `${two(d.getHours())}:${two(d.getMinutes())}` };
}

export function localDay(iso: string): string {
  return parts(iso).day;
}

export function localTime(iso: string): string {
  return parts(iso).time;
}

export function localStamp(iso: string): string {
  const { day, time } = parts(iso);
  return time ? `${day} ${time}` : day;
}
