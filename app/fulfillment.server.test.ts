import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import db from "./db.server";
import { processFulfillment } from "./fulfillment.server";
import { ProductLockBusyError } from "./product-lock.server";
import { fakeShopify } from "../test/fake-shopify";

const shop = "fulfillment-process-test.myshopify.com";
const productId = "gid://shopify/Product/1";
const otherProductId = "gid://shopify/Product/2";
const today = "2026-10-20";

const SOON = "gid://shopify/Metaobject/soon";
const LATER = "gid://shopify/Metaobject/later";
const EXPIRED = "gid://shopify/Metaobject/expired";

async function clearTestData() {
  const where = { shop };
  await db.fulfillmentPlan.deleteMany({ where });
  await db.fulfillmentDiscrepancy.deleteMany({ where });
  await db.productLock.deleteMany({ where });
}

function setup(options?: Parameters<typeof fakeShopify>[0]) {
  const shopify = fakeShopify(options);
  shopify.addProduct(productId, {
    [SOON]: { quantity: 3, expirationDate: "2026-10-22" },
    [LATER]: { quantity: 10, expirationDate: "2026-11-05" },
  });
  const fulfill = (fulfillmentId: string, quantity: number, id = productId) =>
    processFulfillment({ admin: shopify.admin, shop, fulfillmentId, today }, [
      { productId: id, quantity },
    ]);
  return { shopify, fulfill };
}

// Sorted here because Postgres orders enums by declaration, not A–Z.
const discrepancies = async () =>
  (
    await db.fulfillmentDiscrepancy.findMany({
      where: { shop },
      select: { fulfillmentId: true, reason: true, shortfall: true },
    })
  ).sort((a, b) => a.reason.localeCompare(b.reason));

beforeEach(async () => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "info").mockImplementation(() => {});
  await clearTestData();
});
afterEach(clearTestData);
afterEach(() => vi.restoreAllMocks());

