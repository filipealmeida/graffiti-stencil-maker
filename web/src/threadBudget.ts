/** Keep the primary engine's existing budget, and reserve a core when the helper also runs. */
export function engineThreadBudget(cores: number, helper: boolean): number {
  const primary = Math.max(1, Math.min(Math.floor(cores / 2), cores - 1))
  return helper ? Math.max(1, Math.min(primary, cores - 1 - primary)) : primary
}
