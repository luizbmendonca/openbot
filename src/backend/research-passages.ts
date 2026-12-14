// Locations use JSON Pointer. A shorter citation may be a range within a longer
// verbatim passage. Offsets count Unicode code points, including non-BMP letters.
export function researchPassages(findings: readonly { quote: string }[]) {
  const distinct = [...new Set(findings.map((f) => f.quote).filter(Boolean))].sort(
    (a, b) => b.length - a.length,
  );
  const originals = distinct.filter(
    (quote, i) => !distinct.slice(0, i).some((longer) => longer.includes(quote)),
  );
  const locations = new Map<string, { quoteRef: string; range?: [number, number] }>();
  for (const quote of distinct) {
    const whole = originals.find((value) => value.includes(quote));
    if (!whole) continue;
    const index = findings.findIndex((f) => f.quote === whole);
    const location = { quoteRef: `#/findings/${index}/quote` };
    if (whole === quote) locations.set(quote, location);
    else {
      const start = [...whole.slice(0, whole.indexOf(quote))].length;
      locations.set(quote, { ...location, range: [start, start + [...quote].length] });
    }
  }
  const regexp = distinct.length
    ? new RegExp(distinct.map((s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|"), "gu")
    : undefined;
  const refer = (text: string) =>
    regexp
      ? text.replace(regexp, (quote) => {
          const target = locations.get(quote);
          if (!target) return quote;
          return target.range
            ? target.quoteRef + " [" + target.range.join(",") + ")"
            : target.quoteRef;
        })
      : text;
  return { locations, refer };
}
