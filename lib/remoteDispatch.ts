/**
 * remoteDispatch.ts
 * طبقة الإرسال الفعلي بالدفعات (Batch Remote Dispatch Service).
 * - سحب الرسائل المعلقة من قائمة الانتظار المحلية (SQLite outgoing_messages)
 * - التحقق من صلاحية الإرسال عبر Send Gate
 * - تطبيق سياسة التأخير والتدفق (Throttle Policy)
 * - إرسال الدفعة عبر Mobile Backend المعتمد (hoodhad-send)
 * - تحديث حالات الرسائل (SENT, RETRY_WAITING, FAILED, BLOCKED)
 */

import { database } from './database';
import type { OutgoingMessage } from './database';
import { CampaignClaimLostError } from './gatewayDelivery';
import { getGatewayConnection } from './gatewaySettings';
import { MobileBackendSendError, sendBatchViaMobileBackend } from './mobileBackendSend';
import { normalizeSmsPhone } from './phoneNumber';
import { evaluateSendGate } from './sendGuard';
import { loadSettings } from './settingsStore';
import type { AppSettings } from './settingsStore';
import { calculateEffectiveDelayMs } from './throttlePolicy';
import { CAMPAIGN_CLAIM_HEARTBEAT_MS } from './campaignClaimLease';
import { createUuid } from './ids';

export interface DispatchBatchResult {
  dispatched: number;
  sent: number;
  failed: number;
  retried: number;
  blocked: boolean;
  blockReason?: string;
}

/**
 * وظيفة مساعدة للانتظار
 */
function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * إرسال الدفعة التالية من قائمة الانتظار لحملة معينة
 */
export async function dispatchNextBatch(
  campaignId: string,
  gatewayId: string,
  customSettings?: AppSettings,
  onProgress?: (stats: { sent: number; failed: number; pending: number; total: number }) => void,
): Promise<DispatchBatchResult> {
  const settings = customSettings ?? (await loadSettings());

  // 1. فحص بوابة الأمان Send Gate
  const gate = await evaluateSendGate({
    connectionId: gatewayId,
    customSettings: settings,
  });

  if (!gate.canProceed) {
    await database.markOutgoingBlocked(campaignId, gate.message);
    return {
      dispatched: 0,
      sent: 0,
      failed: 0,
      retried: 0,
      blocked: true,
      blockReason: gate.message,
    };
  }

  const connection = await getGatewayConnection(gatewayId);

  // 2. حجز الرسائل المعلقة حصرياً قبل إرسالها لمنع تشغيلها مرتين بالتوازي
  const batchSize = Math.min(1000, Math.max(1, settings.batchSize || 50));
  const correlationId = createUuid();
  const messages = await database.claimPendingOutgoingMessages(
    batchSize,
    campaignId,
    correlationId,
  );

  if (messages.length === 0) {
    return {
      dispatched: 0,
      sent: 0,
      failed: 0,
      retried: 0,
      blocked: false,
    };
  }
  let sentCount = 0;
  let failedCount = 0;
  const retriedCount = 0;
  const heartbeat = setInterval(() => {
    void database.refreshClaimedOutgoingMessages(correlationId).catch((error) => {
      console.warn('تعذر تجديد حجز رسائل الحملة:', error);
    });
  }, CAMPAIGN_CLAIM_HEARTBEAT_MS);

  try {
    const validMessages: { msg: OutgoingMessage; phone: string; recipientId: string | null }[] = [];

    for (const msg of messages) {
      const recipientId = getRecipientId(msg);
      const started = await database.startClaimedOutgoingMessageAttempt(msg.id, correlationId);
      if (!started) throw new CampaignClaimLostError();

      const normalizedPhone = normalizeSmsPhone(msg.phone);
      if (!normalizedPhone || !msg.message.trim()) {
        const completed = await database.completeOutgoingMessage(
          msg.id,
          'FAILED',
          correlationId,
          recipientId,
          !normalizedPhone ? 'رقم الهاتف غير صالح لإرسال SMS.' : 'نص الرسالة فارغ.',
        );
        if (!completed) throw new CampaignClaimLostError();
        failedCount += 1;
        continue;
      }

      validMessages.push({
        msg,
        phone: normalizedPhone,
        recipientId,
      });
    }

    let blockedByServer: string | null = null;
    if (validMessages.length > 0) {
      try {
        const result = await sendBatchViaMobileBackend({
          idempotencyKey: correlationId,
          gatewayId: connection.id,
          recipients: validMessages.map(({ phone, msg }) => ({
            phone,
            message: msg.message.trim(),
          })),
        });

        const sentTarget =
          result.failed === 0
            ? validMessages.length
            : Math.max(0, Math.min(validMessages.length, result.sent));

        for (const [index, item] of validMessages.entries()) {
          if (index < sentTarget) {
            const updated = await database.completeOutgoingMessage(
              item.msg.id,
              'SENT',
              correlationId,
              item.recipientId,
            );
            if (!updated) throw new CampaignClaimLostError();
            sentCount += 1;
          } else {
            const updated = await database.completeOutgoingMessage(
              item.msg.id,
              'FAILED',
              correlationId,
              item.recipientId,
              'تعذر تأكيد إرسال الرسالة عبر خادم الإرسال.',
            );
            if (!updated) throw new CampaignClaimLostError();
            failedCount += 1;
          }
        }
      } catch (error) {
        const errorMessage =
          error instanceof Error ? error.message : 'تعذر إرسال الدفعة عبر خادم الإرسال.';
        const isAuthorizationBlock =
          error instanceof MobileBackendSendError &&
          (error.status === 401 || error.status === 403);

        for (const item of validMessages) {
          const updated = await database.completeOutgoingMessage(
            item.msg.id,
            'FAILED',
            correlationId,
            item.recipientId,
            errorMessage,
          );
          if (!updated) throw new CampaignClaimLostError();
          failedCount += 1;
        }

        if (isAuthorizationBlock) {
          await database.markOutgoingBlocked(campaignId, errorMessage);
          blockedByServer = errorMessage;
        }
      }
    }

    const stats = await database.getCampaignQueueStats(campaignId);
    onProgress?.({ sent: stats.sent, failed: stats.failed, pending: stats.pending, total: stats.total });

    return {
      dispatched: messages.length,
      sent: sentCount,
      failed: failedCount,
      retried: retriedCount,
      blocked: blockedByServer !== null,
      ...(blockedByServer ? { blockReason: blockedByServer } : {}),
    };
  } finally {
    clearInterval(heartbeat);
    await database.releaseClaimedOutgoingMessages(correlationId);
  }
}

