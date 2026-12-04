import { Job } from "bullmq";
import type { WorkerSupport } from "@premortem/api/worker-support";
import { getLogger } from "./logger";

/**
 * Notification delivery processor (B7). Each job drives ONE bounded delivery
 * attempt of an outbox entry. All retry policy lives inside
 * SecurityNotificationService.deliver — terminal entries are no-ops and
 * retryable failures re-enqueue themselves with a delay, so BullMQ job-level
 * retries are intentionally not used (attempts are persisted per record).
 */
export async function notificationDeliveryProcessor(
  support: Pick<WorkerSupport, "notifications">,
  job: Job,
): Promise<void> {
  const { notificationId, tenantId } = job.data as {
    notificationId: string;
    tenantId: string;
  };
  if (!notificationId || !tenantId) {
    throw new Error(`invalid notification-delivery job ${job.id}: missing notificationId/tenantId`);
  }
  const record = await support.notifications.get(tenantId, notificationId).catch(() => null);
  if (!record) {
    getLogger().warn(
      { notificationId, tenantId },
      "notification-delivery: entry not found for tenant — refusing to deliver",
    );
    return;
  }
  await support.notifications.deliver(notificationId);
}
