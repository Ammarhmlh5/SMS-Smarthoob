import { getGatewayConnection, fetchGatewaySettings } from './gatewaySettings';
import { createUuid } from './ids';
import { sendBatchViaMobileBackend } from './mobileBackendSend';
import { evaluateSendGate } from './sendGuard';
import { loadSettings, type AppSettings } from './settingsStore';
import { calculateEffectiveDelayMs, sleepForDelay } from './throttlePolicy';
import { normalizeSmsPhone } from './phoneNumber';

export type DirectSendRecipient = {
  phone: string;
  name: string;
  message: string;
};

export type DirectSendRecipientResult = {
  phone: string;
  name: string;
  status: 'sent' | 'failed';
  error?: string;
};

export type DirectSendResult = {
  total: number;
  sent: number;
  failed: number;
  recipients: DirectSendRecipientResult[];
};

export async function sendDirectMessages(
  connectionId: string,
  recipients: DirectSendRecipient[],
  onProgress?: (progress: { sent: number; failed: number; processed: number; total: number }) => void,
): Promise<DirectSendResult> {
  if (recipients.length === 0) {
    throw new Error('أضف مستلماً واحداً على الأقل قبل الإرسال.');
  }

  const preparedRecipients = recipients.map((recipient, index) => {
    const phone = normalizeSmsPhone(recipient.phone);
    if (!phone) {
      throw new Error(`رقم الهاتف للمستلم ${index + 1} غير صالح لإرسال SMS.`);
    }
    if (!recipient.message.trim()) {
      throw new Error(`نص الرسالة للمستلم ${index + 1} فارغ.`);
    }
    return { ...recipient, phone, message: recipient.message.trim() };
  });

  const [storedSettings, gatewaySettings, connection] = await Promise.all([
    loadSettings(),
    fetchGatewaySettings(),
    getGatewayConnection(connectionId),
  ]);
  const settings: AppSettings = {
    ...storedSettings,
    maxRetryAttempts: gatewaySettings.max_retries,
  };
  const gate = await evaluateSendGate({
    connectionId,
    recipientsCount: preparedRecipients.length,
    customSettings: settings,
  });
  if (!gate.canProceed) throw new Error(gate.message);

  let sent = 0;
  let failed = 0;
  const results: DirectSendRecipientResult[] = [];
  const batchSize = Math.min(1000, Math.max(1, settings.batchSize || 50));
  const delayBetweenBatches = calculateEffectiveDelayMs(settings, 0);

  for (let start = 0; start < preparedRecipients.length; start += batchSize) {
    if (start > 0 && delayBetweenBatches > 0) {
      await sleepForDelay(delayBetweenBatches);
    }

    const chunk = preparedRecipients.slice(start, start + batchSize);
    try {
      const response = await sendBatchViaMobileBackend({
        idempotencyKey: createUuid(),
        gatewayId: connection.id,
        recipients: chunk.map((recipient) => ({
          phone: recipient.phone,
          message: recipient.message,
          name: recipient.name,
        })),
      });

      if (response.failed === 0) {
        sent += chunk.length;
        for (const recipient of chunk) {
          results.push({ phone: recipient.phone, name: recipient.name, status: 'sent' });
        }
      } else {
        const chunkSent = Math.max(0, Math.min(chunk.length, response.sent));
        for (const [offset, recipient] of chunk.entries()) {
          if (offset < chunkSent) {
            sent += 1;
            results.push({ phone: recipient.phone, name: recipient.name, status: 'sent' });
          } else {
            failed += 1;
            results.push({
              phone: recipient.phone,
              name: recipient.name,
              status: 'failed',
              error: 'تعذر إرسال الرسالة عبر خادم الإرسال.',
            });
          }
        }
      }
    } catch (error) {
      const errorMessage =
        error instanceof Error ? error.message : 'تعذر إرسال الدفعة عبر خادم الإرسال.';
      failed += chunk.length;
      for (const recipient of chunk) {
        results.push({
          phone: recipient.phone,
          name: recipient.name,
          status: 'failed',
          error: errorMessage,
        });
      }
    }

    onProgress?.({
      sent,
      failed,
      processed: results.length,
      total: preparedRecipients.length,
    });
  }

  return { total: preparedRecipients.length, sent, failed, recipients: results };
}
