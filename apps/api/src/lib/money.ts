/** Prisma returns BigInt for paise columns. Paise values stay well below 2^53, so Number is safe. */
export const toPaise = (v: bigint | number | null | undefined): number => (v == null ? 0 : Number(v));
