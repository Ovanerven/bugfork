// The same user and album, with the photo not in the trash.
export default (bundle) => {
  for (const asset of bundle.state.tables.assets) Object.assign(asset, { deletedAt: null, status: "active" });
  return bundle;
};
