import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const severities = ['info', 'low', 'moderate', 'high', 'critical'];

export function validateAuditReport(name, status, content) {
  if (status !== 0 && status !== 1) {
    throw new Error(`npm audit for ${name} exited with unexpected status ${status}`);
  }

  let report;
  try {
    report = JSON.parse(content);
  } catch {
    throw new Error(`npm audit for ${name} did not produce valid JSON`);
  }

  if (report.error) {
    const detail = report.error.summary ?? report.error.message ?? JSON.stringify(report.error);
    throw new Error(`npm audit for ${name} failed: ${detail}`);
  }

  const counts = report.metadata?.vulnerabilities;
  if (!counts || severities.some((severity) => !Number.isSafeInteger(counts[severity]) || counts[severity] < 0)) {
    throw new Error(`npm audit for ${name} returned incomplete vulnerability counts`);
  }

  const total = severities.reduce((sum, severity) => sum + counts[severity], 0);
  if (counts.total !== total) {
    throw new Error(`npm audit for ${name} returned inconsistent vulnerability counts`);
  }

  const expectedStatus = total === 0 ? 0 : 1;
  if (status !== expectedStatus) {
    throw new Error(`npm audit for ${name} exited with status ${status} for ${total} findings`);
  }

  if (counts.critical > 0) {
    throw new Error(`Production dependency audit found ${counts.critical} critical vulnerabilities in ${name}`);
  }

  return counts;
}

async function main() {
  const [mobileStatus, adminStatus, mobilePath, adminPath] = process.argv.slice(2);
  if (![mobileStatus, adminStatus, mobilePath, adminPath].every(Boolean)) {
    throw new Error('Usage: check-production-audit.mjs <mobile-status> <admin-status> <mobile-report> <admin-report>');
  }

  for (const [name, rawStatus, path] of [
    ['mobile', mobileStatus, mobilePath],
    ['admin', adminStatus, adminPath],
  ]) {
    if (!/^[01]$/.test(rawStatus)) {
      throw new Error(`Invalid npm audit exit status for ${name}: ${rawStatus}`);
    }

    const report = await readFile(path, 'utf8');
    const counts = validateAuditReport(name, Number(rawStatus), report);
    console.log(
      `${name}: ${counts.total} production findings ` +
      `(critical ${counts.critical}, high ${counts.high}, moderate ${counts.moderate}, low ${counts.low}, info ${counts.info})`,
    );
  }
}

const invokedPath = process.argv[1] ? resolve(process.argv[1]) : '';
if (invokedPath === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : 'Production dependency audit validation failed.');
    process.exitCode = 1;
  });
}
