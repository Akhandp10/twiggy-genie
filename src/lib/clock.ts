// The current time, in one place. Production always uses the real clock; tests may pin it
// (e.g. to noon IST) so opening-hours checks are deterministic.
let source: () => Date = () => new Date();

export const now = (): Date => source();

/** Tests only. Pass undefined to restore the real clock. */
export function setClock(fixed: Date | undefined): void {
  source = fixed ? () => new Date(fixed) : () => new Date();
}
