export function retryClass(input: {
  cancelled?: boolean;
  waiting?: boolean;
  status?: number | null;
  failure?: string;
  connectionKnown?: boolean;
}):
  | 'permanent_or_format'
  | 'cancelled'
  | 'waiting_approval'
  | 'unknown_start'
  | 'transient_retryable' {
  if (input.cancelled || input.failure === 'CANCELLED') return 'cancelled';
  if (input.waiting) return 'waiting_approval';
  if (input.failure === 'QUOTA' || input.failure === 'AUTH') return 'permanent_or_format';
  if (input.status && input.status >= 400)
    return [429, 502, 503, 504].includes(input.status)
      ? 'transient_retryable'
      : 'permanent_or_format';
  if (input.failure === 'RATE_LIMIT' || input.connectionKnown) return 'transient_retryable';
  return 'unknown_start';
}
