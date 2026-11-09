import { Body, Controller, Inject, Post, SerializeOptions } from "@nestjs/common";
import {
  ApiBadRequestResponse,
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiNotFoundResponse,
} from "@nestjs/swagger";
import { type CreateOrder, createOrderSchema, orderSchema } from "@repo/schemas";
import type { Engine } from "@repo/workflow";

import { createOrderWorkflow } from "#src/orders/orders.workflows";
import { ENGINE } from "#src/workflows/workflows.module";

@Controller("orders")
export class OrdersController {
  constructor(@Inject(ENGINE) private readonly engine: Engine) {}

  @Post()
  @SerializeOptions({ schema: orderSchema })
  @ApiCreatedResponse({ standardSchema: orderSchema })
  @ApiBadRequestResponse({ description: "A product id or a quantity that is not valid" })
  @ApiNotFoundResponse({ description: "A product that does not exist" })
  @ApiConflictResponse({ description: "Not enough stock" })
  async createOrder(@Body({ schema: createOrderSchema }) body: CreateOrder) {
    const order = await this.engine.runSync(createOrderWorkflow, body);
    return { ...order, createdAt: order.createdAt.toISOString() };
  }
}
