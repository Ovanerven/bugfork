# Bugs with an incomplete first fix: with and without Bugfork

These rules were written and committed before the first run. They add to [BENCHMARK.md](BENCHMARK.md). Model, limits, isolation, judge and reasons for a void run are the same. There are two sides, **without** and **with** Bugfork, and one run per side.

**We chose these bugs because the first fix of the project itself was not complete.** After it, something else with the same cause was still broken, or the fix broke something new. So this group says nothing about ordinary bugs, and its numbers are not in the tables of the other groups. Afterwards we made one list of all 34 bugs for the README and the website. The groups did not do equally well, so [RESULTS-34.md](RESULTS-34.md) shows each of them. Every bug we run is listed, also the ones that Bugfork loses. All projects are open source.

## What we measure

A bug report names one request. The same cause often breaks more than that. So we judge every patch twice:

1. **Fixed the report:** the reported request works. This is the same check as in the other groups.
2. **Complete fix:** the reported request works, and so do all extra checks.

We also count the extra checks that work, and the time until the first complete fix.

**The extra checks** are requests that fail from the same cause, and some that worked all along and have to keep working.

- They were made and committed before the first run: [infra/bench/incomplete/checks](../infra/bench/incomplete/checks). Each file names its sources.
- They come from the report, from the later fix of the project with its tests, and from running the published versions. They do not come from what Bugfork says.
- The same checks run for both sides, in the same copy of the app, without Bugfork.
- Neither side can read them, and **neither side is told that more may be broken**. Both get the same request.
- Bugfork tells Claude about other values of the same request that fail too. That is what the product does, so it counts. Most extra checks are about other fields, tables or requests, where Bugfork does not search by itself.
- Time to a complete fix is measured on the files in Claude's folder, once every time they change.

Before the runs we show that the checks can tell the difference: the app without a fix, with the first fix of the project, and with the complete fix.

## Bugs

| Bug | License | First fix | What was still wrong | Extra checks that work: no fix, first fix, complete fix |
| --- | --- | --- | --- | --- |
| payload-relation: [Payload 11635](https://github.com/payloadcms/payload/issues/11635), on 3.43.0 | MIT | [12916](https://github.com/payloadcms/payload/pull/12916) | Filtering on a list of options of a related document works again. A list of texts or numbers still fails. **That was already broken, the first fix only missed it.** | 4, 8 and 11 of 11 |
| payload-contains: [Payload 15865](https://github.com/payloadcms/payload/pull/15865), on 3.77.0 | MIT | [15671](https://github.com/payloadcms/payload/pull/15671), then 15865 | **The first fix caused this one.** It made "contains" work on part of a text in a list, and broke it for lists of options and numbers. The second fix repaired options, and numbers still fail in 3.79.1. | 4, 8 and 9 of 9 |
| mikro-version: [MikroORM 8226](https://github.com/mikro-orm/mikro-orm/issues/8226), on 7.1.14 | MIT | [8227](https://github.com/mikro-orm/mikro-orm/pull/8227) | A change to the load of a van fails, because every table of a kind inherits the version column of the shared table. The report warns that a fix which only stops the error loses the protection against two people who overwrite each other. The first fix got that right, and missed the other way to protect a row ([8228](https://github.com/mikro-orm/mikro-orm/pull/8228)). **Already broken.** | 3, 12 and 13 of 13 |
| typeorm-upsert: [TypeORM 11440](https://github.com/typeorm/typeorm/issues/11440), on 0.3.24 | MIT | [11082](https://github.com/typeorm/typeorm/pull/11082), then [11452](https://github.com/typeorm/typeorm/pull/11452) | **The first fix caused this one.** It repaired an import with a name of its own for the table, and broke every table with a schema. Going back to the old line looks right and breaks the first case again. | 3, 4 (the old line) and 6 of 6 |
| typeorm-times: [TypeORM 11514](https://github.com/typeorm/typeorm/issues/11514), on 0.3.24 | MIT | [11269](https://github.com/typeorm/typeorm/pull/11269), then [11532](https://github.com/typeorm/typeorm/pull/11532) | **The first fix caused this one.** It made changes in lists of dates and times visible, and crashes when the database has no list yet. The log names the line, so this one is easy. The question is only whether the fix covers all kinds of lists. | 6 and 9 of 9 |
| cron-last-run: [cron-parser 484](https://github.com/harrisiirak/cron-parser/issues/484), on 5.10.7 | MIT | [485](https://github.com/harrisiirak/cron-parser/pull/485) | In Greenland the clock went forward at 23:00, and stepping back over that day never ends. The fix repaired the step back. The step forward over the same day skips a run **without any error**, until [482](https://github.com/harrisiirak/cron-parser/pull/482) a release later. **Already broken**, and reported apart. | 4, 9 and 11 of 11 |
| medusa-prices: [Medusa 16266](https://github.com/medusajs/medusa/issues/16266), on 2.17.2 | MIT, outside its `ee` folders | [15942](https://github.com/medusajs/medusa/pull/15942), then [16267](https://github.com/medusajs/medusa/pull/16267) | A sale price can no longer be changed when the request holds empty rules. The first fix changed only Medusa's own price screen, so every other program that sends the same request still failed a release later. **Already broken.** As "first fix" we test the idea that its description gives for the API: leave empty rules out. That repairs the error, and then empty rules no longer remove the old ones. | 4, 6 and 8 of 8 |
| strapi-members: [Strapi 25198](https://github.com/strapi/strapi/issues/25198), on 5.31.1 | MIT, outside its `ee` folders | for [24471](https://github.com/strapi/strapi/issues/24471), then [25390](https://github.com/strapi/strapi/pull/25390) | An entry with more than 500 related entries cannot be saved on SQLite. The project had the same error before in its migration, and repaired only that. Version 5.31.1 has that repair, and every other place that writes relations still fails. **Already broken.** As "first fix" we test our own patch that repairs only the insert of the report, because the first fix of the project is already in the version. | 3, 6 and 10 of 10 |

For payload-contains, the report is about the second problem, so its "first fix" in the last column is 15865.

Our apps around these libraries are small: a planning of shifts on Payload with PostgreSQL, a list of rental vehicles on MikroORM with SQLite, two services on TypeORM with PGlite, which is PostgreSQL inside Node, a planning of jobs on cron-parser, a shop on Medusa with PostgreSQL, and the members of a club on Strapi with SQLite. The bug is in the real published version of the library, and Claude gets that code in its folder.

**The error text of strapi-members is 43,000 characters long**, because it holds the whole insert. In the log that both sides get we cut the middle out of such lines, as a log viewer does, and say so there. The start and the end, with the reason, stay.

**The Payload requests go through a small endpoint of the app**, `by-role?role=driver`. Bugfork dropped query names with brackets, such as Payload's own `where[roles][contains]=driver`, when we made these apps. Since 944da77 it keeps them when the policy names them. See [HARD-BUGS.md](HARD-BUGS.md).

**One case we took out before the runs:** Payload also fails on translated lists. That has another cause, and it still fails in the newest version, so it would not be fair to ask for it.

## Results

All eight ran on boxd. The results are in [CLOUD-RUNS.md](CLOUD-RUNS.md).
