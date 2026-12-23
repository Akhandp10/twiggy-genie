// Every business failure is a DomainError with a stable code, a plain message and a next step.
// REST maps it to an HTTP status; MCP returns it as a tool error with the same fields.

export const ERROR_STATUS = {
  VALIDATION_ERROR: 400,
  UNKNOWN_CITY: 400,
  UNAUTHORIZED: 401,
  INVALID_CREDENTIALS: 401,
  EMAIL_TAKEN: 409,
  NOT_FOUND: 404,
  RESTAURANT_NOT_FOUND: 404,
  DISH_NOT_FOUND: 404,
  ORDER_NOT_FOUND: 404,
  CONFIRMATION_NOT_FOUND: 404,
  RESTAURANT_NOT_IN_CITY: 422,
  RESTAURANT_CLOSED: 422,
  ALLERGEN_CONFLICT: 422,
  ALLERGEN_DATA_MISSING: 422,
  DIET_CONFLICT: 422,
  CART_RESTAURANT_CONFLICT: 409,
  CART_ITEM_NOT_FOUND: 404,
  CART_EMPTY: 422,
  QUANTITY_LIMIT: 422,
  ADDRESS_MISSING: 422,
  CONFIRMATION_EXPIRED: 410,
  CONFIRMATION_USED: 409,
  CONFIRMATION_STALE: 409,
  RECONFIRMATION_REQUIRED: 409,
  CANCEL_NOT_ALLOWED: 409,
  LLM_NOT_CONFIGURED: 503,
  GROUP_NOT_FOUND: 404, GROUP_CLOSED: 410, GROUP_NOT_MEMBER: 403, GROUP_WRONG_RESTAURANT: 422, GROUP_ITEM_SHARED: 409, GROUP_HOST_ONLY: 403,
} as const;

export type ErrorCode = keyof typeof ERROR_STATUS;

export class DomainError extends Error {
  constructor(
    readonly code: ErrorCode,
    message: string,
    readonly nextStep: string,
    readonly details: Record<string, unknown> = {},
  ) {
    super(message);
    this.name = "DomainError";
  }

  get httpStatus(): number {
    return ERROR_STATUS[this.code];
  }

  toJSON() {
    return { code: this.code, message: this.message, next_step: this.nextStep, details: this.details };
  }
}
