import type { OutMsg } from '../types';

export interface ApprovalRequestInput {
  id: string;
  kind: string;
  summary: string;
  detail: string;
}

/**
 * Tracks pending approval requests emitted to the webview and resolves them
 * when the user posts an `approvalResponse` back.
 */
export class Approvals {
  private pending = new Map<string, (approved: boolean) => void>();

  constructor(private emit: (event: OutMsg) => void) {}

  request(input: ApprovalRequestInput): Promise<boolean> {
    return new Promise<boolean>(resolve => {
      this.pending.set(input.id, resolve);
      this.emit({
        type: 'approvalRequest',
        id: input.id,
        kind: input.kind,
        summary: input.summary,
        detail: input.detail
      });
    });
  }

  resolve(id: string, approved: boolean): void {
    const r = this.pending.get(id);
    if (!r) return;
    this.pending.delete(id);
    r(approved);
  }

  /** Deny all pending approvals — used when the session is cancelled. */
  cancelAll(): void {
    for (const r of this.pending.values()) r(false);
    this.pending.clear();
  }

  pendingCount(): number {
    return this.pending.size;
  }
}
