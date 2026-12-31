// The order webhook service: no database, so there are no rows to restore.
export default {
  app: { command: ["node", "server.js"], port: 3000, ready: "/health" },
  async seed(state) {
    if (Object.keys(state?.tables ?? {}).length) throw new Error("this app has no tables");
  },
};
