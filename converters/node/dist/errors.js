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
    constructor(message, code) {
        super(message);
        this.code = code;
        this.name = "ConversionError";
    }
}
//# sourceMappingURL=errors.js.map