describe("processFulfillment", () => {
  it("takes from the soonest batches and updates the product", async () => {
    const { shopify, fulfill } = setup();

    await fulfill("gid://shopify/Fulfillment/1", 5);

    expect(shopify.batch(SOON)).toBeUndefined();
    expect(shopify.batch(LATER)?.quantity).toBe(8);
    expect(shopify.product(productId)).toStrictEqual({
      batchIds: [LATER],
      earliestExpirationDate: "2026-11-05",
    });
    expect(
      await db.fulfillmentPlan.findFirst({ where: { shop } }),
    ).toMatchObject({ appliedAt: expect.any(Date) });
  });

  it("keeps a batch the panel adds while the fulfillment runs", async () => {
    const { shopify, fulfill } = setup();
    const PANEL = "gid://shopify/Metaobject/panel";
    // The panel takes no lock, so its save can land mid-fulfillment
    shopify.beforeNext("SaveProductFreshness", () =>
      shopify.addBatch(productId, PANEL, {
        quantity: 4,
        expirationDate: "2026-10-30",
      }),
    );

    await fulfill("gid://shopify/Fulfillment/1", 5);

    expect(shopify.batch(SOON)).toBeUndefined();
    expect(shopify.batch(LATER)?.quantity).toBe(8);
    expect(shopify.product(productId)).toStrictEqual({
      batchIds: [LATER, PANEL],
      earliestExpirationDate: "2026-10-30",
    });
  });

  it("finishes on retry with the panel's batch kept after a delete fails", async () => {
    const { shopify, fulfill } = setup();
    const PANEL = "gid://shopify/Metaobject/panel";
    shopify.beforeNext("SaveProductFreshness", () =>
      shopify.addBatch(productId, PANEL, {
        quantity: 4,
        expirationDate: "2026-10-30",
      }),
    );
    shopify.failNext("DeleteBatch");
    await expect(fulfill("gid://shopify/Fulfillment/1", 5)).rejects.toThrow(
      "Simulated network failure in DeleteBatch",
    );

    await fulfill("gid://shopify/Fulfillment/1", 5);

    expect(shopify.batch(SOON)).toBeUndefined();
    expect(shopify.batch(LATER)?.quantity).toBe(8);
    expect(shopify.product(productId)?.batchIds).toStrictEqual([LATER, PANEL]);
    expect(await discrepancies()).toStrictEqual([]);
  });

  it("never deletes a batch that was restocked mid-fulfillment", async () => {
    const { shopify, fulfill } = setup();
    // The plan empties "soon"; the merchant restocks it after planning
    shopify.beforeNext("SetBatchFields", () => shopify.setQuantity(SOON, 20));
    await expect(fulfill("gid://shopify/Fulfillment/1", 5)).rejects.toThrow(
      "batches changed mid-fulfillment",
    );

    // The job's retry sees the edit and drops the plan
    await fulfill("gid://shopify/Fulfillment/1", 5);

    expect(shopify.batch(SOON)?.quantity).toBe(20);
    // Half-applied, as for any plan edited in between: the discrepancy flags it
    expect(shopify.batch(LATER)?.quantity).toBe(8);
    expect(shopify.product(productId)?.batchIds).toStrictEqual([SOON, LATER]);
    expect(await discrepancies()).toStrictEqual([
      {
        fulfillmentId: "gid://shopify/Fulfillment/1",
        reason: "changed_during_retry",
        shortfall: null,
      },
    ]);
  });

  it("reapplies a decrement a panel save undid mid-fulfillment", async () => {
    const { shopify, fulfill } = setup();
    // A panel opened earlier changes LATER's date, resending its old quantity,
    // after the fulfillment's quantity write and before its reread
    shopify.beforeNext("SetBatchFields", () =>
      shopify.beforeNext("GetProductBatches", () => {
        shopify.setQuantity(LATER, 10);
        shopify.batch(LATER)!.expirationDate = "2026-11-10";
      }),
    );
    await expect(fulfill("gid://shopify/Fulfillment/1", 5)).rejects.toThrow(
      "batches changed mid-fulfillment",
    );

    await fulfill("gid://shopify/Fulfillment/1", 5);

    expect(shopify.batch(LATER)).toStrictEqual({
      quantity: 8,
      expirationDate: "2026-11-10",
    });
    expect(shopify.batch(SOON)).toBeUndefined();
    expect(shopify.product(productId)).toStrictEqual({
      batchIds: [LATER],
      earliestExpirationDate: "2026-11-10",
    });
    expect(await discrepancies()).toStrictEqual([]);
  });

  it("does nothing more when the same fulfillment arrives again", async () => {
    const { shopify, fulfill } = setup();
    await fulfill("gid://shopify/Fulfillment/1", 5);
    const callsBefore = shopify.calls.length;

    await fulfill("gid://shopify/Fulfillment/1", 5);

    expect(shopify.batch(LATER)?.quantity).toBe(8);
    expect(shopify.calls.length).toBe(callsBefore);
  });

  it("finishes a half-applied fulfillment on retry without decrementing twice", async () => {
    const { shopify, fulfill } = setup();
    shopify.failNext("DeleteBatch");

    await expect(fulfill("gid://shopify/Fulfillment/1", 5)).rejects.toThrow(
      "Simulated network failure in DeleteBatch",
    );
    // Quantities and the list were already written before the failure
    expect(shopify.batch(LATER)?.quantity).toBe(8);

    await fulfill("gid://shopify/Fulfillment/1", 5);

    expect(shopify.batch(LATER)?.quantity).toBe(8);
    expect(shopify.batch(SOON)).toBeUndefined();
  });

  it("finishes a retry after the last batch was emptied", async () => {
    const { shopify, fulfill } = setup();
    shopify.failNext("DeleteBatch");

    // Takes all 13 units, so the list metafield is deleted before the failure
    await expect(fulfill("gid://shopify/Fulfillment/1", 13)).rejects.toThrow();
    expect(shopify.product(productId)?.batchIds).toBeNull();

    await fulfill("gid://shopify/Fulfillment/1", 13);

    expect(shopify.batch(SOON)).toBeUndefined();
    expect(shopify.batch(LATER)).toBeUndefined();
    expect(
      await db.fulfillmentPlan.findFirst({ where: { shop } }),
    ).toMatchObject({ appliedAt: expect.any(Date) });
  });

  it("recomputes the earliest date from the batches as they are on retry", async () => {
    const { shopify, fulfill } = setup();
    const FIRST = "gid://shopify/Metaobject/first";
    const NEXT = "gid://shopify/Metaobject/next";
    const LAST = "gid://shopify/Metaobject/last";
    shopify.addProduct(otherProductId, {
      [FIRST]: { quantity: 3, expirationDate: "2026-10-22" },
      [NEXT]: { quantity: 2, expirationDate: "2026-11-01" },
      [LAST]: { quantity: 10, expirationDate: "2026-11-05" },
    });
    // Empties "first", so the saved plan's date is "next"'s
    shopify.failNext("SaveProductFreshness");
    await expect(
      fulfill("gid://shopify/Fulfillment/1", 3, otherProductId),
    ).rejects.toThrow();
    // The merchant sells out "next", which the plan doesn't touch
    shopify.setQuantity(NEXT, 0);

    await fulfill("gid://shopify/Fulfillment/1", 3, otherProductId);

    expect(shopify.product(otherProductId)?.earliestExpirationDate).toBe(
      "2026-11-05",
    );
  });

  it("drops a plan whose batches were edited before the retry", async () => {
    const { shopify, fulfill } = setup();
    shopify.failNext("SaveProductFreshness");
    await expect(fulfill("gid://shopify/Fulfillment/1", 5)).rejects.toThrow();
    // The merchant edits a batch the plan touches
    shopify.setQuantity(LATER, 20);

    await fulfill("gid://shopify/Fulfillment/1", 5);
    await fulfill("gid://shopify/Fulfillment/1", 5);

    expect(shopify.batch(LATER)?.quantity).toBe(20);
    expect(await db.fulfillmentPlan.count({ where: { shop } })).toBe(0);
    expect(await discrepancies()).toStrictEqual([
      {
        fulfillmentId: "gid://shopify/Fulfillment/1",
        reason: "changed_during_retry",
        shortfall: null,
      },
    ]);
  });

  it("finishes an earlier fulfillment's plan before planning a new one", async () => {
    const { shopify, fulfill } = setup();
    shopify.failNext("SaveProductFreshness");
    await expect(fulfill("gid://shopify/Fulfillment/1", 5)).rejects.toThrow();

    await fulfill("gid://shopify/Fulfillment/2", 1);

    // 13 - 5 - 1, with the first fulfillment applied before the second
    expect(shopify.batch(SOON)).toBeUndefined();
    expect(shopify.batch(LATER)?.quantity).toBe(7);
  });

  it("records a shortfall alongside the plan", async () => {
    const { shopify, fulfill } = setup();

    await fulfill("gid://shopify/Fulfillment/1", 15);

    expect(shopify.product(productId)?.batchIds).toBeNull();
    expect(await discrepancies()).toStrictEqual([
      {
        fulfillmentId: "gid://shopify/Fulfillment/1",
        reason: "oversell",
        shortfall: 2,
      },
    ]);
  });

  it("records a shortfall again without failing when its row already exists", async () => {
    const { fulfill } = setup();
    // Left by an earlier attempt whose plan an uninstall deleted
    await db.fulfillmentDiscrepancy.create({
      data: {
        shop,
        fulfillmentId: "gid://shopify/Fulfillment/1",
        productId,
        reason: "oversell",
        shortfall: 2,
        expiredUnits: 0,
      },
    });

    await fulfill("gid://shopify/Fulfillment/1", 15);

    expect(await discrepancies()).toHaveLength(1);
  });

  it("keeps both a shortfall and a later retry conflict", async () => {
    const { shopify, fulfill } = setup();
    const FRESH = "gid://shopify/Metaobject/fresh";
    shopify.addProduct(otherProductId, {
      [EXPIRED]: { quantity: 4, expirationDate: "2026-10-19" },
      [FRESH]: { quantity: 3, expirationDate: "2026-10-22" },
    });
    // Takes all 3 fresh units, 2 short; the emptied batch's delete fails
    shopify.failNext("DeleteBatch");
    await expect(
      fulfill("gid://shopify/Fulfillment/1", 5, otherProductId),
    ).rejects.toThrow();
    // The merchant re-links the emptied batch with new stock
    shopify.product(otherProductId)!.batchIds = [EXPIRED, FRESH];
    shopify.setQuantity(FRESH, 9);

    await fulfill("gid://shopify/Fulfillment/1", 5, otherProductId);

    expect(shopify.batch(FRESH)?.quantity).toBe(9);
    expect((await discrepancies()).map(({ reason }) => reason)).toStrictEqual([
      "changed_during_retry",
      "expired_stock_only",
    ]);
  });

  it("records a fulfillment Shopify rejects and carries on with the next product", async () => {
    const { shopify, fulfill } = setup();
    const OTHER = "gid://shopify/Metaobject/other";
    shopify.addProduct(otherProductId, {
      [OTHER]: { quantity: 4, expirationDate: "2026-11-01" },
    });
    shopify.rejectNext("SetBatchFields");

    await processFulfillment(
      {
        admin: shopify.admin,
        shop,
        fulfillmentId: "gid://shopify/Fulfillment/1",
        today,
      },
      [
        { productId, quantity: 5 },
        { productId: otherProductId, quantity: 1 },
      ],
    );

    expect(shopify.batch(OTHER)?.quantity).toBe(3);
    expect(await db.fulfillmentPlan.count({ where: { shop, productId } })).toBe(
      0,
    );
    expect(await discrepancies()).toStrictEqual([
      {
        fulfillmentId: "gid://shopify/Fulfillment/1",
        reason: "apply_failed",
        shortfall: null,
      },
    ]);

    // A redelivery doesn't plan the recorded product again
    await fulfill("gid://shopify/Fulfillment/1", 5);
    expect(shopify.batch(LATER)?.quantity).toBe(10);
  });

  it("drops an earlier plan Shopify now rejects, so later fulfillments go ahead", async () => {
    const { shopify, fulfill } = setup();
    // Quantities are written, then the list write fails on the network
    shopify.failNext("SaveProductFreshness");
    await expect(fulfill("gid://shopify/Fulfillment/1", 5)).rejects.toThrow();
    shopify.rejectNext("SetBatchFields");

    await fulfill("gid://shopify/Fulfillment/2", 1);

    // The first plan's delete never ran, so the second takes from that batch
    expect(shopify.batch(SOON)?.quantity).toBe(2);
    expect(shopify.batch(LATER)?.quantity).toBe(8);
    expect(
      (await discrepancies()).map(({ fulfillmentId, reason }) => [
        fulfillmentId,
        reason,
      ]),
    ).toStrictEqual([["gid://shopify/Fulfillment/1", "apply_failed"]]);
  });

  it("records a batch list it can't read", async () => {
    const { shopify, fulfill } = setup();
    shopify.product(productId)!.batchIds = [
      SOON,
      "gid://shopify/Metaobject/gone",
    ];

    await fulfill("gid://shopify/Fulfillment/1", 2);

    expect(shopify.batch(SOON)?.quantity).toBe(3);
    expect((await discrepancies()).map(({ reason }) => reason)).toStrictEqual([
      "apply_failed",
    ]);
  });

  it("skips a product the app doesn't track", async () => {
    const { shopify, fulfill } = setup();
    shopify.addProduct(otherProductId, null);

    await fulfill("gid://shopify/Fulfillment/1", 2, otherProductId);

    expect(shopify.calls).toStrictEqual(["GetProductBatches"]);
    expect(await discrepancies()).toStrictEqual([]);
  });

  it("records a deleted product once, however often it's retried", async () => {
    const { fulfill } = setup();

    await fulfill("gid://shopify/Fulfillment/1", 2, otherProductId);
    await fulfill("gid://shopify/Fulfillment/1", 2, otherProductId);

    expect(await discrepancies()).toStrictEqual([
      {
        fulfillmentId: "gid://shopify/Fulfillment/1",
        reason: "product_not_found",
        shortfall: null,
      },
    ]);
  });

  it("releases each product's lock when it's done", async () => {
    const { fulfill } = setup();

    await fulfill("gid://shopify/Fulfillment/1", 1);

    expect(await db.productLock.count({ where: { shop } })).toBe(0);
  });
});

