export type QuotaLimit = "agents" | "inboxes_per_agent" | "monthly_sends" | "daily_sends" | "custom_domains" | "message_size"

export class ApiErrorBase extends Error {
  constructor(readonly _tag: string, readonly status: number, message: string, readonly extra?: Record<string, unknown>) {
    super(message); this.name = _tag
  }
  toJSON(): Record<string, unknown> { return { _tag: this._tag, message: this.message, ...this.extra } }
}

export class Unauthorized extends ApiErrorBase { override readonly _tag = "Unauthorized" as const; constructor(a: { message: string }) { super("Unauthorized", 401, a.message) } }
export class Forbidden extends ApiErrorBase { override readonly _tag = "Forbidden" as const; constructor(a: { message: string }) { super("Forbidden", 403, a.message) } }
export class NotFound extends ApiErrorBase { override readonly _tag = "NotFound" as const; readonly resource: string; constructor(a: { message: string; resource: string }) { super("NotFound", 404, a.message, { resource: a.resource }); this.resource = a.resource } }
export class Conflict extends ApiErrorBase { override readonly _tag = "Conflict" as const; constructor(a: { message: string }) { super("Conflict", 409, a.message) } }
export class InvalidRequest extends ApiErrorBase { override readonly _tag = "InvalidRequest" as const; readonly field?: string; constructor(a: { message: string; field?: string }) { super("InvalidRequest", 422, a.message, a.field !== undefined ? { field: a.field } : undefined); this.field = a.field } }
export class QuotaExceeded extends ApiErrorBase { override readonly _tag = "QuotaExceeded" as const; readonly limit: QuotaLimit; readonly max: number; readonly used: number; constructor(a: { message: string; limit: QuotaLimit; max: number; used: number }) { super("QuotaExceeded", 402, a.message, { limit: a.limit, max: a.max, used: a.used }); this.limit = a.limit; this.max = a.max; this.used = a.used } }
export class DeliveryFailed extends ApiErrorBase { override readonly _tag = "DeliveryFailed" as const; constructor(a: { message: string }) { super("DeliveryFailed", 502, a.message) } }
export type ApiError = Unauthorized | Forbidden | NotFound | Conflict | InvalidRequest | QuotaExceeded | DeliveryFailed
