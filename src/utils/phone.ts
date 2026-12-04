export function normalizePhone(raw: string): string | null {
  const compact = raw.trim().replace(/[\s().\[\]-]/g, "");
  if (!/^\+?\d+$/.test(compact)) {
    return null;
  }

  let digits: string;
  if (compact.startsWith("+")) {
    digits = compact.slice(1);
  } else if (compact.startsWith("00")) {
    digits = compact.slice(2);
  } else if (compact.startsWith("92")) {
    digits = compact;
  } else if (compact.startsWith("0")) {
    digits = `92${compact.slice(1)}`;
  } else {
    digits = `92${compact}`;
  }

  if (digits.length < 8 || digits.length > 15) {
    return null;
  }
  return `+${digits}`;
}
