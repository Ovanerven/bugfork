// The fourteen harder bugs. The first four ran like the 20, and their numbers are in infra/bench/results-hard.json.
// The other ten ran on boxd with another model: infra/bench/results-boxd-*.json.
export const hard = [
  ['n8n-executions', 'Older workflow runs can no longer be opened.', 'n8n #39215', 'n8n-io/n8n/issues/39215'],
  ['ghost-empty-post', 'A post without text breaks the page.', 'Ghost #22597', 'TryGhost/Ghost/issues/22597'],
  ['ghost-history', 'The history page fails after all passwords were reset.', 'Ghost #28222', 'TryGhost/Ghost/issues/28222'],
  ['etherpad-restore', 'Going back to an older version of a pad fails.', 'Etherpad #8777', 'ether/etherpad/pull/8777'],
  ['etherpad-copy', 'Copying a pad fails after an earlier request damaged its history.', 'Etherpad #8881', 'ether/etherpad/pull/8881'],
  ['etherpad-compact', 'Cleaning up a pad works once, and breaks it for the next time.', 'Etherpad #8139', 'ether/etherpad/issues/8139'],
  ['strapi-members', 'A record with more than 500 related records cannot be saved.', 'Strapi #25198', 'strapi/strapi/issues/25198'],
  ['payload-relation', 'Filtering on a list inside a related record fails.', 'Payload #11635', 'payloadcms/payload/issues/11635'],
  ['medusa-prices', 'A sale price can no longer be changed.', 'Medusa #16266', 'medusajs/medusa/issues/16266'],
  ['payload-contains', 'Filtering on a list of options fails.', 'Payload #15865', 'payloadcms/payload/pull/15865'],
  ['mikro-version', 'A change to one kind of vehicle cannot be saved.', 'MikroORM #8226', 'mikro-orm/mikro-orm/issues/8226'],
  ['cron-last-run', 'Looking up the last run of a job never ends in Greenland.', 'cron-parser #484', 'harrisiirak/cron-parser/issues/484'],
  ['typeorm-upsert', 'An import fails for every table with a schema.', 'TypeORM #11440', 'typeorm/typeorm/issues/11440'],
  ['typeorm-times', 'Saving crashes when a list of times is still empty.', 'TypeORM #11514', 'typeorm/typeorm/issues/11514'],
];