describe("concurrent fulfillments of one product", () => {
  it("applies both without losing either update", async () => {
    // Each call takes 40ms, so both read the batches before either writes
    // unless the lock makes the second wait
    const { shopify, fulfill } = setup({ delayMs: 40 });

    await Promise.all([
      fulfill("gid://shopify/Fulfillment/1", 5),
      fulfill("gid://shopify/Fulfillment/2", 1),
    ]);

    // 13 units - 5 - 1, in whichever order the lock let them through
    expect(shopify.batch(SOON)).toBeUndefined();
    expect(shopify.batch(LATER)?.quantity).toBe(7);
    expect(shopify.product(productId)?.batchIds).toStrictEqual([LATER]);
    expect(await discrepancies()).toStrictEqual([]);
    expect(
      await db.fulfillmentPlan.count({ where: { shop, appliedAt: null } }),
    ).toBe(0);
    expect(await db.productLock.count({ where: { shop } })).toBe(0);
  });

  it("rejects a fulfillment blocked past the lock wait, then applies its retry once", async () => {
    const { shopify, fulfill } = setup();
    // Another delivery holds the product for longer than the lock wait
    await db.productLock.create({
      data: {
        shop,
        productId,
        token: "other-delivery",
        expiresAt: new Date(Date.now() + 60_000),
      },
    });

    await expect(fulfill("gid://shopify/Fulfillment/1", 1)).rejects.toThrow(
      ProductLockBusyError,
    );
    expect(shopify.calls).toStrictEqual([]);

    // The holder finishes, then Shopify retries the 503
    await db.productLock.deleteMany({ where: { shop } });
    await fulfill("gid://shopify/Fulfillment/1", 1);

    expect(shopify.batch(SOON)?.quantity).toBe(2);
    expect(shopify.batch(LATER)?.quantity).toBe(10);
    expect(await discrepancies()).toStrictEqual([]);
    expect(
      await db.fulfillmentPlan.count({ where: { shop, appliedAt: null } }),
    ).toBe(0);
    expect(await db.productLock.count({ where: { shop } })).toBe(0);
  });
});
