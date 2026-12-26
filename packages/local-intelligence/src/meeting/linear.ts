export const embeddingSize = 768;

export function dot(input: ArrayLike<number>, weights: ArrayLike<number>, offset = 0) {
  if (offset + input.length > weights.length) throw new Error('Incomplete meeting model vector');
  let sum = 0;
  for (let i = 0; i < input.length; i++) sum += input[i]! * weights[offset + i]!;
  return sum;
}

export function coefficients(encoded: string, scales: number[], stride: number) {
  const bytes = Buffer.from(encoded, 'base64');
  if (bytes.length !== scales.length * stride * 2) throw new Error('Invalid meeting model weights');
  return scales.map((scale, row) =>
    Float64Array.from(
      { length: stride },
      (_, i) => bytes.readInt16LE(2 * (row * stride + i)) * scale,
    ),
  );
}
