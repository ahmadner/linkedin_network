export function memoize<R>(compute: (value: string) => R, limit = 50_000): (value: string) => R {
  const results = new Map<string, R>();
  return (value) => {
    const known = results.get(value);
    if (known !== undefined) return known;
    const result = compute(value);
    if (results.size >= limit) results.clear();
    results.set(value, result);
    return result;
  };
}
