// kind: same = the same cause, broken before any fix. keep = works before, and has to keep working.
// Sources: the report #11635, its fix in PR 12916 (3.44.0), the code of 3.43.0, 3.44.0 and 3.97.0, and running those versions.
export const ready = "/api/people?limit=1";
const q = (name, kind, path, want) => ({ name, kind, want, run: async (call) => {
  const { status, json } = await call("GET", "/api/" + path);
  return status === 200 ? json.docs.map((d) => d.title ?? d.name).sort() : status;
} });
export const cases = [
  // Repaired by the first upstream fix.
  q("role of the person, one of two", "same", "shifts?where[person.roles][in]=driver,cook", ["Evening", "Morning"]),
  q("role of the person's manager", "same", "shifts?where[person.manager.roles][equals]=cook", ["Evening"]),
  q("role of one of the helpers", "same", "shifts?where[helpers.roles][equals]=sous-cook", ["Morning"]),
  q("role of who covers a break", "same", "shifts?where[breaks.cover.roles][equals]=cook", ["Evening"]),
  // Still broken after it.
  q("language of the person, a list of text", "same", "shifts?where[person.languages][equals]=dutch", ["Morning"]),
  q("floor of the person, a list of numbers", "same", "shifts?where[person.floors][equals]=12", ["Morning"]),
  q("language of one of the helpers", "same", "shifts?where[helpers.languages][equals]=flemish", ["Morning"]),
  // Worked all along.
  q("job title of the person", "keep", "shifts?where[person.jobTitle][equals]=Chef", ["Morning"]),
  q("phone of the person", "keep", "shifts?where[person.phones.line][equals]=two", ["Evening"]),
  q("role of people themselves", "keep", "people?where[roles][equals]=driver", ["Bob"]),
  q("language of people themselves", "keep", "people?where[languages][equals]=dutch", ["Ann"]),
];
