import { clsx, type ClassValue } from "clsx";
import { twMerge } from "tailwind-merge";

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

export function isTodayKenyanTime(dateInput: Date | string | number): boolean {
  try {
    const d = new Date(dateInput);
    if (isNaN(d.getTime())) return false;

    const options: Intl.DateTimeFormatOptions = {
      timeZone: 'Africa/Nairobi',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit'
    };
    const formatter = new Intl.DateTimeFormat('en-CA', options);

    const todayStr = formatter.format(new Date());
    const targetStr = formatter.format(d);

    return todayStr === targetStr;
  } catch {
    const now = new Date();
    const d = new Date(dateInput);
    return now.toDateString() === d.toDateString();
  }
}

export function getNairobiTimestampString(dateInput: Date | string | number = new Date()): string {
  try {
    const d = new Date(dateInput);
    const parts = new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Africa/Nairobi',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false
    }).formatToParts(d);
    const p = (type: string) => parts.find(x => x.type === type)?.value || '00';
    return `${p('year')}-${p('month')}-${p('day')} ${p('hour')}:${p('minute')}:${p('second')}`;
  } catch {
    const now = new Date(dateInput);
    const pad = (n: number) => String(n).padStart(2, '0');
    return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())} ${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}`;
  }
}
