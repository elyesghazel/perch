// Finding a setting (#109): every row that mentions all the words, in any
// section. A section or group named by the words shows everything in it.

export interface SearchRow {
  text: string;
  group: string;
}

export function words(query: string): string[] {
  return query.toLowerCase().split(/\s+/).filter(Boolean);
}

export function mentions(text: string, wanted: string[]): boolean {
  const lower = text.toLowerCase();
  return wanted.every((w) => lower.includes(w));
}

/** Which rows of one section a search shows. */
export function shownRows(section: string, rows: SearchRow[], query: string): boolean[] {
  const wanted = words(query);
  const whole = mentions(section, wanted);
  return rows.map((r) => whole || mentions(`${section} ${r.group} ${r.text}`, wanted));
}
