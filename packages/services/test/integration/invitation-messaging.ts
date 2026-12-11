import { Effect, Layer } from "effect";
import {
  LifecycleProvider,
  MessagingService,
  TransactionalEmailProvider,
} from "../../src/messaging";
import { productTestAuthConfig, productTestJobs } from "./product-policy";

export const invitationMessaging = Layer.mergeAll(
  productTestAuthConfig,
  MessagingService.layer.pipe(
    Layer.provide([
      productTestJobs,
      Layer.succeed(
        LifecycleProvider,
        LifecycleProvider.of({
          name: "noop",
          identify: () => Effect.void,
          track: () => Effect.void,
        })
      ),
      Layer.succeed(
        TransactionalEmailProvider,
        TransactionalEmailProvider.of({
          name: "noop",
          supportsIdempotency: true,
          send: () => Effect.succeed({ messageId: "test-invitation" }),
        })
      ),
    ])
  )
);
