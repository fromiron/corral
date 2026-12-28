export function checkVersion(binding: { bindingId: string; checksRevision: number } | null) {
  if (!binding) throw new Error('no test workspace binding');
  return { expectedBindingId: binding.bindingId, expectedChecksRevision: binding.checksRevision };
}
