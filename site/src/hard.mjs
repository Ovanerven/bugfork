// The ten harder bugs, hardest first as guessed before the runs. The numbers come from infra/bench/results-boxd-*.json.
export const hard = [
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
