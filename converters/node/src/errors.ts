/**
 * Error types shared across the converter modules.
 *
 * `ConversionError` is the error convention used by the public conversion
 * entry points: every failure raised by the converter carries a stable
 * machine-readable `code` so callers can branch on the failure mode without
 * matching on message text.
 */

/** Error raised by the conversion pipeline. */
export class ConversionError extends Error {
  constructor(
    message: string,
    public code?: string,
  ) {
    super(message);
    this.name = "ConversionError";
  }
}
