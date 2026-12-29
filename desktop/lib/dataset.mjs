import { readFileSync } from 'node:fs';

/**
 * Parse delivery_audit_events.csv and group events into per-package timelines.
 */
export function loadDeliveryAuditEvents(csvPath) {
  const raw = readFileSync(csvPath, 'utf8').trim();
  const lines = raw.split(/\r?\n/);
  if (lines.length < 2) {
    throw new Error(`CSV file is empty or missing rows: ${csvPath}`);
  }

  const headers = lines[0].split(',');
  const expected = ['package_id', 'event_id', 'event_type', 'event_time', 'forwarder_code', 'shipper_code'];
  if (headers.join(',') !== expected.join(',')) {
    throw new Error(`Unexpected CSV headers: ${lines[0]}`);
  }

  const events = [];
  const packagesMap = new Map();

  for (let i = 1; i < lines.length; i += 1) {
    const line = lines[i].trim();
    if (!line) continue;
    const [packageId, eventId, eventType, eventTime, forwarderCode = '', shipperCode = ''] = line.split(',');
    const event = { packageId, eventId, eventType, eventTime, forwarderCode, shipperCode };
    events.push(event);

    if (!packagesMap.has(packageId)) {
      packagesMap.set(packageId, {
        packageId,
        sendEvent: null,
        failedEvents: [],
        deliveredEvent: null,
        allEvents: [],
      });
    }
    const pkg = packagesMap.get(packageId);
    pkg.allEvents.push(event);

    if (eventType === 'send package') {
      pkg.sendEvent = event;
    } else if (eventType === 'failed delivery') {
      pkg.failedEvents.push(event);
    } else if (eventType === 'package delivered') {
      pkg.deliveredEvent = event;
    }
  }

  return { events, packagesMap };
}

/**
 * Retrieve a single package timeline by package ID.
 */
export function getPackageTimeline(packagesMap, packageId) {
  const timeline = packagesMap.get(packageId);
  if (!timeline) {
    throw new Error(`Package not found in cleaned dataset: ${packageId}`);
  }
  return timeline;
}
