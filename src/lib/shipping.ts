import type { Lane, Tone, TraceEvent } from './runner'

export function simulateShippingCrash(mode: 'naive' | 'outbox') {
  const events: TraceEvent[] = []
  let shipments = 0
  let receipt: { commandId: string; delivered: boolean } | null = null
  const accepted = new Set<string>()
  const record = (from: Lane, to: Lane, label: string, tone: Tone, detail?: string) => {
    events.push({ id: events.length + 1, t: events.length * 100, from, to, label, tone, detail })
  }

  for (const retry of [false, true]) {
    record(0, 0, retry ? 'Retry the same order event' : 'Receive order event', 'neutral', 'order_42')

    if (mode === 'outbox') {
      if (!receipt) {
        // This row represents the atomic commit of the inbox receipt and pending outbox command.
        receipt = { commandId: 'ship_order_42', delivered: false }
        record(0, 1, 'Commit event ID and outbox command', 'ok', 'one transaction')
      } else {
        record(1, 0, 'Event already recorded', 'replay', 'resume the pending outbox command')
      }
    }

    const commandId = receipt?.commandId
    record(0, 2, 'Send shipment command', 'neutral', commandId ?? 'no shipment key')
    if (commandId && accepted.has(commandId)) {
      record(2, 0, 'Replay existing shipment', 'replay', 'same shipment ID')
    } else {
      // At the shipping service, creating the shipment and recording its command ID are atomic.
      shipments++
      if (commandId) accepted.add(commandId)
      record(2, 0, 'Shipment created', 'ok', `shipment_${shipments}`)
    }

    if (!retry) {
      record(0, 0, mode === 'outbox' ? 'Crash before marking outbox delivered' : 'Crash before saving event ID', 'danger')
    } else if (receipt) {
      receipt.delivered = true
      record(0, 1, 'Mark outbox command delivered', 'ok')
    } else {
      record(0, 1, 'Save processed event ID', 'ok')
    }
  }

  return { events, shipments, outboxDelivered: receipt?.delivered ?? false }
}
