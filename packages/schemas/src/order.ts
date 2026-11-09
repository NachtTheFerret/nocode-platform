import { z } from "zod";

export const createOrderSchema = z
  .object({
    productId: z.uuid(),
    quantity: z.int().min(1),
  })
  .meta({ id: "CreateOrder" });

export type CreateOrder = z.infer<typeof createOrderSchema>;

export const orderSchema = z
  .object({
    id: z.uuid(),
    productId: z.uuid(),
    quantity: z.int(),
    /** `pending` until the workflow that fulfils it decides. */
    status: z.enum(["pending", "confirmed", "rejected"]),
    createdAt: z.iso.datetime(),
  })
  .meta({ id: "Order" });

export type Order = z.infer<typeof orderSchema>;
