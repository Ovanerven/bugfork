// kind: same = broken by the first upstream fix (PR 11082, 0.3.22), worked in 0.3.21. keep = what that first fix was for, or never broke.
// Sources: PR 11082, the report #11440, PR 11452 that repairs it and its tests, and running 0.3.21, 0.3.24 and 0.3.25.
export const ready = "/health";
// The answer about the rows that were sent, so that one broken check does not break the next.
const send = (path, rows) => async (call) => { const { status, json } = await call("POST", path, { rows }); return status === 200 ? [json.changed, json.rows.filter((r) => rows.some((x) => x.code === r.code)).map((r) => [r.code, r.name, r.price, r.stock].join(" "))] : status; };
const c = (name, kind, path, rows, want) => ({ name, kind, want, run: send(path, rows) });
const row = (code, name, price, stock) => ({ code, name, price, ...(stock !== undefined && { stock }) });
export const cases = [
  c("a product that is new", "same", "/products/import", [row("C3", "Cheese", 500)], [["C3"], ["C3 Cheese 500 0"]]),
  c("a list without changes touches nothing", "same", "/products/import", [row("B2", "Bread", 250)], [[], ["B2 Bread 250 2"]]),
  c("the gifts, another table of the head office", "same", "/gifts/import", [row("A1", "Pear", 30), row("B2", "Bread", 250)], [["A1"], ["A1 Pear 30 5", "B2 Bread 250 2"]]),
  // What the first fix was for: a query with a name of its own for the table.
  c("the count of products, with a name for the table", "keep", "/products/count", [row("B2", "Bread", 250, 9)], [["B2"], ["B2 Bread 250 9"]]),
  c("the count of shop items, with a name for the table", "keep", "/items/count", [row("A1", "Apple", 30, 7)], [["A1"], ["A1 Apple 30 7"]]),
  c("the list for the shops, without a schema", "keep", "/items/import", [row("B2", "Brown bread", 250)], [["B2"], ["B2 Brown bread 250 2"]]),
];
