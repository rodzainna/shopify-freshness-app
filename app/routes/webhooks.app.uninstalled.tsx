import type { ActionFunctionArgs } from "react-router";
import db, { isUniqueViolation } from "../db.server";
import {
  authenticateWebhookSafely,
  isDuplicateWebhook,
} from "../webhooks.server";

export const action = async ({ request }: ActionFunctionArgs) => {
  const { shop, topic, webhookId } = await authenticateWebhookSafely(request);

  if (await isDuplicateWebhook(webhookId)) {
    console.info(
      `Duplicate ${topic} webhook ${webhookId} for ${shop}, skipping`,
    );
    return new Response();
  }

  console.info(`Received ${topic} webhook for ${shop}`);

  // Discrepancies are kept until shop/redact, so a quick reinstall keeps them.
  // Marked in the same transaction, so a retry after a reinstall can't delete the new session.
  const where = { shop };
  try {
    await db.$transaction([
      db.session.deleteMany({ where }),
      db.productLock.deleteMany({ where }),
      db.fulfillmentPlan.deleteMany({ where }),
      db.fulfillmentJob.deleteMany({ where }),
      // create, not skip duplicates: an overlapping delivery must fail and roll back
      db.processedWebhook.create({ data: { id: webhookId, topic } }),
    ]);
  } catch (error) {
    if (!isUniqueViolation(error)) throw error;
    console.info(
      `Overlapping ${topic} webhook ${webhookId} for ${shop}, rolled back`,
    );
  }

  return new Response();
};
