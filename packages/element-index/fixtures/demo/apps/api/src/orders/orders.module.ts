import { Module } from "@nestjs/common";

import { CancelOrderWorkflow } from "#src/orders/cancel-order.workflow";
import { CheckoutWorkflow } from "#src/orders/checkout.workflow";
import { FulfillOrderWorkflowV1 } from "#src/orders/fulfill-order.v1.workflow";
import { FulfillOrderWorkflow } from "#src/orders/fulfill-order.workflow";
import { itemBackorderedEvent } from "#src/orders/item-backordered.event";
import { orderCancelledEvent } from "#src/orders/order-cancelled.event";
import { orderCompletedEvent } from "#src/orders/order-completed.event";
import { orderDeliveredEvent } from "#src/orders/order-delivered.event";
import { orderPaidEvent } from "#src/orders/order-paid.event";
import { orderPlacedEvent } from "#src/orders/order-placed.event";
import { orderRefundFailedEvent } from "#src/orders/order-refund-failed.event";
import { orderReviewRequestedEvent } from "#src/orders/order-review-requested.event";
import { OrdersController } from "#src/orders/orders.controller";
import { reviewDecidedEvent } from "#src/orders/review-decided.event";
import { ReviewOrderWorkflow } from "#src/orders/review-order.workflow";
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