function getRecipientId(message: OutgoingMessage): string | null {
  if (!message.payload_json) return null;
  const payload: unknown = JSON.parse(message.payload_json);
  if (typeof payload !== 'object' || payload === null) return null;
  const recipientId = (payload as Record<string, unknown>).recipientId;
  return typeof recipientId === 'string' ? recipientId : null;
}

/**
 * معالجة إرسال الحملة بالكامل دفعات متتالية مع تقرير التقدم
 */
export async function processFullCampaignDispatch(
  campaignId: string,
  gatewayId: string,
  onProgress?: (stats: { sent: number; failed: number; pending: number; total: number }) => void,
  customSettings?: AppSettings,
): Promise<{ sent: number; failed: number; total: number; blocked: boolean; blockReason?: string }> {
  const settings = customSettings ?? (await loadSettings());

  while (true) {
    const stats = await database.getCampaignQueueStats(campaignId);
    if (onProgress) {
      onProgress(stats);
    }

    if (stats.pending === 0) {
      if (stats.sending > 0) {
        throw new Error('الحملة قيد المعالجة من عملية إرسال أخرى.');
      }
      return {
        sent: stats.sent,
        failed: stats.failed,
        total: stats.total,
        blocked: false,
      };
    }

    const batchRes = await dispatchNextBatch(campaignId, gatewayId, settings, onProgress);

    if (batchRes.blocked) {
      const finalStats = await database.getCampaignQueueStats(campaignId);
      return {
        sent: finalStats.sent,
        failed: finalStats.failed + finalStats.blocked,
        total: finalStats.total,
        blocked: true,
        blockReason: batchRes.blockReason,
      };
    }

    // إذا لم يتم إرسال أي عنصر في الدفعة (مثلاً جميعها قيد الانتظار لموعد لاحق) نخرج لمنع حلقة لانهائية
    if (batchRes.dispatched === 0) {
      const currentStats = await database.getCampaignQueueStats(campaignId);
      if (currentStats.sending > 0) {
        throw new Error('الحملة قيد المعالجة من عملية إرسال أخرى.');
      }
      break;
    }

    const remaining = await database.getCampaignQueueStats(campaignId);
    if (remaining.pending > 0) {
      const batchDelay = calculateEffectiveDelayMs(settings, 0);
      if (batchDelay > 0) await sleep(batchDelay);
    }
  }

  const finalStats = await database.getCampaignQueueStats(campaignId);
  return {
    sent: finalStats.sent,
    failed: finalStats.failed,
    total: finalStats.total,
    blocked: false,
  };
}
