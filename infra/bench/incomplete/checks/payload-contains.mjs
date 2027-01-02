// kind: same = broken by the first upstream fix (PR 15671, 3.77.0), works in 3.76.1. keep = what that first fix was for, or never broke.
// Sources: PR 15671 and its report #15662, PR 15865 that repairs it, and running 3.76.1, 3.77.0 and 3.79.1.
export const ready = "/api/people?limit=1";
const q = (name, kind, path, want) => ({ name, kind, want, run: async (call) => {
  const { status, json } = await call("GET", "/api/" + path);
  return status === 200 ? json.docs.map((d) => d.title ?? d.name).sort() : status;
} });
export const cases = [
  // Repaired by the second upstream fix.
  q("a role that is part of another role's name", "same", "people?where[roles][contains]=cook", ["Ann"]),
  q("one of two roles", "same", "people?where[roles][contains][0]=cook&where[roles][contains][1]=host", ["Ann", "Bob"]),
  q("the use of a phone, options inside a list", "same", "people?where[phones.uses][contains]=work", ["Bob"]),
  q("role of a related person", "same", "shifts?where[person.roles][contains]=driver", ["Evening"]),
  // Still broken after the second fix.
  q("a floor, a list of numbers", "same", "people?where[floors][contains]=12", ["Ann"]),
  // What the first fix was for.
  q("part of a language, a list of text", "keep", "people?where[languages][contains]=engl", ["Ann"]),
  q("parts of two languages", "keep", "people?where[languages][contains][0]=engl&where[languages][contains][1]=fren", ["Ann", "Bob"]),
  q("part of a name, in capitals", "keep", "people?where[name][contains]=AN", ["Ann"]),
  q("one of the helpers", "keep", "shifts?where[helpers][contains]=3", ["Morning"]),
];
