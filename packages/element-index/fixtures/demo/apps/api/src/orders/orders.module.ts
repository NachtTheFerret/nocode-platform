import { Module } from "@nestjs/common";

import { itemBackorderedEvent } from "#src/orders/events/item-backordered.event";
import { orderCancelledEvent } from "#src/orders/events/order-cancelled.event";
import { orderCompletedEvent } from "#src/orders/events/order-completed.event";
import { orderDeliveredEvent } from "#src/orders/events/order-delivered.event";
import { orderPaidEvent } from "#src/orders/events/order-paid.event";
import { orderPlacedEvent } from "#src/orders/events/order-placed.event";
import { orderRefundFailedEvent } from "#src/orders/events/order-refund-failed.event";
import { orderReviewRequestedEvent } from "#src/orders/events/order-review-requested.event";
import { reviewDecidedEvent } from "#src/orders/events/review-decided.event";
import { OrdersController } from "#src/orders/orders.controller";
import { CancelOrderWorkflow } from "#src/orders/workflows/cancel-order.workflow";
import { CheckoutWorkflow } from "#src/orders/workflows/checkout.workflow";
import { FulfillOrderWorkflowV1 } from "#src/orders/workflows/fulfill-order.v1.workflow";
import { FulfillOrderWorkflow } from "#src/orders/workflows/fulfill-order.workflow";
import { ReviewOrderWorkflow } from "#src/orders/workflows/review-order.workflow";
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
