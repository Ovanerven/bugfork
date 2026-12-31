// The same request without the proxy's header.
export default (bundle) => {
  delete bundle.trigger.headers["x-forwarded-port"];
  return bundle;
};
