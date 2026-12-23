// Preserve the source order (including ties) and the identity of each item.
export function selectItems(items, { where = {}, predicate, orderBy, descending = false, count = items.length } = {}) {
  if (!Number.isSafeInteger(count) || count < 0) throw new Error("Invalid selection count");
  const rows = items.filter(
    (item) =>
      Object.entries(where).every(([key, value]) => Object.hasOwn(item, key) && item[key] === value) &&
      (!predicate || predicate(item)),
  );
  if (orderBy) {
    if (rows.some((item) => !Object.hasOwn(item, orderBy)))
      throw new Error("Missing ordering field " + orderBy);
    rows.sort(
      (a, b) => (descending ? -1 : 1) * (a[orderBy] < b[orderBy] ? -1 : a[orderBy] > b[orderBy] ? 1 : 0),
    );
  }
  return rows.slice(0, count);
}
