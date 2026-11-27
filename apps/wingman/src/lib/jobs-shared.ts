import type { JobStatus } from "@prisma/client";
import { prisma } from "./db";

export const OPEN_JOB_STATUSES: JobStatus[] = ["DEBOUNCING", "GENERATING", "AWAITING_APPROVAL", "SCHEDULED"];

/** Approve a suggestion: the worker sends it within ~1s (no gates: this is my explicit choice). */
export async function approve(jobId: string, bubbles: string[]): Promise<boolean> {
  const clean = bubbles.map((b) => b.trim()).filter(Boolean);
  if (!clean.length) return false;
  const r = await prisma.replyJob.updateMany({
    where: { id: jobId, status: "AWAITING_APPROVAL" },
    data: { status: "SCHEDULED", sendAt: new Date(), finalBubbles: clean, origin: "APPROVED", countdownActive: false },
  });
  return r.count === 1;
}

/** Kill switch: nothing automatic leaves while paused. Prepared replies stay visible as suggestions. */
export async function holdAllAuto(reason: string) {
  await prisma.replyJob.updateMany({
    where: { origin: "AUTO", status: "SCHEDULED" },
    data: { status: "AWAITING_APPROVAL", countdownActive: false, cancelReason: reason },
  });
  await prisma.replyJob.updateMany({
    where: { status: "AWAITING_APPROVAL", countdownActive: true },
    data: { countdownActive: false, cancelReason: reason },
  });
}
