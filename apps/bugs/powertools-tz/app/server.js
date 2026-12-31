// Takes an order and logs it.
import { Logger } from "@aws-lambda-powertools/logger";
import { serve } from "/opt/capsule/service.mjs";

const logger = new Logger({ serviceName: "orders" });

serve({ name: "orders", keep: ["body.sku", "body.quantity"], settings: ["TZ"] }, {
  "POST /orders": async ({ body }) => {
    logger.info("new order", { sku: body.sku, quantity: body.quantity });
    return { accepted: true };
  },
});
