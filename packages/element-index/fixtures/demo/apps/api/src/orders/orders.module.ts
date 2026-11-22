import { Module } from "@nestjs/common";

import { itemBackorderedEvent } from "#src/events/item-backordered.event";
import { orderCancelledEvent } from "#src/events/order-cancelled.event";
import { orderCompletedEvent } from "#src/events/order-completed.event";
import { orderDeliveredEvent } from "#src/events/order-delivered.event";
import { orderPaidEvent } from "#src/events/order-paid.event";
import { orderPlacedEvent } from "#src/events/order-placed.event";
import { orderRefundFailedEvent } from "#src/events/order-refund-failed.event";
import { orderReviewRequestedEvent } from "#src/events/order-review-requested.event";
import { reviewDecidedEvent } from "#src/events/review-decided.event";
import { OrdersController } from "#src/orders/orders.controller";
import { CancelOrderWorkflow } from "#src/workflows/cancel-order.workflow";
import { CheckoutWorkflow } from "#src/workflows/checkout.workflow";
import { FulfillOrderWorkflowV1 } from "#src/workflows/fulfill-order.v1.workflow";
import { FulfillOrderWorkflow } from "#src/workflows/fulfill-order.workflow";
import { ReviewOrderWorkflow } from "#src/workflows/review-order.workflow";
import { WorkflowsModule } from "#src/workflows/workflows.module";

@Module({
  imports: [
    WorkflowsModule.forFeature({
      events: [
        orderPlacedEvent,
        orderPaidEvent,
        orderReviewRequestedEvent,
        reviewDecidedEvent,
        orderDeliveredEvent,
        orderCancelledEvent,
        orderCompletedEvent,
        itemBackorderedEvent,
        orderRefundFailedEvent,
      ],
    }),
  ],
  controllers: [OrdersController],
  providers: [
    CheckoutWorkflow,
    ReviewOrderWorkflow,
    FulfillOrderWorkflow,
    FulfillOrderWorkflowV1,
    CancelOrderWorkflow,
  ],
})
export class OrdersModule {}
